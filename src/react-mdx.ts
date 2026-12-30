/**
 * `hagaki/react/mdx` — renders a hagaki article body (MDX: markdown +
 * `<Image />` + `:::note` admonitions) to React.
 *
 * No `eval`: the body is turned into React through an allow-list AST
 * transform (unified + remark + rehype-react), so it runs in Workers SSR.
 * Custom `:::name` containers render through the `directives` option;
 * unknown directives and JSX/expression nodes are restored as literal text.
 * Output is unstyled (`<aside data-admonition="note">`).
 *
 * Needs the optional peers `rehype-react`, `remark-directive`, `remark-gfm`
 * and `remark-rehype`; `hagaki` and `hagaki/react` never import them.
 */
export type {
    AdmonitionKind,
    HagakiAdmonitionProps,
    HagakiDirectiveProps,
    HagakiMarkdownProps,
    MarkdownToReactOptions,
} from "./render/markdown.js";
export {
    ADMONITION_KINDS,
    HagakiMarkdown,
    markdownToReact,
} from "./render/markdown.js";
