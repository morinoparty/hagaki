import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { imageComponentMarkdown } from "../markdown/image-jsx.js";
import { markdownToReact } from "./markdown.js";

const html = (source: string) => renderToStaticMarkup(markdownToReact(source));

const IMAGE_ID = "0b5f3c1e-8a2d-4c6f-9e1a-2b3c4d5e6f70";

describe("markdownToReact", () => {
    it("maps <Image /> onto hagaki/react's Image", () => {
        const out = html(
            `<Image imageId="${IMAGE_ID}" width="1920" height="1080" alt="cat" />`,
        );
        expect(out).toContain(`/assets/${IMAGE_ID}.avif"`);
        expect(out).toContain('alt="cat"');
        expect(out).toContain("aspect-ratio:1920/1080");
    });

    it("renders app-defined image attributes as data attributes", () => {
        const out = html(
            `<Image imageId="${IMAGE_ID}" alt="cat" size="small" caption="a &quot;b&quot;" onLoad="x" />`,
        );
        expect(out).toContain('data-size="small"');
        expect(out).toContain('data-caption="a &quot;b&quot;"');
        // Names that are not lowercase, and known ones, are not passed on.
        expect(out).not.toMatch(/data-(onload|alt|imageid)/i);
    });

    it("keeps app-defined attributes through a parse and write", () => {
        const extra = { size: "small", caption: 'a "b" & c' };
        const markdown = imageComponentMarkdown({ id: IMAGE_ID, extra });
        expect(html(markdown)).toContain(
            'data-caption="a &quot;b&quot; &amp; c"',
        );
    });

    it("drops <Image /> with an invalid imageId", () => {
        expect(html('<Image imageId="../x" />')).not.toContain("<img");
    });

    it("renders admonitions as unstyled asides", () => {
        expect(html(":::note\nhello **world**\n:::")).toBe(
            '<aside data-admonition="note"><p>hello <strong>world</strong></p></aside>',
        );
    });

    it("uses a custom admonition component", () => {
        const out = renderToStaticMarkup(
            markdownToReact(":::tip\nx\n:::", {
                admonition: ({ kind }) => createElement("div", null, kind),
            }),
        );
        expect(out).toBe("<div>tip</div>");
    });

    it("restores unknown directives and colon text literally", () => {
        expect(html("参照:foo at 12:30")).toBe("<p>参照:foo at 12:30</p>");
        expect(html(":::foo\nbar\n:::")).toBe("<p>:::foo\nbar\n:::</p>");
    });

    it("renders custom containers with the matching component", () => {
        const out = renderToStaticMarkup(
            markdownToReact(":::right\nby **me**\n:::\n\n:::foo\nbar\n:::", {
                directives: {
                    right: ({ name, children }) =>
                        createElement("div", { className: name }, children),
                },
            }),
        );
        expect(out).toBe(
            '<div class="right"><p>by <strong>me</strong></p></div>\n<p>:::foo\nbar\n:::</p>',
        );
    });

    it("does not treat Object.prototype names as custom containers", () => {
        const out = renderToStaticMarkup(
            markdownToReact(":::constructor\nx\n:::", { directives: {} }),
        );
        expect(out).toBe("<p>:::constructor\nx\n:::</p>");
    });

    it("restores unknown JSX literally", () => {
        expect(html("a <Foo bar /> b")).toBe("<p>a &lt;Foo bar /&gt; b</p>");
    });

    it("falls back to plain markdown when MDX fails to parse", () => {
        expect(html("a < b {")).toBe("<p>a &lt; b {</p>");
    });

    it("keeps <Image /> in the plain-markdown fallback", () => {
        const out = html(`<Image imageId="${IMAGE_ID}" />\n\nprice {50`);
        expect(out).toContain(`/assets/${IMAGE_ID}.avif"`);
        expect(out).toContain("<p>price {50</p>");
    });

    it("restores literals after a leading BOM", () => {
        expect(html("\uFEFF参照:foo")).toBe("<p>参照:foo</p>");
    });
});
