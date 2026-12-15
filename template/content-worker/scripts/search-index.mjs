// Writes content/search-index.json after `hagaki generate`, so the CDN
// serves a ready-made search index next to article.json.
//
// Posts are read through the real client (`posts.list()` / `getByUuid()`)
// with a fetch that serves ./content from disk, so the documents match what
// a frontend would get from the CDN. article.json already excludes drafts.
import { readFile, writeFile } from "node:fs/promises";
import { createHagakiClient } from "@morinoparty/hagaki";
import { buildSearchDocuments } from "@morinoparty/hagaki/search";

const contentDir = new URL("../content/", import.meta.url);

/** @type {typeof fetch} */
async function fetchFromDisk(input) {
    const { pathname } = new URL(String(input));
    try {
        return new Response(
            await readFile(new URL(`.${pathname}`, contentDir)),
        );
    } catch {
        return new Response(null, { status: 404 });
    }
}

const hagaki = createHagakiClient({
    // Only the content (CDN) reads are used; GitHub is never contacted.
    github: { owner: "-", repo: "-", auth: "" },
    content: { cdnBaseUrl: "http://content.local" },
    fetch: fetchFromDisk,
});

const posts = await Promise.all(
    (await hagaki.posts.list()).map(
        async (post) => (await hagaki.posts.getByUuid(post.uuid)) ?? post,
    ),
);
await writeFile(
    new URL("search-index.json", contentDir),
    JSON.stringify(buildSearchDocuments(posts)),
);
