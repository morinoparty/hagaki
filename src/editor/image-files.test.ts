import { describe, expect, it } from "vite-plus/test";
import { hasImageFileItems, pickImageFiles } from "./image-files.js";

const png = new File(["a"], "a.png", { type: "image/png" });
const jpg = new File(["b"], "b.jpg", { type: "image/jpeg" });
const pdf = new File(["c"], "c.pdf", { type: "application/pdf" });

describe("pickImageFiles", () => {
    it("keeps image files in order and drops the rest", () => {
        const data = { files: [png, pdf, jpg], types: ["Files"] };
        expect(pickImageFiles(data)).toEqual([png, jpg]);
    });

    it("leaves pastes that carry plain text to the editor", () => {
        const data = { files: [png], types: ["text/plain", "Files"] };
        expect(pickImageFiles(data)).toEqual([]);
    });

    it("returns nothing without a payload", () => {
        expect(pickImageFiles(null)).toEqual([]);
    });
});

describe("hasImageFileItems", () => {
    const item = (kind: string, type: string) => ({ kind, type });

    it("detects an image file item", () => {
        const data = {
            items: [item("file", "application/pdf"), item("file", "image/png")],
            types: ["Files"],
        };
        expect(hasImageFileItems(data)).toBe(true);
    });

    it("ignores non-file items and drags that carry plain text", () => {
        expect(
            hasImageFileItems({
                items: [item("string", "image/png")],
                types: ["image/png"],
            }),
        ).toBe(false);
        expect(
            hasImageFileItems({
                items: [item("file", "image/png")],
                types: ["text/plain", "Files"],
            }),
        ).toBe(false);
    });
});
