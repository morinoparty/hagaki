import type { PostDetail } from "@morinoparty/hagaki";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import type { CanEdit } from "./can-edit";

const state = vi.hoisted(() => ({
    canEdit: (() => true) as CanEdit,
    calls: [] as string[],
    committed: null as PostDetail | null,
}));

// Run the real handlers and auth-server.ts; stub the framework, the
// provider and the repository.
vi.mock("@tanstack/react-start", () => {
    const builder = {
        validator: () => builder,
        handler: (fn: unknown) => fn,
    };
    return { createServerFn: () => builder };
});
vi.mock("@tanstack/react-start/server", () => ({
    getRequest: () => new Request("https://example.test"),
}));
vi.mock("cloudflare:workers", () => ({ env: {} }));
vi.mock("./server-env", () => ({ getStringEnv: () => "" }));
vi.mock("./auth", () => ({
    getAuth: async () => ({ api: { getSession: async () => ({}) } }),
    canEdit: (input: Parameters<CanEdit>[0]) => state.canEdit(input),
}));
vi.mock("./committer", () => ({
    resolveGitHubUser: async () => ({ id: "999", name: "mallory" }),
    resolveCommitter: () => ({ name: "mallory", email: "m@example.test" }),
}));
vi.mock("./hagaki", () => ({
    getHagakiClient: async () => ({
        posts: {
            getForEdit: async () => {
                state.calls.push("getForEdit");
                return { post: state.committed, isNew: false, sha: "s" };
            },
            getFromRepo: async () => {
                state.calls.push("getFromRepo");
                return state.committed;
            },
            save: async () => {
                state.calls.push("save");
                return { sha: "new" };
            },
            imagePaths: () => ({ urlPrefix: "" }),
        },
        categories: { list: async () => [] },
    }),
}));

const { commitPostFn, getEditorPostFn } = (await import(
    "./post-editor-server"
)) as unknown as {
    getEditorPostFn: (a: { data: unknown }) => Promise<unknown>;
    commitPostFn: (a: { data: unknown }) => Promise<unknown>;
};

const committed = {
    uuid: "11111111-1111-4111-8111-111111111111",
    slug: "secret",
    title: "Secret",
    body: "",
    editor: ["1"],
} as unknown as PostDetail;

async function status(promise: Promise<unknown>) {
    try {
        await promise;
        return 200;
    } catch (e) {
        if (e instanceof Response) return e.status;
        throw e;
    }
}

describe("editor server functions", () => {
    beforeEach(() => {
        state.calls = [];
        state.committed = committed;
    });

    it("refuses a denied user before reading the repository", async () => {
        state.canEdit = () => false;
        const open = getEditorPostFn({ data: { slug: "secret" } });
        const save = commitPostFn({ data: { post: committed, images: [] } });
        expect(await status(open)).toBe(403);
        expect(await status(save)).toBe(403);
        expect(state.calls).toEqual([]);
    });

    it("judges a save by the committed post, not the client's", async () => {
        // Per-post policy: anyone may try, only listed editors edit.
        state.canEdit = ({ post, user }) =>
            !post || (post.editor ?? []).includes(user.id);
        const forged = { ...committed, body: "defaced", editor: ["999"] };
        const save = commitPostFn({ data: { post: forged, images: [] } });
        expect(await status(save)).toBe(403);
        expect(state.calls).toEqual(["getFromRepo"]);
    });

    it("saves a new post for an allowed user", async () => {
        state.canEdit = () => true;
        state.committed = null;
        const save = commitPostFn({ data: { post: committed, images: [] } });
        expect(await status(save)).toBe(200);
        expect(state.calls).toEqual(["getFromRepo", "save"]);
    });
});
