import { describe, expect, it } from "vite-plus/test";
import { listDrafts } from "./drafts.js";
import type { WikiPostDetail } from "./types.js";

function post(uuid: string, title: string, draft?: boolean): WikiPostDetail {
    return {
        title,
        slug: uuid,
        uuid,
        description: "",
        category: "",
        thumbnail: null,
        created: null,
        updated: null,
        body: "",
        draft,
    };
}

/** Fake repository that records reads and the peak number in flight. */
function repo(posts: WikiPostDetail[]) {
    const reads: string[] = [];
    let inFlight = 0;
    let peak = 0;
    return {
        reads,
        peak: () => peak,
        deps: {
            listUuids: async () => posts.map((p) => p.uuid),
            getPost: async (uuid: string) => {
                reads.push(uuid);
                peak = Math.max(peak, ++inFlight);
                await new Promise((r) => setTimeout(r, 1));
                inFlight--;
                return posts.find((p) => p.uuid === uuid) ?? null;
            },
        },
    };
}

describe("listDrafts", () => {
    it("skips published posts and keeps drafts sorted by title, slug", async () => {
        const r = repo([
            post("c", "B", true),
            post("pub", "A", false),
            post("b", "A", true),
            post("a", "A", true),
            post("x", "Z", false),
        ]);
        const drafts = await listDrafts(r.deps, {
            publishedUuids: new Set(["pub"]),
        });
        expect(drafts.map((d) => d.uuid)).toEqual(["a", "b", "c"]);
        expect(r.reads).not.toContain("pub");
    });

    it("sorts titles that YAML parsed as numbers", async () => {
        const r = repo([
            post("a", 2025 as unknown as string, true),
            post("b", 2024 as unknown as string, true),
            post("c", "Foo", true),
        ]);
        const drafts = await listDrafts(r.deps, { cdnLoaded: true });
        expect(drafts.map((d) => d.uuid)).toEqual(["b", "a", "c"]);
    });

    it("caps reads at limit when the CDN did not load", async () => {
        const r = repo(
            Array.from({ length: 10 }, (_, i) => post(`u${i}`, "T", true)),
        );
        const drafts = await listDrafts(r.deps, { limit: 3 });
        expect(r.reads).toHaveLength(3);
        expect(drafts).toHaveLength(3);
    });

    it("bounds concurrent reads", async () => {
        const r = repo(
            Array.from({ length: 10 }, (_, i) => post(`u${i}`, "T", true)),
        );
        await listDrafts(r.deps, { cdnLoaded: true, concurrency: 2 });
        expect(r.reads).toHaveLength(10);
        expect(r.peak()).toBe(2);
    });
});
