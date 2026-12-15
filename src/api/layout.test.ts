import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { generateManifests } from "../cli/generate.js";
import { createContentApp } from "../content-worker/index.js";
import { defaultImageUrl } from "../render/Image.js";
import { createHagakiClient } from "./client.js";
import { type ContentLayout, resolveContentLayout } from "./layout.js";
import { savePost } from "./posts.js";

const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";
const draftUuid = "1f95538c-f931-4616-8b39-88cb608c90b4";
const imageId = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const avif = new Uint8Array([
    0,
    0,
    0,
    16,
    ...new TextEncoder().encode("ftypavif"),
    0,
    0,
    0,
    0,
]);

const layout: ContentLayout = {
    postsDir: "posts",
    postFile: "post.md",
    assetsDir: "media",
    postsManifest: "posts.json",
    slugIndex: "slugs.json",
    categoriesManifest: "cats.json",
};

/** Commit `post` through `savePost` and return the committed tree. */
async function saveTree(postUuid: string, draft: boolean) {
    const tree: { path: string; content?: string }[] = [];
    const octokit = {
        rest: {
            git: {
                getRef: async () => ({ data: { object: { sha: "base" } } }),
                getCommit: async () => ({ data: { tree: { sha: "t" } } }),
                createBlob: async () => ({ data: { sha: "blob" } }),
                createTree: async (p: { tree: typeof tree }) => {
                    tree.push(...p.tree);
                    return { data: { sha: "tree" } };
                },
                createCommit: async () => ({
                    data: { sha: "c", html_url: "u" },
                }),
                updateRef: async () => ({}),
            },
        },
    };
    const result = await savePost(
        {
            octokit: octokit as never,
            repo: {
                owner: "o",
                repo: "r",
                branch: "b",
                contentPath: `content/${layout.postsDir}`,
                layout,
            },
        },
        {
            title: "T",
            slug: draft ? "draft" : "hello",
            uuid: postUuid,
            thumbnail: null,
            created: null,
            updated: null,
            body: `<Image imageId="${imageId}" />\n`,
            ...(draft ? { draft: true } : {}),
        },
        { images: [{ imageId, content: avif }] },
    );
    return { result, paths: tree.map((t) => t.path) };
}

describe("resolveContentLayout", () => {
    it("keeps today's names by default", () => {
        expect(resolveContentLayout()).toEqual({
            postsDir: "article",
            postFile: "index.mdx",
            assetsDir: "assets",
            postsManifest: "article.json",
            slugIndex: "slug-index.json",
            categoriesManifest: "categories.json",
        });
    });

    it("rejects unknown keys and names that are not one segment", () => {
        expect(() =>
            resolveContentLayout({ postDir: "x" } as Partial<ContentLayout>),
        ).toThrow(/unknown layout key/);
        expect(() => resolveContentLayout({ postsDir: "../x" })).toThrow();
        expect(() => resolveContentLayout({ assetsDir: ".." })).toThrow();
        expect(() => resolveContentLayout({ postsDir: "a/b" })).toThrow();
    });

    it("rejects names that would overwrite each other", () => {
        expect(() => resolveContentLayout({ postFile: "info.json" })).toThrow(
            /must differ/,
        );
        expect(() =>
            resolveContentLayout({ slugIndex: "article.json" }),
        ).toThrow(/must differ/);
        expect(() => resolveContentLayout({ postsDir: "categories" })).toThrow(
            /must differ/,
        );
    });
});

describe("a non-default layout end to end", () => {
    let tmp: string | undefined;
    afterEach(async () => {
        if (tmp) await fs.rm(tmp, { recursive: true, force: true });
    });

    it("save → generate → worker → posts.getByUuid → Image", async () => {
        // 1. save: the body and image land under the layout's names.
        const { result, paths } = await saveTree(uuid, false);
        expect(result.path).toBe(`content/posts/${uuid}/post.md`);
        expect(paths).toContain(`content/posts/${uuid}/media/${imageId}.avif`);

        // Write what was committed (plus a draft) into a content checkout.
        const dir = await fs.mkdtemp(path.join(tmpdir(), "hagaki-layout-"));
        tmp = dir;
        for (const [id, draft] of [
            [uuid, false],
            [draftUuid, true],
        ] as const) {
            await fs.mkdir(path.join(dir, "posts", id, "media"), {
                recursive: true,
            });
            await fs.writeFile(
                path.join(dir, "posts", id, "post.md"),
                `---\ntitle: T\nslug: ${draft ? "draft" : "hello"}\nuuid: ${id}\n${draft ? "draft: true\n" : ""}---\n`,
            );
            await fs.writeFile(
                path.join(dir, "posts", id, "media", `${imageId}.avif`),
                avif,
            );
        }

        // 2. generate: manifests use the layout's names.
        await generateManifests(dir, layout);
        const slugs = JSON.parse(
            await fs.readFile(path.join(dir, "slugs.json"), "utf-8"),
        );
        expect(slugs).toEqual({ hello: uuid });
        const manifest = JSON.parse(
            await fs.readFile(path.join(dir, "posts.json"), "utf-8"),
        );
        expect(manifest).toHaveLength(1);
        await fs.access(path.join(dir, "posts", uuid, "info.json"));

        // 3. worker: serves the published post under `/posts/`, hides the
        //    draft. ASSETS is the content checkout.
        const app = createContentApp({ layout });
        const ASSETS = {
            async fetch(req: Request) {
                const file = path.join(dir, new URL(req.url).pathname);
                return fs.readFile(file).then(
                    (bytes) => new Response(bytes),
                    () => new Response(null, { status: 404 }),
                );
            },
        };
        const cdn = "https://cdn.example";
        const get = (url: string) => app.request(url, {}, { ASSETS });
        expect((await get(`${cdn}/posts/${draftUuid}/post.md`)).status).toBe(
            404,
        );

        // 4. client: getByUuid reads `/posts/<uuid>/post.md` via the worker.
        const client = createHagakiClient({
            github: { owner: "o", repo: "r", auth: "t" },
            content: { cdnBaseUrl: cdn },
            layout,
            fetch: async (input) => get(String(input)),
        });
        const post = await client.posts.getByUuid(uuid);
        expect(post).toMatchObject({ uuid, slug: "hello" });
        expect(post?.created).toBeNull();
        expect(await client.posts.getBySlug("hello")).toMatchObject({ uuid });
        expect(client.posts.imagePaths(uuid)).toEqual({
            urlPrefix: `/posts/${uuid}/media/`,
            repoDir: `content/posts/${uuid}/media/`,
        });

        // 5. Image: the default URL is the asset the worker serves.
        const src = defaultImageUrl({
            articleId: uuid,
            imageId,
            cdnBaseUrl: cdn,
            layout,
        });
        expect(src).toBe(`${cdn}/posts/${uuid}/media/${imageId}.avif`);
        expect((await get(src)).status).toBe(200);
    });
});
