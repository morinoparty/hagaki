import { readFileSync } from "node:fs";
import { describe, expect, it } from "vite-plus/test";
import { parseExtraFrontmatter, parsePostMarkdown } from "./content.js";
import { parseFrontmatter, stringifyFrontmatter } from "./frontmatter.js";
import { savePost } from "./posts.js";

// Expected bytes recorded from gray-matter 4.0.3 (js-yaml 3) before it was
// dropped, so a change in the YAML output shows up here as diff churn would
// in the content repository.
const golden = JSON.parse(
    readFileSync(
        new URL("./__golden__/frontmatter.json", import.meta.url),
        "utf-8",
    ),
) as {
    samples: Record<string, { roundtrip: string; savePost: string }>;
    stringify: {
        body: string;
        data: Record<string, unknown>;
        expected: string;
    }[];
    parse: { input: string; data: unknown; content: string }[];
};

function readSample(uuid: string): string {
    return readFileSync(
        new URL(`../../sample/article/${uuid}/index.mdx`, import.meta.url),
        "utf-8",
    );
}

/** Run `savePost` against a fake octokit and return the committed file. */
async function savedMarkdown(markdown: string, uuid: string): Promise<string> {
    let saved = "";
    const octokit = {
        rest: {
            repos: {
                getContent: async () => {
                    throw { status: 404 };
                },
                createOrUpdateFileContents: async (p: { content: string }) => {
                    saved = new TextDecoder().decode(
                        Uint8Array.from(atob(p.content), (c) =>
                            c.charCodeAt(0),
                        ),
                    );
                    return { data: { commit: { sha: "x" } } };
                },
            },
        },
    };
    await savePost(
        {
            octokit: octokit as never,
            repo: { owner: "o", repo: "r", branch: "b", contentPath: "c" },
        },
        parsePostMarkdown(markdown, uuid),
    );
    return saved;
}

describe("frontmatter golden", () => {
    for (const [uuid, expected] of Object.entries(golden.samples)) {
        it(`round-trips sample ${uuid}`, async () => {
            const raw = readSample(uuid);
            const { data, content } = parseFrontmatter(raw);
            expect(stringifyFrontmatter(content, data)).toBe(
                expected.roundtrip,
            );
            expect(await savedMarkdown(raw, uuid)).toBe(expected.savePost);
        });
    }

    it("stringifies edge values like gray-matter", () => {
        for (const c of golden.stringify) {
            expect(stringifyFrontmatter(c.body, c.data)).toBe(c.expected);
        }
    });

    it("parses edge inputs like gray-matter", () => {
        for (const c of golden.parse) {
            const { data, content } = parseFrontmatter(c.input);
            expect({ data, content }).toEqual({
                data: c.data,
                content: c.content,
            });
        }
    });
});

describe("parseFrontmatter", () => {
    it("rejects a language fence instead of evaluating it", () => {
        expect(() =>
            parseFrontmatter('---js\n{ title: "x" }\n---\nbody\n'),
        ).toThrow(/unsupported fence/);
        expect(() =>
            parseFrontmatter('---json\n{ "title": "x" }\n---\n'),
        ).toThrow(/unsupported fence/);
    });
});

describe("extra frontmatter keys", () => {
    const uuid = "0e95538c-f931-4616-8b39-88cb608c90b4";

    it("round-trips unknown keys in order after the known ones", async () => {
        const raw = [
            "---",
            "tags:",
            "  - a",
            "  - b",
            "title: T",
            "lang: ja",
            "slug: s",
            `uuid: ${uuid}`,
            "category: c",
            "description: ''",
            "draft: true",
            "cover:",
            "  src: x.avif",
            "publishedAt: 2024-05-01",
            "---",
            "body",
            "",
        ].join("\n");
        expect(parsePostMarkdown(raw, uuid).extra).toEqual({
            tags: ["a", "b"],
            lang: "ja",
            cover: { src: "x.avif" },
            publishedAt: new Date("2024-05-01"),
        });
        expect(await savedMarkdown(raw, uuid)).toBe(
            [
                "---",
                "title: T",
                "slug: s",
                `uuid: ${uuid}`,
                "category: c",
                // An empty description is omitted on save.
                "draft: true",
                "tags:",
                "  - a",
                "  - b",
                "lang: ja",
                "cover:",
                "  src: x.avif",
                // js-yaml loads a bare date as a Date and dumps it in full.
                "publishedAt: 2024-05-01T00:00:00.000Z",
                "---",
                "body",
                "",
            ].join("\n"),
        );
    });

    it("lets known keys win over colliding extra keys", () => {
        expect(
            parseExtraFrontmatter({ title: "x", draft: true, lang: "ja" }),
        ).toEqual({ lang: "ja" });
        expect(parseExtraFrontmatter({ title: "x" })).toBeUndefined();
        // Lets callers remove a key with `{ ...extra, key: undefined }`.
        expect(parseExtraFrontmatter({ tags: undefined })).toBeUndefined();
    });
});
