import { describe, expect, it } from "vite-plus/test";
import { listCategories } from "./content.js";

/** `listCategories` against a fetch that always answers `status`. */
function list(status: number, body: unknown = []) {
    return listCategories({
        config: { cdnBaseUrl: "https://cdn.example" },
        fetchImpl: async () => Response.json(body, { status }),
    });
}

describe("listCategories", () => {
    it("sorts the manifest by slug", async () => {
        const categories = await list(200, [
            { title: "B", slug: "b", body: "" },
            { title: "A", slug: "a", body: "" },
        ]);
        expect(categories.map((c) => c.slug)).toEqual(["a", "b"]);
    });

    it("treats a missing manifest as no categories", async () => {
        expect(await list(404)).toEqual([]);
    });

    it("still throws on other failures", async () => {
        await expect(list(500)).rejects.toThrow(/500/);
    });
});
