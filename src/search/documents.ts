import type { Post } from "../api/types.js";
import { extractPlainText } from "./text.js";
import { type Tokenizer, tokenize } from "./tokenize.js";

/**
 * A post as `buildSearchDocuments` reads it: a `posts.list()` entry (no
 * body) or a `posts.getByUuid()` result (with `body`, maybe `draft`).
 */
export type SearchablePost = Post & { body?: string; draft?: boolean };

/**
 * One search document. Plain JSON, so it can be written to a file at build
 * time and fed as-is to FlexSearch (`Document`, `id: "id"`) or MiniSearch
 * (`idField: "id"`).
 */
export interface SearchDocument {
    /** The post uuid — stable across slug changes. */
    id: string;
    slug: string;
    title: string;
    description?: string;
    category?: string;
    updated: string | null;
    /** Plain text of the body ({@link extractPlainText}); `""` without one. */
    body: string;
    /**
     * Unique terms of title, description and body, space-separated. Index
     * this field with a whitespace split, and tokenize queries with the
     * same {@link Tokenizer} that built it.
     */
    terms: string;
}

export interface BuildSearchDocumentsOptions {
    /** Defaults to the built-in {@link tokenize}. */
    tokenizer?: Tokenizer;
}

/**
 * Build search documents from `posts.list()` / `posts.getByUuid()` output.
 * Draft posts (`draft: true`) are skipped, so a repository read can't leak
 * a draft into a public index.
 */
export function buildSearchDocuments(
    posts: readonly SearchablePost[],
    options: BuildSearchDocumentsOptions = {},
): SearchDocument[] {
    const tokenizer = options.tokenizer ?? tokenize;
    return posts
        .filter((post) => post.draft !== true)
        .map((post) => {
            const body = post.body ? extractPlainText(post.body) : "";
            const terms = new Set(
                tokenizer(
                    [post.title, post.description ?? "", body].join("\n"),
                ).filter(Boolean),
            );
            return {
                id: post.uuid,
                slug: post.slug,
                title: post.title,
                ...(post.description ? { description: post.description } : {}),
                ...(post.category ? { category: post.category } : {}),
                updated: post.updated,
                body,
                terms: [...terms].join(" "),
            };
        });
}
