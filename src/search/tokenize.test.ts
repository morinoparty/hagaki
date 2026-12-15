import { describe, expect, it } from "vite-plus/test";
import { tokenize } from "./tokenize.js";

describe("tokenize", () => {
    it("keeps latin words and bigrams Japanese runs per script", () => {
        expect(tokenize("Hagaki で東京タワーへ")).toEqual([
            "hagaki",
            "で",
            "東京",
            "タワ",
            "ワー",
            "へ",
        ]);
    });

    it("splits latin and digits from adjacent Japanese", () => {
        expect(tokenize("GitHubのリポジトリ")).toEqual([
            "github",
            "の",
            "リポ",
            "ポジ",
            "ジト",
            "トリ",
        ]);
        expect(tokenize("2024年")).toEqual(["2024", "年"]);
    });

    it("normalizes width and case", () => {
        expect(tokenize("ＨＡＧＡＫＩ１２３、ｶﾀ")).toEqual([
            "hagaki123",
            "カタ",
        ]);
    });
});
