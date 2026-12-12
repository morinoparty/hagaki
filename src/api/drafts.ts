import type { WikiPostDetail } from "./types.js";

/**
 * Default cap on repository reads when the CDN manifest is unavailable,
 * kept under Cloudflare Workers' 50-subrequest limit with room to spare.
 */
export const DEFAULT_DRAFT_LIMIT = 40;

/**
 * Default number of `getFromRepo` calls in flight, matching Cloudflare
 * Workers' 6 simultaneous open connections.
 */
export const DEFAULT_DRAFT_CONCURRENCY = 6;

export interface ListDraftsOptions {
    /**
     * Uuids the CDN already serves (`posts.list()`), skipped without a
     * repository read. Defaults to none.
     */
    publishedUuids?: ReadonlySet<string>;
    /**
     * Whether {@link publishedUuids} comes from a CDN manifest that loaded.
     * When `false` every repository post is a candidate, so at most
     * {@link limit} of them are read. Defaults to `true` when
     * `publishedUuids` is given, `false` otherwise.
     */
    cdnLoaded?: boolean;
    /**
     * Most posts read when the CDN is not loaded; the rest are skipped, so
     * the result may miss drafts. Defaults to {@link DEFAULT_DRAFT_LIMIT}.
     */
    limit?: number;
    /**
     * Most repository reads in flight at once. Defaults to
     * {@link DEFAULT_DRAFT_CONCURRENCY}.
     */
    concurrency?: number;
}

export interface ListDraftsDeps {
    listUuids(): Promise<string[]>;
    getPost(uuid: string): Promise<WikiPostDetail | null>;
}

/**
 * Read every repository post the CDN does not serve and keep the drafts,
 * sorted by `title`, then `slug`. Rejects if any repository read fails.
 */
export async function listDrafts(
    deps: ListDraftsDeps,
    options?: ListDraftsOptions,
): Promise<WikiPostDetail[]> {
    const published = options?.publishedUuids ?? new Set<string>();
    const cdnLoaded = options?.cdnLoaded ?? options?.publishedUuids != null;
    const limit = Math.max(0, options?.limit ?? DEFAULT_DRAFT_LIMIT);
    const concurrency = Math.max(
        1,
        Math.floor(options?.concurrency ?? DEFAULT_DRAFT_CONCURRENCY) || 1,
    );

    let candidates = (await deps.listUuids()).filter(
        (uuid) => !published.has(uuid),
    );
    // Without the manifest every post looks unpublished: an unbounded read
    // would exhaust the Workers subrequest budget or the GitHub rate limit.
    if (!cdnLoaded) candidates = candidates.slice(0, limit);

    const posts: (WikiPostDetail | null)[] = [];
    let next = 0;
    async function worker(): Promise<void> {
        while (next < candidates.length) {
            const i = next++;
            posts[i] = await deps.getPost(candidates[i] as string);
        }
    }
    await Promise.all(
        Array.from(
            { length: Math.min(concurrency, candidates.length) },
            worker,
        ),
    );

    // YAML may parse `title: 2024` as a number, so compare as strings.
    return posts
        .filter((post): post is WikiPostDetail => post?.draft === true)
        .sort(
            (a, b) =>
                String(a.title).localeCompare(String(b.title)) ||
                String(a.slug).localeCompare(String(b.slug)),
        );
}
