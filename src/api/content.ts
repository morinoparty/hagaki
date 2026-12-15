import { parseFrontmatter } from "./frontmatter.js";
import { type ContentLayout, DEFAULT_CONTENT_LAYOUT } from "./layout.js";
import { type PollOptions, pollUntil } from "./poll.js";
import { safeDecode, toUrlSlug } from "./slug.js";
import type {
    ArticleSummary,
    Category,
    GetAllPostsOptions,
    ImportedEdit,
    PostDetail,
    PostOptionValues,
    Thumbnail,
} from "./types.js";

export interface ContentConfig {
    cdnBaseUrl: string;
    /**
     * Explicit CDN paths. Each one defaults to the client's `layout` (see
     * {@link ContentLayout}); set them only for URLs the layout can't
     * express.
     */
    paths?: {
        /** Manifest listing every post (defaults to `/<postsManifest>`). */
        posts?: string;
        /** Manifest listing every category (defaults to `/<categoriesManifest>`). */
        categories?: string;
        /** slug → uuid map (defaults to `/<slugIndex>`). */
        slugIndex?: string;
        /**
         * Resolve a post's body URL given its directory uuid. Defaults to
         * `/<postsDir>/<uuid>/<postFile>`.
         */
        postByUuid?: (uuid: string) => string;
        /**
         * Resolve a post's generated `info.json` URL given its directory
         * uuid. Defaults to `/<postsDir>/<uuid>/info.json`.
         */
        postInfoByUuid?: (uuid: string) => string;
    };
}

export interface ContentFetcherDeps {
    config: ContentConfig;
    fetchImpl: typeof fetch;
    /** Defaults to {@link DEFAULT_CONTENT_LAYOUT}. */
    layout?: ContentLayout;
}

function joinUrl(base: string, path: string): string {
    const b = base.endsWith("/") ? base.slice(0, -1) : base;
    const p = path.startsWith("/") ? path : `/${path}`;
    return `${b}${p}`;
}

function layoutOf(deps: ContentFetcherDeps): ContentLayout {
    return deps.layout ?? DEFAULT_CONTENT_LAYOUT;
}
function postsPath(deps: ContentFetcherDeps): string {
    return deps.config.paths?.posts ?? `/${layoutOf(deps).postsManifest}`;
}
function categoriesPath(deps: ContentFetcherDeps): string {
    return (
        deps.config.paths?.categories ?? `/${layoutOf(deps).categoriesManifest}`
    );
}
function slugIndexPath(deps: ContentFetcherDeps): string {
    return deps.config.paths?.slugIndex ?? `/${layoutOf(deps).slugIndex}`;
}
function postByUuidPath(deps: ContentFetcherDeps, uuid: string): string {
    const fn = deps.config.paths?.postByUuid;
    if (fn) return fn(uuid);
    const { postsDir, postFile } = layoutOf(deps);
    return `/${postsDir}/${encodeURIComponent(uuid)}/${postFile}`;
}
function postInfoByUuidPath(deps: ContentFetcherDeps, uuid: string): string {
    const fn = deps.config.paths?.postInfoByUuid;
    if (fn) return fn(uuid);
    return `/${layoutOf(deps).postsDir}/${encodeURIComponent(uuid)}/info.json`;
}

export function parseThumbnail(value: unknown): Thumbnail | null {
    if (typeof value !== "object" || value === null) return null;
    const { imageId, blurhash64 } = value as {
        imageId?: unknown;
        blurhash64?: unknown;
    };
    if (typeof imageId !== "string" || !imageId) return null;
    return {
        imageId,
        blurhash64: typeof blurhash64 === "string" ? blurhash64 : "",
    };
}

/**
 * Read the frontmatter `option:` map. YAML hands back whatever was written —
 * dates, nulls, nested maps — so only the scalars an option field can hold
 * survive; a map with nothing usable in it is dropped entirely.
 */
export function parseOptionValues(
    value: unknown,
): PostOptionValues | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return undefined;
    }
    const values: PostOptionValues = {};
    for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
        if (
            typeof raw === "string" ||
            typeof raw === "number" ||
            typeof raw === "boolean"
        ) {
            values[key] = raw;
        }
    }
    return Object.keys(values).length > 0 ? values : undefined;
}

export function toIsoDate(value: unknown): string | null {
    if (value instanceof Date) return value.toISOString();
    if (typeof value === "string" && value) {
        const t = Date.parse(value);
        if (!Number.isNaN(t)) return new Date(t).toISOString();
    }
    return null;
}

function parseImportedEdits(value: unknown): ImportedEdit[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const edits: ImportedEdit[] = [];
    for (const raw of value) {
        if (typeof raw !== "object" || raw === null) continue;
        // Only `userId` is read: the old `player` key (hagaki <= 0.3) is not a
        // fallback, content has to be migrated (see the README).
        const { date, userId } = raw as { date?: unknown; userId?: unknown };
        const iso = toIsoDate(date);
        if (!iso) continue;
        edits.push(
            typeof userId === "string" ? { date: iso, userId } : { date: iso },
        );
    }
    return edits.length > 0 ? edits : undefined;
}

/**
 * Normalize the frontmatter `editor` list. Only a YAML array is accepted —
 * any other shape (including a comma-separated string) is ignored. Entries
 * are trimmed, empties and non-strings dropped, and duplicates removed
 * (first occurrence wins). Values are not otherwise validated or
 * canonicalized — matching them against a user id is the app's job.
 *
 * @returns the cleaned list, or `undefined` when nothing is left so callers
 *   can omit the field entirely.
 */
export function parseEditorList(value: unknown): string[] | undefined {
    if (!Array.isArray(value)) return undefined;

    const editors = new Set<string>();
    for (const item of value) {
        if (typeof item !== "string") continue;
        const trimmed = item.trim();
        if (trimmed) editors.add(trimmed);
    }
    return editors.size > 0 ? [...editors] : undefined;
}

/** Frontmatter keys that `parsePostMarkdown` maps to named fields. */
const KNOWN_FRONTMATTER_KEYS = new Set([
    "title",
    "slug",
    "uuid",
    "description",
    "category",
    "thumbnail",
    "modified",
    "option",
    "draft",
    "editor",
]);

/**
 * Keep the frontmatter keys hagaki does not model (`tags`, `lang`, ...), so
 * a save writes them back instead of dropping them. Known keys are removed —
 * the named fields win on conflict — and the remaining keys keep their
 * order, except that integer-like keys (`2024`) move first, as in any
 * JavaScript object. `undefined` values are dropped, so setting a key to
 * `undefined` removes it. hagaki only carries the values and never
 * interprets them.
 *
 * @returns the unknown keys, or `undefined` when there are none so callers
 *   can omit the field entirely.
 */
export function parseExtraFrontmatter(
    value: unknown,
): Record<string, unknown> | undefined {
    if (typeof value !== "object" || value === null || Array.isArray(value)) {
        return undefined;
    }
    const extra = Object.fromEntries(
        Object.entries(value).filter(
            ([k, v]) => !KNOWN_FRONTMATTER_KEYS.has(k) && v !== undefined,
        ),
    );
    return Object.keys(extra).length > 0 ? extra : undefined;
}

export async function listPosts(
    deps: ContentFetcherDeps,
    options?: GetAllPostsOptions,
    signal?: AbortSignal,
): Promise<ArticleSummary[]> {
    const url = joinUrl(deps.config.cdnBaseUrl, postsPath(deps));
    const res = await deps.fetchImpl(url, signal && { signal });
    if (!res.ok) throw new Error(`Failed to fetch posts: ${res.status}`);
    const posts = (await res.json()) as ArticleSummary[];

    if (options?.sortBy) {
        const { sortBy, order = "desc" } = options;
        const dir = order === "asc" ? 1 : -1;
        posts.sort((a, b) => {
            if (sortBy === "title") return a.title.localeCompare(b.title) * dir;
            // `created` / `updated` are ISO 8601 — lexicographic order is
            // chronological. Posts without generated metadata sort last.
            const av = a[sortBy] ?? "";
            const bv = b[sortBy] ?? "";
            if (av === bv) return 0;
            if (!av) return 1;
            if (!bv) return -1;
            return av.localeCompare(bv) * dir;
        });
    }
    return posts;
}

/**
 * Wait until the CDN's posts manifest (`article.json`) lists `uuid` — i.e. a commit that added
 * the post has been deployed. Resolves `false` on timeout. Drafts never
 * appear, and a post that was already listed resolves at once.
 */
export async function waitForPostOnCdn(
    deps: ContentFetcherDeps,
    uuid: string,
    options?: PollOptions,
): Promise<boolean> {
    const id = uuid.toLowerCase();
    return pollUntil(
        async (signal) =>
            (await listPosts(deps, undefined, signal)).some(
                (p) => p.uuid.toLowerCase() === id,
            ),
        (listed) => listed,
        options,
    );
}

/**
 * Load `index.mdx` (frontmatter + body) and the generated `info.json`
 * (created/updated derived from imported + git history) for one post. A
 * missing `info.json` — e.g. content served without the generate step — just
 * leaves `created`/`updated` as `null`.
 */
/**
 * Parse one `index.mdx` (frontmatter + body) into a post. Exposed so callers
 * that read the file from somewhere other than the CDN — e.g. the repository
 * itself, for an editor that must see not-yet-deployed changes — get the same
 * shape as `posts.getByUuid`.
 */
export function parsePostMarkdown(
    markdown: string,
    uuid: string,
    generated?: { created?: string | null; updated?: string | null },
): PostDetail {
    const { data, content } = parseFrontmatter(markdown);
    const option = parseOptionValues(data.option);
    const editor = parseEditorList(data.editor);
    const extra = parseExtraFrontmatter(data);
    return {
        title: (data.title as string | undefined) ?? "",
        slug: (data.slug as string | undefined) ?? "",
        // The directory the file was read from is the uuid that counts (it is
        // what `hagaki generate` writes to the manifests); a differing
        // frontmatter value is ignored, so a save rewrites it to match.
        uuid,
        description: (data.description as string | undefined) ?? "",
        category: (data.category as string | undefined) ?? "",
        thumbnail: parseThumbnail(data.thumbnail),
        created: toIsoDate(generated?.created),
        updated: toIsoDate(generated?.updated),
        modified: parseImportedEdits(data.modified),
        ...(option ? { option } : {}),
        ...(data.draft === true ? { draft: true } : {}),
        ...(editor ? { editor } : {}),
        ...(extra ? { extra } : {}),
        body: content,
    };
}

export async function getPostByUuid(
    deps: ContentFetcherDeps,
    uuid: string,
): Promise<PostDetail | null> {
    const { config, fetchImpl } = deps;
    const [postRes, infoRes] = await Promise.all([
        fetchImpl(joinUrl(config.cdnBaseUrl, postByUuidPath(deps, uuid))),
        fetchImpl(joinUrl(config.cdnBaseUrl, postInfoByUuidPath(deps, uuid))),
    ]);
    if (!postRes.ok) return null;
    const markdown = await postRes.text();

    let created: string | null = null;
    let updated: string | null = null;
    if (infoRes.ok) {
        const info = (await infoRes.json()) as {
            created?: unknown;
            updated?: unknown;
        };
        created = toIsoDate(info.created);
        updated = toIsoDate(info.updated);
    }

    return parsePostMarkdown(markdown, uuid, { created, updated });
}

/**
 * Resolve a post by its human-facing slug via the generated
 * `slug-index.json` (O(1)), falling back to a manifest scan when the index
 * is missing. Accepts the normalized slug (as written by `hagaki generate`),
 * the raw frontmatter slug, or a legacy double-encoded slug that earlier
 * releases generated for frontmatter slugs already stored percent-encoded
 * (e.g. `%25e3%2581%2582` for `%E3%81%82`), so old permalinks keep resolving.
 * Returns `null` if no post has that slug.
 */
export async function getPostBySlug(
    deps: ContentFetcherDeps,
    slug: string,
): Promise<PostDetail | null> {
    const uuid = await findUuidBySlug(deps, slug);
    return uuid ? getPostByUuid(deps, uuid) : null;
}

/**
 * Uuid of the published post that owns `slug`, looked up the same way as
 * {@link getPostBySlug} but without fetching the post. `null` if none.
 */
export async function findUuidBySlug(
    deps: ContentFetcherDeps,
    slug: string,
): Promise<string | null> {
    const candidates = slugLookupKeys(slug);
    const url = joinUrl(deps.config.cdnBaseUrl, slugIndexPath(deps));
    const res = await deps.fetchImpl(url);
    if (res.ok) {
        const index = (await res.json()) as Record<string, string>;
        // `Object.hasOwn` keeps names like "constructor" from hitting the
        // prototype.
        const key = candidates.find((c) => Object.hasOwn(index, c));
        return (key === undefined ? undefined : index[key]) || null;
    }
    const posts = await listPosts(deps);
    const match = candidates
        .map((c) => posts.find((p) => p.slug === c))
        .find((p) => p !== undefined);
    return match?.uuid ?? null;
}

/**
 * Every category, sorted by slug. A missing manifest (404) means the content
 * has no categories, so it yields `[]`; other failures still throw.
 */
export async function listCategories(
    deps: ContentFetcherDeps,
): Promise<Category[]> {
    const url = joinUrl(deps.config.cdnBaseUrl, categoriesPath(deps));
    const res = await deps.fetchImpl(url);
    if (res.status === 404) return [];
    if (!res.ok) throw new Error(`Failed to fetch categories: ${res.status}`);
    const categories = (await res.json()) as Category[];
    categories.sort((a, b) => a.slug.localeCompare(b.slug));
    return categories;
}

/**
 * Keys to try for a slug, in order: the slug as given (callers linking with
 * manifest slugs already pass the normalized form), the key `generate` writes
 * for a raw frontmatter slug, and the current key for a legacy slug that
 * older `generate` encoded twice. Decoding the legacy key once yields the
 * stored frontmatter slug, which `toUrlSlug` normalizes to today's key.
 */
function slugLookupKeys(slug: string): string[] {
    return [...new Set([slug, toUrlSlug(slug), toUrlSlug(safeDecode(slug))])];
}
