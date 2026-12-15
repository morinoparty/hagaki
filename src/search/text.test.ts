import { describe, expect, it } from "vite-plus/test";
import { extractPlainText } from "./text.js";

describe("extractPlainText", () => {
    it("drops markup, JSX and directives but keeps their text", () => {
        const body = [
            "# 見出し",
            "本文は **太字** と [リンク](https://example.com) です。",
            "",
            '<Image imageId="47f56e69-804b-4571-8731-0118afec296e" alt="猫" />',
            "",
            ":::note",
            "注意書き",
            ":::",
            "",
            '::img{src="a.avif"}',
            "",
            '参照:foo と :abbr[HTML]{title="x"}',
            "",
            "<Callout>中の文章</Callout>",
            "",
            "```ts",
            "const a = 1;",
            "```",
        ].join("\n");
        expect(extractPlainText(body)).toBe(
            [
                "見出し",
                "本文は 太字 と リンク です。",
                "注意書き",
                "参照:foo と HTML",
                "中の文章",
                "const a = 1;",
            ].join("\n"),
        );
    });

    it("falls back to plain markdown when the body isn't valid MDX", () => {
        expect(extractPlainText("a < b {oops")).toBe("a < b {oops");
    });
});
