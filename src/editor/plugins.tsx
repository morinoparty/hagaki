import {
    AdmonitionDirectiveDescriptor,
    BlockTypeSelect,
    BoldItalicUnderlineToggles,
    CodeToggle,
    CreateLink,
    codeBlockPlugin,
    codeMirrorPlugin,
    type DirectiveDescriptor,
    directivesPlugin,
    headingsPlugin,
    InsertAdmonition,
    InsertCodeBlock,
    InsertTable,
    InsertThematicBreak,
    imagePlugin,
    jsxPlugin,
    ListsToggle,
    linkDialogPlugin,
    linkPlugin,
    listsPlugin,
    markdownShortcutPlugin,
    quotePlugin,
    type RealmPlugin,
    Separator,
    tablePlugin,
    thematicBreakPlugin,
    toolbarPlugin,
    UndoRedo,
} from "@mdxeditor/editor";
import type { ReactNode } from "react";
import { createImageComponentDescriptor } from "./image-jsx.js";

export interface DefaultPluginsOptions {
    imageUploadHandler?: (file: File) => Promise<string>;
    imagePreviewHandler?: (src: string) => Promise<string>;
    imageAutocompleteSuggestions?: string[];
    /**
     * Display URL for a committed image id. `<Image />` MDX components
     * render inline via {@link createImageComponentDescriptor}; pending ids
     * use their entry's `blob:` preview instead. If omitted, committed
     * images show only the blurhash placeholder.
     */
    imagePreviewUrlFor?: (id: string) => string;
    /**
     * Languages offered by the code block editor's language select
     * (key → label). Replaces {@link defaultCodeBlockLanguages}; a plain
     * text `""` entry is always added so fences in other languages load.
     */
    codeBlockLanguages?: Record<string, string>;
    /**
     * Descriptors for custom directives such as `:::right`. They are matched
     * before the built-in admonitions. Without one, a body that contains the
     * directive fails to parse in the editor.
     */
    directiveDescriptors?: DirectiveDescriptor[];
    toolbarContents?: () => ReactNode;
    toolbarClassName?: string;
}

/**
 * Default languages for the code block editor. The empty key is the plain
 * (no language) fence that `InsertCodeBlock` inserts.
 */
export const defaultCodeBlockLanguages: Record<string, string> = {
    "": "Plain text",
    js: "JavaScript",
    jsx: "JavaScript (React)",
    ts: "TypeScript",
    tsx: "TypeScript (React)",
    html: "HTML",
    css: "CSS",
    json: "JSON",
    yaml: "YAML",
    md: "Markdown",
    sh: "Shell",
};

/**
 * Plugins the full toolbar's buttons need: the link dialog (`CreateLink`)
 * and a CodeMirror code block editor (`InsertCodeBlock`, and any fenced code
 * in the body). Shared by {@link defaultPlugins} and `HagakiEditor`.
 *
 * @internal
 */
export function toolbarSupportPlugins(
    codeBlockLanguages: Record<string, string> = defaultCodeBlockLanguages,
): RealmPlugin[] {
    // MDXEditor falls back to the "" language for fences with meta in a
    // language outside the map; without that key such bodies fail to parse.
    return [
        linkDialogPlugin(),
        codeMirrorPlugin({
            codeBlockLanguages: { "": "Plain text", ...codeBlockLanguages },
        }),
    ];
}

/**
 * Re-exported building blocks so callers can compose custom toolbars
 * without depending on `@mdxeditor/editor` directly.
 */
export { BlockTypeSelect, BoldItalicUnderlineToggles, UndoRedo };

/**
 * Default toolbar with block type, inline formatting, and undo/redo.
 * Callers can pass their own via `toolbarContents`.
 */
export function defaultToolbarContents(): ReactNode {
    return (
        <>
            <BlockTypeSelect />
            <BoldItalicUnderlineToggles />
            <UndoRedo />
        </>
    );
}

/**
 * Toolbar with every built-in control: undo/redo, block type, inline
 * formatting, lists, link, table, code block, admonition, and thematic
 * break. Works with {@link defaultPlugins} and `HagakiEditor` as-is.
 * Pass it as `toolbarContents`, or render it inside
 * `<HagakiEditor.Toolbar>`.
 */
export function fullToolbarContents(): ReactNode {
    return (
        <>
            <UndoRedo />
            <Separator />
            <BlockTypeSelect />
            <BoldItalicUnderlineToggles />
            <CodeToggle />
            <Separator />
            <ListsToggle />
            <Separator />
            <CreateLink />
            <InsertTable />
            <InsertCodeBlock />
            <InsertAdmonition />
            <InsertThematicBreak />
        </>
    );
}

/**
 * Plugin set for a bare `MDXEditor`. `HagakiEditor` assembles the same set
 * itself, so only pass this when you build the editor yourself.
 */
export function defaultPlugins(
    options: DefaultPluginsOptions = {},
): RealmPlugin[] {
    const plugins: RealmPlugin[] = [
        headingsPlugin(),
        linkPlugin(),
        tablePlugin(),
        listsPlugin(),
        directivesPlugin({
            directiveDescriptors: [
                ...(options.directiveDescriptors ?? []),
                AdmonitionDirectiveDescriptor,
            ],
        }),
        // MDX `<Image />` support. Registered even without a resolver so
        // bodies that contain the component still parse instead of erroring.
        jsxPlugin({
            jsxComponentDescriptors: [
                createImageComponentDescriptor({
                    previewUrlFor: options.imagePreviewUrlFor ?? (() => ""),
                }),
            ],
        }),
        codeBlockPlugin(),
        quotePlugin(),
        thematicBreakPlugin(),
        markdownShortcutPlugin(),
        ...toolbarSupportPlugins(options.codeBlockLanguages),
    ];

    if (options.imageUploadHandler || options.imagePreviewHandler) {
        plugins.push(
            imagePlugin({
                imageUploadHandler: options.imageUploadHandler,
                imagePreviewHandler: options.imagePreviewHandler,
                imageAutocompleteSuggestions:
                    options.imageAutocompleteSuggestions,
            }),
        );
    }

    if (options.toolbarContents) {
        plugins.push(
            toolbarPlugin({
                toolbarClassName: options.toolbarClassName,
                toolbarContents: options.toolbarContents,
            }),
        );
    }

    return plugins;
}
