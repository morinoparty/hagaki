import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { generateManifests } from "./generate.js";

const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";

/** A content dir holding one post with the given frontmatter lines. */
async function contentDir(frontmatter: string) {
    const dir = await fs.mkdtemp(path.join(tmpdir(), "hagaki-generate-"));
    await fs.mkdir(path.join(dir, "article", uuid), { recursive: true });
    await fs.writeFile(
        path.join(dir, "article", uuid, "index.mdx"),
        `---\ntitle: T\nslug: t\nuuid: ${uuid}\n${frontmatter}---\n`,
    );
    return dir;
}

const exists = (p: string) =>
    fs.access(p).then(
        () => true,
        () => false,
    );

describe("generateManifests", () => {
    it("builds blog-shaped content without empty fields", async () => {
        const dir = await contentDir("");
        await generateManifests(dir);
        const info = JSON.parse(
            await fs.readFile(
                path.join(dir, "article", uuid, "info.json"),
                "utf-8",
            ),
        );
        expect(info).not.toHaveProperty("category");
        expect(info).not.toHaveProperty("description");
        expect(await exists(path.join(dir, "categories"))).toBe(false);
        expect(await exists(path.join(dir, "categories.json"))).toBe(false);
    });

    it("keeps category, description and categories.json when present", async () => {
        const dir = await contentDir("category: general\ndescription: ''\n");
        await fs.mkdir(path.join(dir, "categories"));
        await fs.writeFile(
            path.join(dir, "categories", "general.json"),
            '{"title":"General","slug":"general","body":""}',
        );
        await generateManifests(dir);
        const [summary] = JSON.parse(
            await fs.readFile(path.join(dir, "article.json"), "utf-8"),
        );
        expect(summary).toMatchObject({ category: "general", description: "" });
        const categories = await fs.readFile(
            path.join(dir, "categories.json"),
            "utf-8",
        );
        expect(JSON.parse(categories)).toHaveLength(1);

        // Removing the last category drops the stale manifest.
        await fs.rm(path.join(dir, "categories", "general.json"));
        await generateManifests(dir);
        expect(await exists(path.join(dir, "categories.json"))).toBe(false);
    });
});
