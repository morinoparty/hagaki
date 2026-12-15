import { type Context, Hono } from "hono";
import { type ContentLayout, resolveContentLayout } from "../api/layout.js";

/**
 * The Workers Assets binding — structurally typed so consumers don't need
 * `@cloudflare/workers-types` to build.
 */
export interface AssetsFetcher {
    fetch(request: Request): Promise<Response>;
}

export interface ContentWorkerEnv {
    ASSETS: AssetsFetcher;
}

/** How long a fetched publish allow-list stays valid, per isolate. */
const PUBLISHED_TTL_MS = 60_000;

export interface ContentAppOptions {
    /**
     * Names inside the deployed content directory — the same layout given to
     * `hagaki generate --layout` and the client. Unset keys keep the
     * defaults (see {@link ContentLayout}).
     */
    layout?: Partial<ContentLayout>;
}

/**
 * Content-serving worker for a hagaki content repository, meant to sit in
 * front of a Workers Static Assets deployment of the `content/` directory
 * with `runWorkerFirst` covering `/<postsDir>/*` (`/article/*` by default):
 *
 * ```ts
 * // cloudflare.config.ts (+ `assetsDirectory: "./content"` in
 * // wrangler.config.ts)
 * worker: {
 *     entrypoint: "src/index.ts",
 *     assets: { runWorkerFirst: ["/article/*"] },
 *     env: { ASSETS: bindings.assets() },
 * }
 * ```
 *
 * `runWorkerFirst` must match `layout.postsDir`: requests it doesn't route
 * here are served straight from the assets, drafts included.
 *
 * Requests for a draft post's files (`<postsDir>/<uuid>/<postFile>`,
 * `info.json`, `<assetsDir>/*`) return 404; everything else passes through
 * to the static assets. Draft posts are only reachable through the
 * repository.
 */
export function createContentApp(
    options?: ContentAppOptions,
): Hono<{ Bindings: ContentWorkerEnv }> {
    const layout = resolveContentLayout(options?.layout);
    const app = new Hono<{ Bindings: ContentWorkerEnv }>();
    let publishedCache: { uuids: Set<string>; fetchedAt: number } | null = null;

    /**
     * The set of published post uuids = the values of the generated slug
     * index (drafts never get an entry). Read through the ASSETS binding so
     * the worker sees exactly the deployed generation.
     *
     * Fail-closed: when the index can't be read, nothing under the posts
     * directory is served — a missing generate step must not expose drafts.
     */
    async function publishedUuids(
        assets: AssetsFetcher,
        requestUrl: string,
    ): Promise<Set<string> | null> {
        const now = Date.now();
        if (
            publishedCache &&
            now - publishedCache.fetchedAt < PUBLISHED_TTL_MS
        ) {
            return publishedCache.uuids;
        }
        try {
            const url = new URL(`/${layout.slugIndex}`, requestUrl);
            const res = await assets.fetch(new Request(url));
            if (!res.ok) return null;
            const index = (await res.json()) as Record<string, string>;
            const uuids = new Set(Object.values(index));
            publishedCache = { uuids, fetchedAt: now };
            return uuids;
        } catch {
            return null;
        }
    }

    const serveArticle = async (c: Context<{ Bindings: ContentWorkerEnv }>) => {
        const uuid = c.req.param("uuid");
        const published = await publishedUuids(c.env.ASSETS, c.req.url);
        if (!uuid || !published?.has(uuid)) return c.notFound();
        return c.env.ASSETS.fetch(c.req.raw);
    };

    app.get(`/${layout.postsDir}/:uuid`, serveArticle);
    app.get(`/${layout.postsDir}/:uuid/*`, serveArticle);
    // run_worker_first should only route the posts directory here, but stay
    // transparent for anything else that reaches the worker.
    app.all("*", (c) => c.env.ASSETS.fetch(c.req.raw));

    return app;
}
