import type { ComponentType, ReactNode } from "react";
import { useMemo } from "react";
import { Fragment, jsx, jsxs } from "react/jsx-runtime";
import type { Components } from "rehype-react";
import rehypeReact from "rehype-react";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMdx from "remark-mdx";
import remarkParse from "remark-parse";
import remarkRehype from "remark-rehype";
import { unified } from "unified";
import { blurhashToBase64 } from "../markdown/blurhash64.js";
import {
    IMAGE_COMPONENT_NAME,
    isImageComponentNode,
    type MdxJsxAttributeLike,
    parseImageComponentAttributes,
} from "../markdown/image-jsx.js";
import { type HagakiImageProps, Image } from "./Image.js";

/** `:::kind` containers rendered as admonitions; anything else is literal. */
export const ADMONITION_KINDS = [
    "note",
    "tip",
    "info",
    "caution",
    "danger",
] as const;

export type AdmonitionKind = (typeof ADMONITION_KINDS)[number];

export interface HagakiAdmonitionProps {
    kind: AdmonitionKind;
    children?: ReactNode;
}

export interface MarkdownToReactOptions {
    /**
     * Overrides for HTML elements (`a`, `pre`, …) and for `Image`, which
     * defaults to `hagaki/react`'s `<Image>`.
     */
    components?: Partial<Components> & {
        Image?: ComponentType<HagakiImageProps>;
    };
    /**
     * Renders `:::note` style containers. Defaults to an unstyled
     * `<aside data-admonition="note">`.
     */
    admonition?: ComponentType<HagakiAdmonitionProps>;
}

export interface HagakiMarkdownProps extends MarkdownToReactOptions {
    /** The article body (MDX: markdown + `<Image />`). */
    source: string;
}

/** Minimal mdast shape the transform below touches. */
interface MdNode {
    type: string;
    name?: string | null;
    children?: MdNode[];
    value?: string;
    attributes?: unknown;
    position?: { start?: { offset?: number }; end?: { offset?: number } };
    data?: { hName?: string; hProperties?: Record<string, unknown> };
}

const DIRECTIVE_TYPES = new Set([
    "textDirective",
    "leafDirective",
    "containerDirective",
]);

// JSX / expression / ESM nodes from remark-mdx. Only `<Image />` renders;
// the rest is restored literally (never evaluated — Workers has no eval).
const MDX_TYPES = new Set([
    "mdxJsxFlowElement",
    "mdxJsxTextElement",
    "mdxFlowExpression",
    "mdxTextExpression",
    "mdxjsEsm",
]);

const FLOW_TYPES = new Set([
    "leafDirective",
    "containerDirective",
    "mdxJsxFlowElement",
    "mdxFlowExpression",
    "mdxjsEsm",
]);

// Internal hast element names, mapped to components in `rehypeReact`.
const IMAGE_ELEMENT = "hagaki-image";
const ADMONITION_ELEMENT = "hagaki-admonition";

function isAdmonitionKind(name: string): name is AdmonitionKind {
    return (ADMONITION_KINDS as readonly string[]).includes(name);
}

/**
 * Allow-list transform: `<Image />` and admonition containers become internal
 * hast elements; every other directive / JSX / expression node is replaced
 * by its source text. remark-directive parses `参照:foo` as a `textDirective`,
 * so literal restoration is what keeps such prose intact.
 */
function remarkHagaki() {
    return (tree: MdNode, file: { toString(): string }) => {
        // micromark strips a leading BOM, so positions count without it.
        transformChildren(tree, String(file).replace(/^\uFEFF/, ""));
    };
}

function transformChildren(node: MdNode, source: string): void {
    node.children = node.children?.map((child) => transform(child, source));
}

function transform(node: MdNode, source: string): MdNode {
    if (DIRECTIVE_TYPES.has(node.type) || MDX_TYPES.has(node.type)) {
        return mapSpecialNode(node, source);
    }
    if (node.type === "html") return htmlImage(node, source) ?? node;
    transformChildren(node, source);
    return node;
}

const mdxParser = unified().use(remarkParse).use(remarkMdx);

/**
 * Plain-markdown fallback: `<Image />` arrives as raw HTML (which
 * remark-rehype drops), so reparse that one node as MDX to keep the image.
 */
function htmlImage(node: MdNode, source: string): MdNode | undefined {
    if (!node.value?.startsWith(`<${IMAGE_COMPONENT_NAME}`)) return undefined;
    try {
        const [child] = (mdxParser.parse(node.value) as MdNode).children ?? [];
        return child && isImageComponentNode(child)
            ? mapSpecialNode(child, source)
            : undefined;
    } catch {
        return undefined;
    }
}

function mapSpecialNode(node: MdNode, source: string): MdNode {
    if (isImageComponentNode(node)) {
        // uuid validation and dimension clamping live in the shared parser.
        const attrs = parseImageComponentAttributes(
            node.attributes as MdxJsxAttributeLike[] | undefined,
        );
        if (!attrs) return { type: "text", value: "" };
        node.data = {
            hName: IMAGE_ELEMENT,
            // Lowercase keys: hast properties pass through to the component.
            hProperties: {
                imageid: attrs.id,
                blurhash64: attrs.blurhash
                    ? blurhashToBase64(attrs.blurhash)
                    : undefined,
                w: attrs.width,
                h: attrs.height,
                alt: attrs.alt,
            },
        };
        node.children = [];
        return node;
    }
    if (
        node.type === "containerDirective" &&
        node.name &&
        isAdmonitionKind(node.name)
    ) {
        node.data = {
            hName: ADMONITION_ELEMENT,
            hProperties: { kind: node.name },
        };
        transformChildren(node, source);
        return node;
    }
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    const literal =
        start != null && end != null
            ? source.slice(start, end)
            : (node.value ?? "");
    const text: MdNode = { type: "text", value: literal };
    // Block-level nodes need a paragraph so the text isn't a bare root child.
    return FLOW_TYPES.has(node.type)
        ? { type: "paragraph", children: [text] }
        : text;
}

function DefaultAdmonition(props: HagakiAdmonitionProps) {
    return <aside data-admonition={props.kind}>{props.children}</aside>;
}

function render(
    source: string,
    mdx: boolean,
    options: MarkdownToReactOptions,
): ReactNode {
    const { Image: ImageComponent = Image, ...elements } =
        options.components ?? {};
    const Admonition = options.admonition ?? DefaultAdmonition;
    const components = {
        ...elements,
        [IMAGE_ELEMENT]: (props: Record<string, string | undefined>) => (
            <ImageComponent
                imageId={props.imageid ?? ""}
                blurHash64={props.blurhash64}
                width={props.w}
                height={props.h}
                alt={props.alt ?? ""}
            />
        ),
        [ADMONITION_ELEMENT]: (props: {
            kind: AdmonitionKind;
            children?: ReactNode;
        }) => <Admonition kind={props.kind}>{props.children}</Admonition>,
    } as Partial<Components>;
    const base = unified().use(remarkParse).use(remarkGfm);
    return (mdx ? base.use(remarkMdx) : base)
        .use(remarkDirective)
        .use(remarkHagaki)
        .use(remarkRehype)
        .use(rehypeReact, { Fragment, jsx, jsxs, components })
        .processSync(source).result;
}

/**
 * Render a hagaki article body (MDX) to React without `eval`, so it runs in
 * Workers SSR. Wrap the result in `<HagakiImageConfig>` to resolve image
 * URLs. Raw HTML is shown as literal text (dropped in the plain-markdown
 * fallback). Link URLs are not sanitized: blocking `javascript:` hrefs
 * relies on React 19.
 *
 * Bodies that fail to parse as MDX (a stray `<` or `{` in hand-written
 * markdown) fall back to plain markdown instead of throwing.
 */
export function markdownToReact(
    source: string,
    options: MarkdownToReactOptions = {},
): ReactNode {
    try {
        return render(source, true, options);
    } catch {
        return render(source, false, options);
    }
}

/** Component form of {@link markdownToReact}. Output is unstyled. */
export function HagakiMarkdown(props: HagakiMarkdownProps) {
    const { source, components, admonition } = props;
    return useMemo(
        () => markdownToReact(source, { components, admonition }),
        [source, components, admonition],
    );
}
