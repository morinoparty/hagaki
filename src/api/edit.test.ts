import { describe, expect, it } from "vite-plus/test";
import { isUuid } from "../uuid.js";
import { createEmptyPost, getPostForEdit } from "./edit.js";
import type { FilesDeps } from "./files.js";

const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";
const cdnBase = "https://cdn.test";
const mdx = (body: string) => `---\ntitle: T\nslug: hello\n---\n${body}`;

/** Every CDN URL and repo path requested by the last {@link load}. */
let requested: string[] = [];

/**
 * Run `getPostForEdit` against a fake CDN (`cdn`: URL path → body) and a fake
 * repository (`repo`: path → text) whose blob sha is always `"blob-sha"`.
 */
function load(
    ref: { slug?: string; uuid?: string },
    cdn: Record<string, string>,
    repo: Record<string, string>,
) {
    requested = [];
    const fetchImpl = (async (url: string) => {
        requested.push(url);
        const body = cdn[url.slice(cdnBase.length)];
        return new Response(body ?? null, { status: body ? 200 : 404 });
    }) as typeof fetch;
    const octokit = {
        request: async (_route: string, p: { path: string }) => {
            requested.push(p.path);
            const text = repo[p.path];
            if (text === undefined) throw { status: 404 };
            return {
                data: {
                    type: "file",
                    path: p.path,
                    sha: "blob-sha",
                    content: btoa(text),
                },
            };
        },
    };
    return getPostForEdit(
        {
            content: { config: { cdnBaseUrl: cdnBase }, fetchImpl },
            files: {
                octokit,
                owner: "o",
                repo: "r",
                branch: "main",
            } as unknown as FilesDeps,
            contentPath: "content/article",
        },
        ref,
    );
}

/** A deployed site with no posts. */
const noPosts = { "/slug-index.json": "{}" };
const repoPath = `content/article/${uuid}/index.mdx`;
const published = {
    "/slug-index.json": JSON.stringify({ hello: uuid }),
    [`/article/${uuid}/index.mdx`]: mdx("stale cdn body"),
    [`/article/${uuid}/info.json`]: JSON.stringify({
        created: "2024-01-01T00:00:00.000Z",
        updated: "2024-02-01T00:00:00.000Z",
    }),
};

describe("getPostForEdit", () => {
    it("reads the repo body and takes the dates from the CDN", async () => {
        const r = await load({ slug: "hello" }, published, {
            [repoPath]: mdx("repo body"),
        });
        expect(r.isNew).toBe(false);
        expect(r.sha).toBe("blob-sha");
        expect(r.post.uuid).toBe(uuid);
        expect(r.post.body).toBe("repo body");
        expect(r.post.created).toBe("2024-01-01T00:00:00.000Z");
        expect(r.post.updated).toBe("2024-02-01T00:00:00.000Z");
    });

    it("finds a post only in the repo by its uuid", async () => {
        const r = await load(
            { slug: "hello", uuid },
            {},
            {
                [repoPath]: mdx("draft"),
            },
        );
        expect(r.isNew).toBe(false);
        expect(r.post.body).toBe("draft");
        expect(r.post.created).toBeNull();
    });

    it("mints a uuid for a new post", async () => {
        const r = await load({ slug: "new" }, noPosts, {});
        expect(r.isNew).toBe(true);
        expect(r.sha).toBeNull();
        expect(r.post.slug).toBe("new");
        expect(isUuid(r.post.uuid)).toBe(true);
    });

    it("ignores an invalid uuid instead of using it in a path", async () => {
        const bad = "../../.github/workflows/x";
        const r = await load({ slug: "new", uuid: bad }, noPosts, {});
        expect(r.isNew).toBe(true);
        expect(r.post.uuid).not.toBe(bad);
        expect(requested.some((u) => u.includes(bad))).toBe(false);
    });

    it("ignores a non-uuid value in the CDN slug-index", async () => {
        const index = {
            "/slug-index.json": '{"new":"../../x"}',
            "/article/..%2F..%2Fx/index.mdx": mdx("tampered"),
        };
        const r = await load({ slug: "new" }, index, {});
        expect(r.isNew).toBe(true);
        expect(isUuid(r.post.uuid)).toBe(true);
        expect(requested.some((u) => u.startsWith("content/"))).toBe(false);
    });

    it("matches an uppercase uuid to the lowercase repo path", async () => {
        const r = await load(
            { uuid: uuid.toUpperCase() },
            {},
            {
                [repoPath]: mdx("draft"),
            },
        );
        expect(r.isNew).toBe(false);
        expect(r.post.uuid).toBe(uuid);
    });
});

describe("createEmptyPost", () => {
    it("rejects an invalid uuid", () => {
        expect(() => createEmptyPost({ uuid: "nope" })).toThrow();
        expect(createEmptyPost({ uuid }).uuid).toBe(uuid);
    });
});
