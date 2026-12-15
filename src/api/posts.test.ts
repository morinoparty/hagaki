import { describe, expect, it } from "vite-plus/test";
import { decodeImages, type SavePostOptions, savePost } from "./posts.js";
import { SaveConflictError } from "./tree-commit.js";
import type { PostDetail } from "./types.js";

const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";
const imageId = "6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const assets = `content/article/${uuid}/assets/`;

/** Smallest byte string `isAvif` accepts: a 16-byte `ftyp avif` box. */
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

const post: PostDetail = {
    title: "T",
    slug: "Hello World",
    uuid,
    description: "",
    category: "Some Category",
    thumbnail: null,
    created: null,
    updated: null,
    body: "",
};

/** GitHub requests made by the last {@link save}. */
let calls: string[] = [];

/** Blob sha the fake repository holds for `index.mdx` at the head. */
let headSha: string | null = "head";
/** When set, `updateRef` moves the head blob to this sha and fails. */
let raceSha: string | undefined;

/** Run `savePost` against a fake octokit that records the tree commit. */
async function save(
    options?: SavePostOptions,
    form: PostDetail = post,
    findSlugOwner?: (slug: string) => Promise<string | null>,
) {
    calls = [];
    let tree: { path: string; sha: string | null }[] = [];
    let message = "";
    const octokit = {
        rest: {
            repos: {
                getContent: async (p: { ref: string }) => {
                    calls.push(`getContent@${p.ref}`);
                    if (headSha === null) throw { status: 404 };
                    return { data: { sha: headSha } };
                },
            },
            git: {
                getRef: async () => {
                    calls.push("getRef");
                    return { data: { object: { sha: "base" } } };
                },
                getCommit: async () => ({ data: { tree: { sha: "t" } } }),
                createBlob: async () => ({ data: { sha: "blob" } }),
                createTree: async (p: { tree: typeof tree }) => {
                    calls.push("createTree");
                    tree = p.tree;
                    return { data: { sha: "tree" } };
                },
                createCommit: async (p: { message: string }) => {
                    message = p.message;
                    return { data: { sha: "c", html_url: "u" } };
                },
                updateRef: async () => {
                    calls.push("updateRef");
                    if (raceSha !== undefined) {
                        // Someone else committed after the expected-sha check.
                        headSha = raceSha;
                        throw { status: 422 };
                    }
                    return {};
                },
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
                contentPath: "content/article/",
            },
            findSlugOwner,
        },
        form,
        options,
    );
    return { tree, message, result };
}

describe("savePost save boundary", () => {
    it("commits images and removals under the post's assets", async () => {
        const { tree, message } = await save({
            images: [{ imageId, content: new Blob([avif]) }],
            removeImageIds: [uuid],
        });
        expect(tree.map((e) => [e.path, e.sha])).toEqual([
            [`${assets}${imageId}.avif`, "blob"],
            [`content/article/${uuid}/index.mdx`, "blob"],
            [`${assets}${uuid}.avif`, null],
        ]);
        expect(message).toBe(
            "📝 Update post: hello-world (+1 image, -1 image)",
        );
    });

    it("rejects non-uuid post and image ids before any request", async () => {
        await expect(save({}, { ...post, uuid: "../x" })).rejects.toThrow(
            /invalid post uuid/,
        );
        await expect(
            save({ images: [{ imageId: "../../x", content: avif }] }),
        ).rejects.toThrow(/invalid image id/);
        await expect(save({ removeImageIds: ["a/b"] })).rejects.toThrow(
            /invalid image id/,
        );
        expect(calls).toEqual([]);
    });

    it("rejects an image id that is both added and removed", async () => {
        await expect(
            save({
                images: [{ imageId, content: avif }],
                removeImageIds: [imageId],
            }),
        ).rejects.toThrow(/both added and removed/);
        expect(calls).toEqual([]);
    });

    it("rejects non-AVIF bytes", async () => {
        await expect(
            save({ images: [{ imageId, content: new Uint8Array(32) }] }),
        ).rejects.toThrow(/AVIF/);
        expect(calls).toEqual([]);
    });

    it("keeps raw paths inside the post's assets", async () => {
        for (const path of [
            `${assets}../index.mdx`,
            `${assets}./x.avif`,
            `${assets}dir/`,
            `${assets}`,
            ".github/workflows/x.yml",
            `content/article/${imageId}/assets/x.avif`,
        ]) {
            await expect(save({ deletePaths: [path] })).rejects.toThrow(
                /refusing to delete/,
            );
            await expect(
                save({ files: [{ path, content: "x" }] }),
            ).rejects.toThrow(/refusing to write/);
        }
        const { tree } = await save({
            deletePaths: [`${assets}legacy.png`, "content/img/x.png"],
            allowPathsOutsidePost: true,
        });
        expect(tree.map((e) => e.path)).toContain("content/img/x.png");
    });

    it("normalizes the slug but writes the category verbatim", async () => {
        let markdown = "";
        const octokit = {
            rest: {
                repos: {
                    getContent: async () => {
                        throw { status: 404 };
                    },
                    createOrUpdateFileContents: async (p: {
                        content: string;
                        message: string;
                    }) => {
                        markdown = new TextDecoder().decode(
                            decodeImages([{ imageId, base64: p.content }])[0]
                                ?.content,
                        );
                        // The commit message shows the readable slug.
                        expect(p.message).toBe("📝 Update post: あ-b");
                        return { data: { commit: { sha: "x" } } };
                    },
                },
            },
        };
        const deps = {
            octokit: octokit as never,
            repo: { owner: "o", repo: "r", branch: "b", contentPath: "c" },
        };
        await savePost(deps, { ...post, slug: " あ  B " });
        expect(markdown).toContain("slug: '%E3%81%82-b'");
        expect(markdown).toContain("category: Some Category");
        // An empty description is omitted, not written as `''`.
        expect(markdown).not.toContain("description");

        // A post without a category (e.g. a blog) writes no `category` key.
        await savePost(deps, { ...post, slug: "あ b", category: "" });
        expect(markdown).not.toContain("category");
    });

    it("refuses a slug another published post owns", async () => {
        const owner = async () => imageId;
        // `removeImageIds` routes the save through the fake tree commit.
        const options = { checkSlug: true, removeImageIds: [imageId] };
        await expect(save(options, post, owner)).rejects.toThrow(
            /already used/,
        );
        // Drafts have no slug-index entry, and the post may own its slug.
        await save(options, { ...post, draft: true }, owner);
        await save(options, post, async () => uuid);
    });
});

describe("savePost expectedSha", () => {
    const removeImageIds = [imageId];

    it("tree path: commits when the head blob matches", async () => {
        headSha = "head";
        const { result } = await save({ removeImageIds, expectedSha: "head" });
        // The check reads the commit the new one builds on.
        expect(calls).toContain("getContent@base");
        expect(calls).toContain("updateRef");
        expect(result.sha).toBe("blob");
    });

    it("tree path: refuses a changed or deleted post", async () => {
        for (const sha of ["other", null]) {
            headSha = sha;
            await expect(
                save({ removeImageIds, expectedSha: "head" }),
            ).rejects.toThrow(SaveConflictError);
            expect(calls).not.toContain("createTree");
        }
        headSha = "head";
    });

    it("tree path: a head that moves before updateRef", async () => {
        const run = (race: string) => {
            headSha = "head";
            raceSha = race;
            return save({ removeImageIds, expectedSha: "head" });
        };
        // The post changed: conflict. Another file changed: original error.
        await expect(run("other")).rejects.toThrow(SaveConflictError);
        await expect(run("head")).rejects.toEqual({ status: 422 });
        raceSha = undefined;
    });

    /** `savePost` on the contents API path; `status` fails the write. */
    async function saveContents(expectedSha?: string, status?: number) {
        const reads: string[] = [];
        let sentSha: string | undefined;
        let retries: number | undefined;
        const octokit = {
            rest: {
                repos: {
                    getContent: async () => {
                        reads.push("getContent");
                        throw { status: 404 };
                    },
                    createOrUpdateFileContents: async (p: {
                        sha?: string;
                        request?: { retries?: number };
                    }) => {
                        sentSha = p.sha;
                        retries = p.request?.retries;
                        if (status) throw { status };
                        return {
                            data: {
                                commit: { sha: "c" },
                                content: { sha: "n" },
                            },
                        };
                    },
                },
            },
        };
        const result = await savePost(
            {
                octokit: octokit as never,
                repo: { owner: "o", repo: "r", branch: "b", contentPath: "c" },
            },
            post,
            { expectedSha },
        );
        return { reads, sentSha, retries, result };
    }

    it("contents path: sends the expected sha without re-reading", async () => {
        const { reads, sentSha, retries, result } =
            await saveContents("loaded");
        expect(reads).toEqual([]);
        expect(sentSha).toBe("loaded");
        // Octokit's retry plugin would otherwise retry the 409 for ~14 s.
        expect(retries).toBe(0);
        expect(result.sha).toBe("n");
    });

    it("contents path: turns GitHub's 409 into a conflict", async () => {
        await expect(saveContents("loaded", 409)).rejects.toThrow(
            SaveConflictError,
        );
        await expect(saveContents("loaded", 500)).rejects.toEqual({
            status: 500,
        });
    });

    it("new post: no expected sha keeps the old flow", async () => {
        const { reads, sentSha } = await saveContents();
        expect(reads).toEqual(["getContent"]);
        expect(sentSha).toBeUndefined();
    });
});
