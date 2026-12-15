export interface Thumbnail {
    /** Image uuid — the file lives at `article/<uuid>/assets/<imageId>.avif`. */
    imageId: string;
    /** Base64-encoded blurhash (the stored `blurhash64` form). */
    blurhash64: string;
}

export interface HistoryEntry {
    date: string;
    /**
     * Auth user id of whoever made the edit (the id the app embedded in the
     * committer name — typically `session.user.id`). `null` when it can't be
     * recovered: commits outside the `"<name> (<id>)"` convention, or
     * imported entries without one.
     */
    userId: string | null;
    /** `imported` = pre-git history from frontmatter `modified`; `git` = commit. */
    source: "imported" | "git";
    /** Commit sha for `source: "git"` entries. */
    commit?: string;
}

/**
 * Frontmatter `modified` entry — migration only: pre-git history imported
 * from a previous system.
 */
export interface ImportedEdit {
    date: string;
    /**
     * Auth user id of the editor, in the same id space as git history.
     * Absent when only the date is known (`hagaki migrate` writes these).
     */
    userId?: string;
}

/**
 * What a post filled in for the option fields its category declares, keyed by
 * the same keys as {@link Category.option}. Stored under `option:` in the
 * frontmatter, so a category can declare new fields without colliding with the
 * post's own keys. An `"enum"` field holds the chosen
 * {@link CategoryOptionEnumValue.id}.
 */
export type PostOptionValues = Record<string, string | number | boolean>;

export interface Post {
    title: string;
    slug: string;
    /**
     * Stable directory identifier. A post lives at
     * `content/article/<uuid>/index.mdx` and its images at
     * `content/article/<uuid>/assets/`. `slug` may change over the post's
     * lifetime; `uuid` never does.
     */
    uuid: string;
    /** Omitted from the frontmatter by `savePost` when empty. */
    description?: string;
    /**
     * Slug of the post's category (`categories/<slug>.json`). Optional so a
     * blog without categories writes none; `savePost` omits it when empty.
     */
    category?: string;
    thumbnail: Thumbnail | null;
    /**
     * Derived by the content pipeline (`info.json` / manifest) from the
     * imported history + git commits; `null` when not generated yet.
     */
    created: string | null;
    updated: string | null;
    /**
     * Values for the option fields the post's category declares. Omitted when
     * the post has none — hagaki neither requires nor interprets them.
     */
    option?: PostOptionValues;
}

export interface PostDetail extends Post {
    body: string;
    /**
     * Migration only: edit history imported from a pre-git system (see the
     * content format's `modified`). Git commits are the primary history;
     * posts that were never migrated omit it.
     */
    modified?: ImportedEdit[];
    /**
     * Draft posts stay out of the generated manifests (`article.json`,
     * `slug-index.json`) and the content worker refuses to serve their
     * `article/<uuid>/` files, so they are only reachable through the
     * repository. Omitted (not `false`) on published posts.
     */
    draft?: boolean;
    /**
     * Auth user ids (typically better-auth's `session.user.id`, see
     * `userIdFromSession`) the post's frontmatter lists as its editors
     * (`editor: [id, id]`). hagaki only carries the list — what it means
     * (e.g. "only these users may edit") is up to the app, since the core
     * has no notion of permissions. Not to be confused with the generated
     * `editors` ({@link EditorSummary}), which records who *did* edit.
     * Trimmed and deduplicated; omitted (not `[]`) when empty.
     */
    editor?: string[];
    /**
     * Frontmatter keys hagaki has no field for (`tags`, `lang`, ...), in
     * file order. `savePost` writes them back after the known keys; a key
     * that collides with a known one is dropped, and so is an `undefined`
     * value. Integer-like keys (`2024`) do not keep their order: JavaScript
     * moves them first, so they are written before `title`. hagaki never
     * interprets the values. Omitted when the frontmatter has no such keys.
     */
    extra?: Record<string, unknown>;
}

/**
 * Per-article edit summary for one user, folded out of the merged history
 * by the generate step.
 */
export interface EditorSummary {
    /** Auth user id (see {@link HistoryEntry.userId}). */
    userId: string;
    /** Number of edits this user made to the article. */
    edits: number;
    /** When this user last edited the article. */
    lastEditedAt: string;
}

/**
 * One `article.json` manifest entry. Carries `editors` instead of the full
 * `history` so "articles edited by user X" doesn't require fetching every
 * article's `info.json`.
 */
export interface ArticleSummary extends Post {
    editors: EditorSummary[];
}

/** Shape of a generated `article/<uuid>/info.json`. */
export interface ArticleInfo extends Post {
    history: HistoryEntry[];
}

export interface GetAllPostsOptions {
    sortBy?: "created" | "updated" | "title";
    order?: "asc" | "desc";
}

/** Value kinds a {@link CategoryOptionField} can hold. */
export type CategoryOptionFieldType =
    "string" | "integer" | "number" | "boolean" | "enum";

/**
 * One choice of an `"enum"` field. `id` is what the article frontmatter
 * stores; `display` is what an editor shows in the picker, so renaming a
 * choice never rewrites the articles that picked it.
 */
export interface CategoryOptionEnumValue {
    id: string;
    display: string;
}

/**
 * One extra frontmatter field that posts in a category carry, described well
 * enough for an editor to render an input for it without knowing what the
 * field means. A wiki about places declares coordinates; one about releases
 * declares a version — hagaki stays out of it either way.
 */
export interface CategoryOptionField {
    type: CategoryOptionFieldType;
    /** Input label. Falls back to the field key. */
    label?: string;
    /** Help text shown alongside the input. */
    description?: string;
    /** Placeholder for an empty input. */
    placeholder?: string;
    /** Whether a post in this category must fill it in. */
    required?: boolean;
    /**
     * Choices for an `"enum"` field, in the order an editor should show them.
     * Only meaningful when `type` is `"enum"`; the frontmatter holds the
     * selected {@link CategoryOptionEnumValue.id}.
     */
    enum?: CategoryOptionEnumValue[];
    /**
     * Value an editor pre-fills a new post's input with. Matches `type` —
     * an `"enum"` field defaults to one of its
     * {@link CategoryOptionEnumValue.id}s. Existing posts are untouched:
     * this is an editing convenience, not a fallback applied on read.
     */
    default?: string | number | boolean;
}

export interface Category {
    title: string;
    slug: string;
    body: string;
    /**
     * Extra frontmatter fields posts in this category carry, keyed by the
     * frontmatter key they are stored under. Categories whose posts carry
     * nothing extra omit it.
     */
    option?: Record<string, CategoryOptionField>;
}

export interface SaveResult {
    commitSha: string;
    commitUrl: string;
    path: string;
    /**
     * Blob sha of the `index.mdx` just written; pass it as the next save's
     * `expectedSha`.
     */
    sha: string;
}

export interface CommitWithChecks {
    commit: unknown;
    checks: unknown;
}

/** @deprecated use {@link Post} */
export type WikiPost = Post;
/** @deprecated use {@link PostDetail} */
export type WikiPostDetail = PostDetail;
/** @deprecated use {@link Category} */
export type WikiCategory = Category;
/** @deprecated use {@link Thumbnail} */
export type WikiThumbnail = Thumbnail;
/** @deprecated use {@link HistoryEntry} */
export type WikiHistoryEntry = HistoryEntry;
