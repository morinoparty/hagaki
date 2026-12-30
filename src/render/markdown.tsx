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

export interface HagakiDirectiveProps {
    /** The directive name (`right` for `:::right`). */
    name: string;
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
    /**
     * Components for custom `:::name` containers, keyed by name. Admonition
     * kinds always go to `admonition`; names missing here stay literal text.
     */
    directives?: Record<string, ComponentType<HagakiDirectiveProps>>;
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
const DIRECTIVE_ELEMENT = "hagaki-directive";

function isAdmonitionKind(name: string): name is AdmonitionKind {
    return (ADMONITION_KINDS as readonly string[]).includes(name);
}

/**
 * Allow-list transform: `<Image />`, admonition containers and the containers
 * named in `directives` become internal hast elements; every other directive /
 * JSX / expression node is replaced by its source text. remark-directive
 * parses `参照:foo` as a `textDirective`, so literal restoration is what keeps
 * such prose intact.
 */
function remarkHagaki(directives: ReadonlySet<string>) {
    return (tree: MdNode, file: { toString(): string }) => {
        // micromark strips a leading BOM, so positions count without it.
        const source = String(file).replace(/^\uFEFF/, "");
        transformChildren(tree, { source, directives });
    };
}

interface TransformContext {
    source: string;
    /** Names of the custom containers that have a component. */
    directives: ReadonlySet<string>;
}

function transformChildren(node: MdNode, context: TransformContext): void {
    node.children = node.children?.map((child) => transform(child, context));
}

function transform(node: MdNode, context: TransformContext): MdNode {
    if (DIRECTIVE_TYPES.has(node.type) || MDX_TYPES.has(node.type)) {
        return mapSpecialNode(node, context);
    }
    if (node.type === "html") return htmlImage(node, context) ?? node;
    transformChildren(node, context);
    return node;
}

const mdxParser = unified().use(remarkParse).use(remarkMdx);

/**
 * Plain-markdown fallback: `<Image />` arrives as raw HTML (which
 * remark-rehype drops), so reparse that one node as MDX to keep the image.
 */
function htmlImage(
    node: MdNode,
    context: TransformContext,
): MdNode | undefined {
    if (!node.value?.startsWith(`<${IMAGE_COMPONENT_NAME}`)) return undefined;
    try {
        const [child] = (mdxParser.parse(node.value) as MdNode).children ?? [];
        return child && isImageComponentNode(child)
            ? mapSpecialNode(child, context)
            : undefined;
    } catch {
        return undefined;
    }
}

function mapSpecialNode(node: MdNode, context: TransformContext): MdNode {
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
                // One string: hast can't carry an object property.
                extra: attrs.extra && JSON.stringify(attrs.extra),
            },
        };
        node.children = [];
        return node;
    }
    if (node.type === "containerDirective" && node.name) {
        if (isAdmonitionKind(node.name)) {
            node.data = {
                hName: ADMONITION_ELEMENT,
                hProperties: { kind: node.name },
            };
            transformChildren(node, context);
            return node;
        }
        if (context.directives.has(node.name)) {
            node.data = {
                hName: DIRECTIVE_ELEMENT,
                hProperties: { name: node.name },
            };
            transformChildren(node, context);
            return node;
        }
    }
    const start = node.position?.start?.offset;
    const end = node.position?.end?.offset;
    const literal =
        start != null && end != null
            ? context.source.slice(start, end)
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
    const directives = options.directives ?? {};
    const components = {
        ...elements,
        [IMAGE_ELEMENT]: (props: Record<string, string | undefined>) => (
            <ImageComponent
                imageId={props.imageid ?? ""}
                blurHash64={props.blurhash64}
                width={props.w}
                height={props.h}
                alt={props.alt ?? ""}
                extra={props.extra ? JSON.parse(props.extra) : undefined}
            />
        ),
        [ADMONITION_ELEMENT]: (props: {
            kind: AdmonitionKind;
            children?: ReactNode;
        }) => <Admonition kind={props.kind}>{props.children}</Admonition>,
        [DIRECTIVE_ELEMENT]: ({ name, children }: HagakiDirectiveProps) => {
            const Directive = directives[name];
            // Only names in `directives` get this element; this narrows the type.
            if (!Directive) return children;
            return <Directive name={name}>{children}</Directive>;
        },
    } as Partial<Components>;
    const base = unified().use(remarkParse).use(remarkGfm);
    return (mdx ? base.use(remarkMdx) : base)
        .use(remarkDirective)
        .use(remarkHagaki, new Set(Object.keys(directives)))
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
    const { source, components, admonition, directives } = props;
    return useMemo(
        () => markdownToReact(source, { components, admonition, directives }),
        [source, components, admonition, directives],
    );
}
