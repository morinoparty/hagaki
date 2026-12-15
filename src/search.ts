/**
 * `hagaki/search` — build search index documents from posts.
 *
 *   - `buildSearchDocuments`: `posts.list()` / `posts.getByUuid()` output →
 *     a JSON-ready document array for FlexSearch / MiniSearch (drafts
 *     skipped).
 *   - `extractPlainText`: MDX body → plain text (markup, JSX, directives
 *     dropped).
 *   - `tokenize`: the built-in dictionary-free tokenizer (character-class
 *     runs, Japanese bigrams). Use it (or the `Tokenizer` you injected) for
 *     queries too.
 *
 * Pure JS — runs in a build script, a Worker, or the browser.
 */
export type {
    BuildSearchDocumentsOptions,
    SearchablePost,
    SearchDocument,
} from "./search/documents.js";
export { buildSearchDocuments } from "./search/documents.js";
export { extractPlainText } from "./search/text.js";
export type { Tokenizer } from "./search/tokenize.js";
export { tokenize } from "./search/tokenize.js";
