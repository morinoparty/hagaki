import { describe, expect, it } from "vite-plus/test";
import { toUrlSlug } from "./slug.js";

describe("toUrlSlug", () => {
    it("normalizes width, spaces and case", () => {
        expect(toUrlSlug(" Ｈello  World ")).toBe("hello-world");
    });

    it("is idempotent on encoded input", () => {
        const once = toUrlSlug("日本 語");
        expect(toUrlSlug(once)).toBe(once);
    });
});
