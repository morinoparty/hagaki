import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { apiImageUrl, HagakiImageConfig, Image } from "./Image.js";

const articleId = "0e95538c-f931-4616-8b39-88cb608c90b4";
const imageId = "98e879e4-d625-4ca7-8e20-4df80ab0c285";

/** The `src` of the real `<img>` rendered under the given config. */
function src(config: Parameters<typeof HagakiImageConfig>[0]) {
    const html = renderToStaticMarkup(
        createElement(
            HagakiImageConfig,
            config,
            createElement(Image, { imageId }),
        ),
    );
    return html.match(/src="([^"]*)"/)?.[1];
}

describe("Image URL", () => {
    it("defaults to the committed asset on the CDN", () => {
        expect(src({ articleId, cdnBaseUrl: "https://cdn.example/" })).toBe(
            `https://cdn.example/article/${articleId}/assets/${imageId}.avif`,
        );
        // Same-origin content when no CDN base is configured.
        expect(src({ articleId })).toBe(
            `/article/${articleId}/assets/${imageId}.avif`,
        );
    });

    it("keeps the /api/images route as an opt-in resolver", () => {
        expect(src({ articleId, urlFor: apiImageUrl })).toBe(
            `/api/images/${articleId}/${imageId}`,
        );
    });
});
