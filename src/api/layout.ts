/**
 * File and directory names of a hagaki content directory. The client (repo
 * paths and CDN URLs), `hagaki generate`, the content worker and the
 * `<Image>` URL resolver all read the same layout, so a non-default name has
 * to be set in each of them — share one object (e.g. a JSON file passed to
 * `hagaki generate --layout`).
 *
 * Every name is a single path segment. The defaults are the names hagaki
 * has always used:
 *
 * ```text
 * <content>/
 * ├── article/<uuid>/index.mdx          postsDir / postFile
 * ├── article/<uuid>/assets/<id>.avif   assetsDir
 * ├── article/<uuid>/info.json          generated
 * ├── article.json                      postsManifest
 * ├── slug-index.json                   slugIndex
 * └── categories.json                   categoriesManifest
 * ```
 */
export interface ContentLayout {
    /** Directory holding one directory per post. Default `article`. */
    postsDir: string;
    /** Post body inside a post directory. Default `index.mdx`. */
    postFile: string;
    /** Image directory inside a post directory. Default `assets`. */
    assetsDir: string;
    /** Generated manifest of every published post. Default `article.json`. */
    postsManifest: string;
    /** Generated slug → uuid map. Default `slug-index.json`. */
    slugIndex: string;
    /** Generated manifest of every category. Default `categories.json`. */
    categoriesManifest: string;
}

/** The layout used when none (or only part of one) is given. */
export const DEFAULT_CONTENT_LAYOUT: Readonly<ContentLayout> = Object.freeze({
    postsDir: "article",
    postFile: "index.mdx",
    assetsDir: "assets",
    postsManifest: "article.json",
    slugIndex: "slug-index.json",
    categoriesManifest: "categories.json",
});

// The names become repo paths, file system paths, a git pathspec, Hono route
// patterns and URLs, so only plain segments are allowed.
const SEGMENT = /^[A-Za-z0-9._-]+$/;

/**
 * Fill a partial layout with {@link DEFAULT_CONTENT_LAYOUT}. Throws on an
 * unknown key (a typo would otherwise fall back to the default silently), a
 * name that is not a single plain segment (`[A-Za-z0-9._-]`, not `.` /
 * `..`), or names that share a directory and collide (with each other or
 * with the fixed `categories` / `info.json`), which would make
 * `hagaki generate` overwrite one file with another.
 */
export function resolveContentLayout(
    layout?: Partial<ContentLayout>,
): ContentLayout {
    const resolved = { ...DEFAULT_CONTENT_LAYOUT };
    for (const [key, value] of Object.entries(layout ?? {})) {
        if (!Object.hasOwn(DEFAULT_CONTENT_LAYOUT, key)) {
            throw new Error(`hagaki: unknown layout key "${key}"`);
        }
        if (value === undefined) continue;
        if (
            typeof value !== "string" ||
            !SEGMENT.test(value) ||
            value === "." ||
            value === ".."
        ) {
            throw new Error(
                `hagaki: layout.${key} must be a single path segment, got ${JSON.stringify(value)}`,
            );
        }
        resolved[key as keyof ContentLayout] = value;
    }
    const r = resolved;
    for (const names of [
        // Content root.
        [r.postsDir, r.postsManifest, r.slugIndex, r.categoriesManifest],
        // Content root, with the fixed categories source dir.
        [r.postsDir, "categories"],
        // One post directory, with the generated `info.json`.
        [r.postFile, r.assetsDir, "info.json"],
    ]) {
        if (new Set(names).size !== names.length) {
            throw new Error(
                `hagaki: layout names must differ, got ${JSON.stringify(names)}`,
            );
        }
    }
    return resolved;
}

/** `/<postsDir>/<uuid>/<assetsDir>/` — CDN URL prefix of a post's images. */
export function postAssetsUrlPrefix(
    layout: ContentLayout,
    uuid: string,
): string {
    return `/${layout.postsDir}/${uuid}/${layout.assetsDir}/`;
}
