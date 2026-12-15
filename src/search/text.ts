import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import { unified } from "unified";

/** Minimal mdast shape the walk below reads. */
interface MdNode {
    type: string;
    value?: string;
    children?: MdNode[];
}

// Built per call, not at module level: a top-level `unified().use()` is a
// side effect bundlers keep, which would drag the MDX parser into browser
// bundles that only import `tokenize`.
const parseMdx = (body: string) =>
    unified().use(remarkParse).use(remarkMdx).parse(body) as MdNode;
const parseMd = (body: string) =>
    unified().use(remarkParse).parse(body) as MdNode;

// Nodes whose content is never prose: JSX attributes / expressions / ESM
// (never evaluated), raw HTML, images, link definitions.
const DROPPED_TYPES = new Set([
    "mdxFlowExpression",
    "mdxTextExpression",
    "mdxjsEsm",
    "html",
    "image",
    "imageReference",
    "definition",
    "footnoteDefinition",
]);

// Containers whose children run together on one line; everything else is a
// block and gets a line break, so a heading and the next paragraph don't
// fuse into one word (and one bogus bigram).
const PHRASING_TYPES = new Set([
    "paragraph",
    "heading",
    "emphasis",
    "strong",
    "delete",
    "link",
    "linkReference",
    "tableCell",
    "mdxJsxTextElement",
]);

// shortcut: directives are matched as text (remark-directive is an optional
// peer, so this "anywhere" entry can't parse them); a line that is only
// `::name[label]{…}` / `:::name` fence keeps only the label and
// `:name[label]` becomes its label. A line with trailing prose (`::before は`)
// is not a directive and is kept. Upgrade to a real parse if directives grow
// beyond these forms.
const DIRECTIVE_LINE =
    /^[ \t]*:{2,}(?:[A-Za-z][\w-]*)?(?:\[([^\]\n]*)\]?)?(?:\{[^}\n]*\})?[ \t]*$/gm;
const TEXT_DIRECTIVE = /(^|[^\w:]):[A-Za-z][\w-]*\[([^\]\n]*)\]/g;

function stripDirectives(text: string): string {
    return text
        .replace(DIRECTIVE_LINE, (_, label?: string) => label ?? "")
        .replace(TEXT_DIRECTIVE, "$1$2");
}

function toText(node: MdNode): string {
    if (DROPPED_TYPES.has(node.type)) return "";
    if (node.type === "text") return stripDirectives(node.value ?? "");
    if (node.type === "break") return "\n";
    // An empty inline element (`<br />`) still separates the words around it.
    if (node.type === "mdxJsxTextElement" && !node.children?.length) return " ";
    // `code` / `inlineCode` keep their content: identifiers are searchable.
    if (node.value != null) return node.value;
    const sep = PHRASING_TYPES.has(node.type) ? "" : "\n";
    // `<Image />` and other JSX elements carry no text of their own; any
    // children (`<Callout>text</Callout>`) are still prose.
    return (node.children ?? []).map(toText).join(sep);
}

/**
 * Extract the searchable plain text of an article body (MDX).
 *
 * Markdown syntax, `<Image />` and other JSX tags, `{expressions}`, imports,
 * raw HTML and directive markup (`:::note`, `::img{…}`) are dropped; the
 * text inside them is kept. Blocks are separated by `\n` and runs of
 * whitespace are collapsed. A body that fails to parse as MDX (a stray `<`
 * or `{`) falls back to plain markdown instead of throwing, so one bad
 * article can't abort an index build.
 */
export function extractPlainText(body: string): string {
    const src = body.replace(/\r\n?/g, "\n");
    let tree: MdNode;
    try {
        tree = parseMdx(src);
    } catch {
        tree = parseMd(src);
    }
    return toText(tree)
        .replace(/[ \t　]+/g, " ")
        .replace(/ ?\n[\s]*/g, "\n")
        .trim();
}
