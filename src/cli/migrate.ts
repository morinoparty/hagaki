import { promises as fs } from "node:fs";
import * as path from "node:path";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";
import { v5 as uuidv5 } from "uuid";
import { toIsoDate } from "../api/content.js";
import { parseFrontmatter, stringifyFrontmatter } from "../api/frontmatter.js";
import { type ContentLayout, resolveContentLayout } from "../api/layout.js";
import { toUrlSlug } from "../api/slug.js";
import { blurhashToBase64 } from "../markdown/blurhash64.js";
import { imageComponentMarkdown } from "../markdown/image-jsx.js";
import { isUuid } from "../uuid.js";

/** An image converted for the content format. */
export interface ConvertedImage {
    /** AVIF bytes, written to `assets/<imageId>.avif`. */
    avif: Uint8Array;
    /** Raw blurhash. Empty when no placeholder should be written. */
    blurhash: string;
    width: number;
    height: number;
}

/** Turns one source image file (PNG / JPG / …) into AVIF + blurhash. */
export type ConvertImage = (sourcePath: string) => Promise<ConvertedImage>;

/** One flat post turned into a per-article post. */
export interface MigratedPost {
    uuid: string;
    slug: string;
    /** The new `index.mdx`: frontmatter + MDX body. */
    markdown: string;
    /** Images to write under the post's assets directory. */
    images: { id: string; avif: Uint8Array }[];
}

/** Options shared by {@link migratePost} and {@link migrateContent}. */
export interface MigratePostOptions {
    /**
     * URL prefixes (as written in the markdown) of images that live in the
     * images directory, e.g. `/img/` or `../img/`. Other image URLs (external
     * ones included) are left as they are.
     */
    imagePrefixes: string[];
    /** Absolute directory the prefixed image file names resolve against. */
    imagesDir: string;
    convert: ConvertImage;
}

// Post uuids are v5 of the source file name in this namespace, so a re-run
// gives the same uuid and skips the posts it already wrote.
const MIGRATE_NAMESPACE = "1b671a64-40d5-491e-99b0-da01e4419ec3";

// `![alt](url "title")`, also with an `<url>` destination.
const IMAGE_REF = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"([^"]*)")?\s*\)/g;
const EMPTY_IMAGE_REF = /!\[[^\]]*\]\(\s*\)/g;
// Plain markdown that MDX rejects: autolinks, HTML comments, `<br>` /
// `</br>`, and a `<` that cannot start a tag (`(>_<)`, `<数字>`).
const AUTOLINK = /<((?:https?|mailto):[^\s<>]+)>/g;
const HTML_COMMENT = /<!--([\s\S]*?)-->/g;
const BR = /<\/?br\s*\/?>/gi;
const STRAY_LT = /<(?![A-Za-z/])/g;
// `{` / `}` would start an MDX expression (`/t {player}`).
const BRACE = /[{}]/g;
// Fenced code blocks and code spans, which are copied as they are.
const CODE = /(```[\s\S]*?```|~~~[\s\S]*?~~~|`[^`\n]*`)/;

/** Apply `fn` to the parts of `markdown` outside code. */
function outsideCode(markdown: string, fn: (text: string) => string): string {
    return markdown
        .split(CODE)
        .map((part, i) => (i % 2 === 1 ? part : fn(part)))
        .join("");
}

const mdxParser = unified().use(remarkParse).use(remarkMdx);

/**
 * The image file a markdown URL points at, or `undefined` when the URL is
 * not one of `imagePrefixes`. Throws when it would leave `imagesDir`.
 */
function localImage(
    url: string,
    options: MigratePostOptions,
): string | undefined {
    const prefix = options.imagePrefixes.find((p) => url.startsWith(p));
    if (prefix === undefined) return undefined;
    let name = url.slice(prefix.length);
    try {
        name = decodeURIComponent(name);
    } catch {
        // Not percent-encoded; use the name as written.
    }
    const file = path.resolve(options.imagesDir, name);
    if (!file.startsWith(options.imagesDir + path.sep)) {
        throw new Error(`image outside the images directory: ${url}`);
    }
    return file;
}

/** Frontmatter `uuid` when valid, otherwise a v5 of the file name. */
function postUuid(fileName: string, data: Record<string, unknown>): string {
    return isUuid(data.uuid) ? data.uuid : uuidv5(fileName, MIGRATE_NAMESPACE);
}

/**
 * Turn one flat `<slug>.md` into a per-article post (pure apart from
 * `options.convert`):
 *
 * - `uuid` / `slug`: kept from the frontmatter when valid, otherwise the
 *   slug is the file name and the uuid a v5 of it (stable across re-runs).
 * - The source `date` becomes the first `modified` entry (hagaki reads the
 *   created date from there), unless the post already has `modified`.
 * - `image:` becomes `thumbnail: { imageId, blurhash64 }`.
 * - Body images under `imagePrefixes` become `<Image … />` components;
 *   empty `![]()` references are dropped. Every image gets a v5 id of its
 *   file name in the post's uuid, so body and thumbnail share one asset.
 * - Plain markdown that MDX rejects (`<https://…>` autolinks, HTML
 *   comments, `<br>`, a stray `<`) is rewritten. Code is left as it is.
 *
 * @throws when a referenced image is missing or the body is not valid MDX.
 */
export async function migratePost(
    fileName: string,
    raw: string,
    options: MigratePostOptions,
): Promise<MigratedPost> {
    const { data, content } = parseFrontmatter(raw);
    const slug =
        typeof data.slug === "string" && data.slug
            ? data.slug
            : path.basename(fileName, path.extname(fileName));
    const uuid = postUuid(fileName, data);

    const converted = new Map<
        string,
        Promise<ConvertedImage & { id: string }>
    >();
    const image = (file: string) => {
        let result = converted.get(file);
        if (!result) {
            const id = uuidv5(path.relative(options.imagesDir, file), uuid);
            result = options
                .convert(file)
                .then((img) => ({ ...img, id }))
                .catch((e) => {
                    const reason = e instanceof Error ? e.message : e;
                    throw new Error(
                        `${fileName}: cannot convert ${path.basename(file)}: ${reason}`,
                    );
                });
            converted.set(file, result);
        }
        return result;
    };

    // Convert every referenced image first, then rewrite with the results.
    outsideCode(content, (text) => {
        for (const [, , url] of text.matchAll(IMAGE_REF)) {
            const file = url && localImage(url, options);
            if (file) image(file);
        }
        return text;
    });
    const thumbnailFile =
        typeof data.image === "string" && data.image
            ? localImage(data.image, options)
            : undefined;
    if (thumbnailFile) image(thumbnailFile);
    // Promise.all so a second failure is not left as an unhandled rejection.
    const images = new Map(
        await Promise.all(
            [...converted].map(async ([file, p]) => [file, await p] as const),
        ),
    );

    const body = outsideCode(content, (text) =>
        text
            .replace(EMPTY_IMAGE_REF, "")
            .replace(IMAGE_REF, (match, alt: string, url: string, title) => {
                const file = localImage(url, options);
                const img = file && images.get(file);
                if (!img) return match;
                return imageComponentMarkdown({
                    id: img.id,
                    blurhash: img.blurhash,
                    width: img.width,
                    height: img.height,
                    alt: alt || title || "",
                });
            })
            .replace(BRACE, "\\$&")
            .replace(AUTOLINK, "[$1]($1)")
            .replace(
                HTML_COMMENT,
                (_, c: string) => `{/*${c.replaceAll("*/", "* /")}*/}`,
            )
            .replace(BR, "<br />")
            .replace(STRAY_LT, "\\<"),
    );
    try {
        mdxParser.parse(body);
    } catch (e) {
        const line = (e as { line?: number }).line;
        throw new Error(
            `${fileName}${line ? `:${line}` : ""}: not valid MDX after migration, fix the source: ${e instanceof Error ? e.message : e}`,
        );
    }

    const { image: sourceImage, date, ...rest } = data;
    const created = toIsoDate(date);
    const thumbnail = thumbnailFile && images.get(thumbnailFile);
    const frontmatter: Record<string, unknown> = {
        ...rest,
        // An external or empty `image:` is kept as it was.
        ...(!thumbnail && sourceImage !== undefined
            ? { image: sourceImage }
            : {}),
        slug,
        uuid,
        ...(thumbnail
            ? {
                  thumbnail: {
                      imageId: thumbnail.id,
                      blurhash64: blurhashToBase64(thumbnail.blurhash),
                  },
              }
            : {}),
    };
    if (frontmatter.modified === undefined && created) {
        frontmatter.modified = [{ date: created }];
    } else if (date !== undefined && !created) {
        // Keep a date it cannot read instead of dropping it.
        frontmatter.date = date;
    }

    return {
        uuid,
        slug,
        markdown: stringifyFrontmatter(body, frontmatter),
        images: [...images.values()].map(({ id, avif }) => ({ id, avif })),
    };
}

/** Options for {@link migrateContent}. */
export interface MigrateContentOptions extends MigratePostOptions {
    /** Directory holding the flat `<slug>.md` files. */
    sourceDir: string;
    /** hagaki content directory the posts are written into. */
    contentDir: string;
    layout?: Partial<ContentLayout>;
    /** Check and report everything, but write nothing. */
    dryRun?: boolean;
}

/**
 * Migrate every `<sourceDir>/*.md` into
 * `<contentDir>/<postsDir>/<uuid>/<postFile>` + `<assetsDir>/<id>.avif`.
 *
 * All-or-nothing: every post is converted and checked before anything is
 * written, and one error (missing image, invalid MDX, a uuid or slug that
 * another post already uses) aborts the whole run.
 * Posts whose post file already exists are skipped, so a re-run finishes an
 * interrupted migration. The source directories are never deleted.
 */
export async function migrateContent(
    options: MigrateContentOptions,
): Promise<MigratedPost[]> {
    const layout = resolveContentLayout(options.layout);
    const postsDir = path.join(options.contentDir, layout.postsDir);
    const files = (await fs.readdir(options.sourceDir))
        .filter((f) => f.endsWith(".md") || f.endsWith(".mdx"))
        .sort();

    // `uuid …` / `slug …` → where it is used, so no two posts (new or already
    // in the content dir) share either. Slugs are compared as `hagaki
    // generate` normalizes them, since it rejects duplicates later.
    const seen = new Map<string, string>();
    const existing = await fs
        .readdir(postsDir, { withFileTypes: true })
        .catch(() => []);
    for (const entry of existing) {
        if (!entry.isDirectory()) continue;
        const where = `${layout.postsDir}/${entry.name}`;
        const raw = await fs
            .readFile(path.join(postsDir, entry.name, layout.postFile), "utf-8")
            .catch(() => undefined);
        // The post file is written last, so a directory without one is an
        // interrupted run that this run finishes.
        if (raw === undefined) continue;
        seen.set(`uuid ${entry.name}`, where);
        const { slug } = parseFrontmatter(raw).data;
        if (typeof slug === "string")
            seen.set(`slug ${toUrlSlug(slug)}`, where);
    }

    const posts: MigratedPost[] = [];
    const errors: string[] = [];
    for (const file of files) {
        const raw = await fs.readFile(
            path.join(options.sourceDir, file),
            "utf-8",
        );
        try {
            const uuid = postUuid(file, parseFrontmatter(raw).data);
            if (seen.get(`uuid ${uuid}`) === `${layout.postsDir}/${uuid}`) {
                // Written by an earlier run; skipped before converting images.
                console.info(`skip ${file}: ${uuid} already exists`);
                continue;
            }
            const post = await migratePost(file, raw, options);
            const keys = [`uuid ${post.uuid}`, `slug ${toUrlSlug(post.slug)}`];
            const clash = keys.find((k) => seen.has(k));
            if (clash) {
                errors.push(`${file}: same ${clash} as ${seen.get(clash)}`);
                continue;
            }
            for (const k of keys) seen.set(k, file);
            posts.push(post);
        } catch (e) {
            errors.push(e instanceof Error ? e.message : String(e));
        }
    }
    if (errors.length > 0) {
        throw new Error(
            `hagaki migrate: nothing was written, fix these first:\n${errors
                .map((e) => `  - ${e}`)
                .join("\n")}`,
        );
    }

    for (const post of posts) {
        const dir = path.join(postsDir, post.uuid);
        const target = `${layout.postsDir}/${post.uuid}/${layout.postFile} (${post.images.length} images)`;
        if (options.dryRun) {
            console.info(`would write ${target}`);
            continue;
        }
        await fs.mkdir(path.join(dir, layout.assetsDir), { recursive: true });
        for (const img of post.images) {
            await fs.writeFile(
                path.join(dir, layout.assetsDir, `${img.id}.avif`),
                img.avif,
            );
        }
        await fs.writeFile(path.join(dir, layout.postFile), post.markdown);
        console.info(`wrote ${target}`);
    }
    return posts;
}

/**
 * Default {@link ConvertImage}: sharp (an optional peer dependency, loaded
 * only here) resizes to a 1920px long edge and encodes AVIF at quality 50,
 * the same settings as the browser pipeline in `hagaki/image`.
 */
export async function sharpConvert(): Promise<ConvertImage> {
    let sharp: typeof import("sharp").default;
    try {
        sharp = (await import("sharp")).default;
    } catch {
        throw new Error(
            "hagaki migrate: image conversion needs sharp, run `pnpm add -D sharp`",
        );
    }
    const { encode } = await import("blurhash");
    return async (file) => {
        // `rotate()` applies the EXIF orientation before resizing.
        const { data: avif, info } = await sharp(file)
            .rotate()
            .resize(1920, 1920, { fit: "inside", withoutEnlargement: true })
            .avif({ quality: 50 })
            .toBuffer({ resolveWithObject: true });
        const small = await sharp(file)
            .rotate()
            .resize(32, 32, { fit: "inside" })
            .ensureAlpha()
            .raw()
            .toBuffer({ resolveWithObject: true });
        return {
            avif,
            blurhash: encode(
                new Uint8ClampedArray(small.data),
                small.info.width,
                small.info.height,
                4,
                4,
            ),
            width: info.width,
            height: info.height,
        };
    };
}

/** A {@link ConvertImage} for dry runs: only checks the file exists. */
export const checkOnlyConvert: ConvertImage = async (file) => {
    await fs.access(file);
    return { avif: new Uint8Array(), blurhash: "", width: 0, height: 0 };
};
