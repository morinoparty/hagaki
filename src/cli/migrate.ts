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

// `![alt](url "title")`: the alt may hold one level of `[…]`, the url one
// level of `(…)` or be `<…>`, the title is "…", '…' or (…). Only ASCII
// whitespace ends a url, as in CommonMark (file names may hold U+3000).
// Refs this misses are reported by `leftoverImages`, not dropped.
const IMAGE_REF =
    /!\[(?<alt>(?:[^[\]]|\[[^\]]*\])*)\]\(\s*(?:<(?<angle>[^<>\n]*)>|(?<bare>(?:[^ \t\r\n()]|\([^ \t\r\n()]*\))+))(?:\s+(?:"(?<dq>[^"]*)"|'(?<sq>[^']*)'|\((?<pq>[^)]*)\)))?\s*\)/g;
type ImageRefGroups = Record<
    "alt" | "angle" | "bare" | "dq" | "sq" | "pq",
    string | undefined
>;
const EMPTY_IMAGE_REF = /!\[[^\]]*\]\(\s*\)/g;
// Plain markdown that MDX rejects: autolinks, `<br>` / `</br>`, and a `<`
// that cannot start a tag (`(>_<)`, `<数字>`). Already escaped characters and
// link destinations (`](<…>)`) are left alone.
const AUTOLINK = /(?<!\]\()<((?:https?|mailto):[^\s<>]+)>/g;
const BR = /<\/?br\s*\/?>/gi;
const STRAY_LT = /(?<!\\|\]\()<(?![A-Za-z/])/g;
// `{` / `}` would start an MDX expression (`/t {player}`).
const BRACE = /(?<!\\)[{}]/g;
// Fenced code, code spans and HTML comments. Code is copied as it is;
// comments are dropped (hagaki renders neither raw HTML nor `{/* */}`).
const VERBATIM = /(`{3,}|~{3,})[\s\S]*?\1|(`+)[^\n]*?\2|<!--[\s\S]*?-->/g;

/** Apply `fn` to the parts of `markdown` outside code and comments. */
function outsideCode(markdown: string, fn: (text: string) => string): string {
    let out = "";
    let last = 0;
    for (const m of markdown.matchAll(VERBATIM)) {
        // A dropped comment keeps its newlines, so error lines stay right.
        const kept = m[0].startsWith("<!--")
            ? m[0].replace(/[^\n]/g, "")
            : m[0];
        out += fn(markdown.slice(last, m.index)) + kept;
        last = m.index + m[0].length;
    }
    return out + fn(markdown.slice(last));
}

// `MAX_AVIF_BYTES` of `hagaki/image`, not imported: that module loads the
// WASM encoder.
const MAX_AVIF_BYTES = 500 * 1024;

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

interface MdastNode {
    type: string;
    url?: string;
    identifier?: string;
    name?: string | null;
    attributes?: { name?: string; value?: unknown }[];
    children?: MdastNode[];
    position?: { start: { line: number } };
}

/**
 * Local images the rewrite missed (reference-style, `<img src>`, refs
 * `IMAGE_REF` cannot match), as `line <n>: <url>`, so none is left silently.
 */
function leftoverImages(
    tree: MdastNode,
    prefixes: string[],
    lineOffset: number,
): string[] {
    const definitions = new Map<string, string>();
    const refs: [MdastNode, string | undefined][] = [];
    const walk = (node: MdastNode) => {
        if (node.type === "definition" && node.identifier) {
            definitions.set(node.identifier, node.url ?? "");
        } else if (node.type === "image") {
            refs.push([node, node.url]);
        } else if (node.type === "imageReference") {
            refs.push([node, undefined]);
        } else if (node.name === "img") {
            const src = node.attributes?.find((a) => a.name === "src")?.value;
            if (typeof src === "string") refs.push([node, src]);
        }
        node.children?.forEach(walk);
    };
    walk(tree);
    return refs.flatMap(([node, url]) => {
        const target = url ?? definitions.get(node.identifier ?? "") ?? "";
        return prefixes.some((p) => target.startsWith(p))
            ? [
                  `line ${(node.position?.start.line ?? 0) + lineOffset}: ${target}`,
              ]
            : [];
    });
}

/**
 * Turn one flat `<slug>.md` into a per-article post (pure apart from
 * `options.convert`):
 *
 * - `uuid` / `slug`: kept from the frontmatter when valid, otherwise the
 *   slug is the file name and the uuid a v5 of it (stable across re-runs).
 * - The source `date` becomes the first `modified` entry (hagaki reads the
 *   created date from there), unless the post already has `modified` entries.
 * - `image:` becomes `thumbnail: { imageId, blurhash64 }`.
 * - Body images under `imagePrefixes` become `<Image … />` components;
 *   empty `![]()` references are dropped. Every image gets a v5 id of its
 *   file name in the post's uuid, so body and thumbnail share one asset.
 * - Plain markdown that MDX rejects (`<https://…>` autolinks, `<br>`, a
 *   stray `<`, `{` / `}`) is rewritten, HTML comments and `<br>` are dropped
 *   (hagaki never rendered them). Code is left as it is.
 *
 * @throws when a referenced image is missing or left unconverted, or the
 *   body is not valid MDX.
 */
export async function migratePost(
    fileName: string,
    raw: string,
    options: MigratePostOptions,
): Promise<MigratedPost> {
    const { data, content } = parseFrontmatter(raw);
    // Lines before the body, so errors point at the source file's line.
    const offset =
        raw.slice(0, raw.length - content.length).split("\n").length - 1;
    const sourceSlug =
        typeof data.slug === "string" || typeof data.slug === "number"
            ? String(data.slug)
            : "";
    const slug = sourceSlug || path.basename(fileName, path.extname(fileName));
    const uuid = postUuid(fileName, data);
    const refFile = (g: ImageRefGroups) =>
        localImage(g.angle ?? g.bare ?? "", options);

    // Collect every referenced image (this may throw) before converting.
    const files = new Set<string>();
    outsideCode(content, (text) => {
        for (const m of text.matchAll(IMAGE_REF)) {
            const file = refFile(m.groups as ImageRefGroups);
            if (file) files.add(file);
        }
        return text;
    });
    const thumbnailFile =
        typeof data.image === "string" && data.image
            ? localImage(data.image, options)
            : undefined;
    if (thumbnailFile) files.add(thumbnailFile);
    const images = new Map(
        await Promise.all(
            [...files].map(async (file) => {
                const id = uuidv5(path.relative(options.imagesDir, file), uuid);
                try {
                    return [
                        file,
                        { ...(await options.convert(file)), id },
                    ] as const;
                } catch (e) {
                    const reason = e instanceof Error ? e.message : e;
                    throw new Error(
                        `${fileName}: cannot convert ${path.basename(file)}: ${reason}`,
                    );
                }
            }),
        ),
    );

    // Generated tags are swapped in after the escapes, so their alt is kept.
    const tags: string[] = [];
    const body = outsideCode(content, (text) =>
        text
            .replace(EMPTY_IMAGE_REF, "")
            .replace(IMAGE_REF, (match, ...args) => {
                const g = args.at(-1) as ImageRefGroups;
                const file = refFile(g);
                const img = file && images.get(file);
                if (!img) return match;
                tags.push(
                    imageComponentMarkdown({
                        id: img.id,
                        blurhash: img.blurhash,
                        width: img.width,
                        height: img.height,
                        alt: g.alt || (g.dq ?? g.sq ?? g.pq) || "",
                    }),
                );
                return `\0${tags.length - 1}\0`;
            })
            .replace(BRACE, "\\$&")
            .replace(AUTOLINK, "[$1]($1)")
            .replace(BR, "")
            .replace(STRAY_LT, "\\<"),
    ).replace(/\0(\d+)\0/g, (_, i: string) => tags[Number(i)] ?? "");
    let tree: MdastNode;
    try {
        tree = mdxParser.parse(body) as MdastNode;
    } catch (e) {
        const line = (e as { line?: number }).line;
        throw new Error(
            `${fileName}${line ? `:${line + offset}` : ""}: not valid MDX after migration, fix the source: ${e instanceof Error ? e.message : e}`,
        );
    }
    const leftover = leftoverImages(tree, options.imagePrefixes, offset);
    if (leftover.length > 0) {
        throw new Error(
            `${fileName}: images not converted, rewrite them as ![alt](url): ${leftover.join(", ")}`,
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
    const hasModified =
        Array.isArray(rest.modified) && rest.modified.length > 0;
    if (!hasModified && created) {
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
 * written, and one error (missing or unconverted image, invalid MDX, a uuid
 * or slug another source file uses, a slug a post in `contentDir` uses)
 * aborts the whole run. Posts whose uuid already has a post file are
 * skipped, so a re-run finishes an interrupted migration. The source directories are never deleted.
 */
export async function migrateContent(
    options: MigrateContentOptions,
): Promise<MigratedPost[]> {
    const layout = resolveContentLayout(options.layout);
    const postsDir = path.join(options.contentDir, layout.postsDir);
    const files = (await fs.readdir(options.sourceDir))
        .filter((f) => f.endsWith(".md"))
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
            const message = e instanceof Error ? e.message : String(e);
            errors.push(
                message.startsWith(file) ? message : `${file}: ${message}`,
            );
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
            if (img.avif.byteLength > MAX_AVIF_BYTES) {
                console.warn(
                    `warning: ${post.slug}: ${img.id}.avif is ${img.avif.byteLength} bytes, over the editor's ${MAX_AVIF_BYTES} byte upload cap`,
                );
            }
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
 * the same settings as the browser pipeline in `hagaki/image` (whose 500 KB
 * cap is only warned about here).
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
