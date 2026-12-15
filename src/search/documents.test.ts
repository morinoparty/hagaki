import { describe, expect, it } from "vite-plus/test";
import { buildSearchDocuments } from "./documents.js";

const base = {
    title: "猫の話",
    slug: "cat",
    uuid: "47f56e69-804b-4571-8731-0118afec296e",
    thumbnail: null,
    created: null,
    updated: "2026-01-01T00:00:00.000Z",
};

describe("buildSearchDocuments", () => {
    it("builds documents with plain body and unique terms", () => {
        const [doc] = buildSearchDocuments([
            { ...base, category: "pet", body: "# 猫\n猫の話" },
        ]);
        expect(doc).toEqual({
            id: base.uuid,
            slug: "cat",
            title: "猫の話",
            category: "pet",
            updated: base.updated,
            body: "猫\n猫の話",
            terms: "猫 の 話",
        });
    });

    it("skips drafts, accepts list entries and a custom tokenizer", () => {
        const docs = buildSearchDocuments(
            [
                { ...base, description: "desc" },
                { ...base, uuid: "draft", body: "x", draft: true },
            ],
            { tokenizer: (text) => text.split(/\s+/) },
        );
        expect(docs).toHaveLength(1);
        expect(docs[0]?.body).toBe("");
        expect(docs[0]?.terms).toBe("猫の話 desc");
    });
});
