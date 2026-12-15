import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { parsePostMarkdown } from "../api/content.js";
import { parseFrontmatter } from "../api/frontmatter.js";
import { extractImageComponentIds } from "../markdown/image-jsx.js";
import { type ConvertImage, migrateContent, migratePost } from "./migrate.js";

const imagesDir = path.resolve("/content/img");

/** Stub conversion: records the files it was asked for. */
function stubConvert(seen: string[] = []): ConvertImage {
    return async (file) => {
        seen.push(path.basename(file));
        return {
            avif: new Uint8Array([1, 2, 3]),
            blurhash: "LEHV6nWB2yk8pyo0adR*.7kCMdnj",
            width: 640,
            height: 480,
        };
    };
}

const options = (convert = stubConvert()) => ({
    imagePrefixes: ["/img/", "../img/"],
    imagesDir,
    convert,
});

const source = `---
title: Hello
slug: hello
date: '2020-05-20T08:24:18.520Z'
image: ../img/cover.png
version: 3
---
Intro <https://example.com> and (>_<)<br>

![](/img/a.png "Caption")
![x](/img/a.png)
![](https://cdn.example.com/b.png)
![]()
<!-- note -->

\`\`\`
![](/img/in-code.png) <raw>
\`\`\`
`;

describe("migratePost", () => {
    it("rewrites frontmatter, images and MDX-hostile markdown", async () => {
        const seen: string[] = [];
        const post = await migratePost(
            "hello.md",
            source,
            options(stubConvert(seen)),
        );
        // One conversion per file; code blocks are not touched.
        expect(seen.sort()).toEqual(["a.png", "cover.png"]);
        expect(post.images).toHaveLength(2);

        const { data, content } = parseFrontmatter(post.markdown);
        expect(data).toMatchObject({
            title: "Hello",
            slug: "hello",
            uuid: post.uuid,
            version: 3,
            modified: [{ date: "2020-05-20T08:24:18.520Z" }],
            thumbnail: { imageId: expect.any(String) },
        });
        expect(data).not.toHaveProperty("image");
        expect(data).not.toHaveProperty("date");

        // The same file gets the same id in body and thumbnail.
        const ids = extractImageComponentIds(content);
        expect(ids).toHaveLength(1);
        expect(post.images.map((i) => i.id)).toContain(ids[0]);
        expect(content).toContain('alt="Caption"');
        expect(content).toContain('alt="x"');
        expect(content).toContain("![](https://cdn.example.com/b.png)");
        expect(content).not.toContain("![]()");
        expect(content).toContain(
            "[https://example.com](https://example.com) and (>_\\<)\n",
        );
        expect(content).not.toContain("note");
        expect(content).toContain("![](/img/in-code.png) <raw>");
    });

    it("is deterministic and keeps a valid frontmatter uuid", async () => {
        const a = await migratePost("hello.md", source, options());
        const b = await migratePost("hello.md", source, options());
        expect(a.uuid).toBe(b.uuid);
        const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";
        const kept = await migratePost(
            "x.md",
            `---\nuuid: ${uuid}\nimage: https://x.test/a.png\n---\n{p}\n`,
            options(),
        );
        expect(kept).toMatchObject({ uuid, slug: "x" });
        expect(kept.markdown).toContain("image: 'https://x.test/a.png'");
        expect(kept.markdown).toContain("\\{p\\}");
    });

    it("rejects images outside the images dir and invalid MDX", async () => {
        await expect(
            migratePost("a.md", "![](/img/../secret.png)\n", options()),
        ).rejects.toThrow("outside the images directory");
        await expect(
            migratePost("a.md", "text <player> more\n", options()),
        ).rejects.toThrow("a.md:1: not valid MDX");
        // Lines count from the top of the source file.
        await expect(
            migratePost(
                "a.md",
                "---\ntitle: x\n---\nok\n\na <b> c\n",
                options(),
            ),
        ).rejects.toThrow("a.md:6: not valid MDX");
    });

    it("converts every local image form or fails loudly", async () => {
        const seen: string[] = [];
        const post = await migratePost(
            "a.md",
            "![a{b}](/img/x　y.png 'T')\n![](/img/a(1).png)\n![fig [1]](</img/c d.png>)\n",
            options(stubConvert(seen)),
        );
        expect(seen.sort()).toEqual(["a(1).png", "c d.png", "x　y.png"]);
        expect(post.markdown).toContain('alt="a{b}"');
        expect(post.markdown).toContain('alt="fig [1]"');
        expect(post.markdown).not.toContain("/img/");
        await expect(
            migratePost("a.md", "![x][r]\n\n[r]: /img/a.png\n", options()),
        ).rejects.toThrow(
            "images not converted, rewrite them as ![alt](url): line 1: /img/a.png",
        );
    });

    it("keeps the imported date through the post reader", async () => {
        const post = await migratePost(
            "a.md",
            "---\ndate: '2020-05-20'\n---\nhi\n",
            options(),
        );
        expect(parsePostMarkdown(post.markdown, post.uuid).modified).toEqual([
            { date: "2020-05-20T00:00:00.000Z" },
        ]);
    });
});

describe("migrateContent", () => {
    it("writes nothing when one post fails, then skips done posts", async () => {
        const root = await fs.mkdtemp(path.join(tmpdir(), "hagaki-migrate-"));
        const sourceDir = path.join(root, "wiki");
        const contentDir = path.join(root, "content");
        await fs.mkdir(sourceDir);
        await fs.writeFile(path.join(sourceDir, "ok.md"), "# ok\n");
        await fs.writeFile(path.join(sourceDir, "bad.md"), "a <b> c\n");
        await fs.writeFile(
            path.join(sourceDir, "p.md"),
            "---\nslug: ok\n---\n",
        );
        const run = () =>
            migrateContent({ ...options(), sourceDir, contentDir });

        await expect(run()).rejects.toThrow(
            /bad.md:1[\s\S]*same slug ok as ok.md/,
        );
        await expect(fs.access(contentDir)).rejects.toThrow();

        await fs.rm(path.join(sourceDir, "bad.md"));
        await fs.rm(path.join(sourceDir, "p.md"));
        const [post] = await run();
        const written = path.join(contentDir, "article", post?.uuid ?? "");
        expect(
            await fs.readFile(path.join(written, "index.mdx"), "utf-8"),
        ).toBe(`---
slug: ok
uuid: ${post?.uuid}
---
# ok
`);
        expect(await run()).toEqual([]);

        // A new file may not take a slug a post in the content dir has.
        await fs.writeFile(
            path.join(sourceDir, "other.md"),
            "---\nslug: ok\n---\n",
        );
        await expect(run()).rejects.toThrow(
            `other.md: same slug ok as article/${post?.uuid}`,
        );
    });
});
