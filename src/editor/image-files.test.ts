import { describe, expect, it } from "vite-plus/test";
import { pickImageFiles } from "./image-files.js";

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
