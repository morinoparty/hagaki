"use client";

import {
    AdmonitionDirectiveDescriptor,
    codeBlockPlugin,
    createRootEditorSubscription$,
    type DirectiveDescriptor,
    directivesPlugin,
    headingsPlugin,
    imagePlugin,
    insertJsx$,
    jsxPlugin,
    linkPlugin,
    listsPlugin,
    MDXEditor,
    type MDXEditorMethods,
    markdownShortcutPlugin,
    quotePlugin,
    type RealmPlugin,
    realmPlugin,
    type Translation,
    tablePlugin,
    thematicBreakPlugin,
    toolbarPlugin,
} from "@mdxeditor/editor";
import {
    Children,
    isValidElement,
    type MutableRefObject,
    type ReactNode,
    type RefObject,
    useMemo,
    useRef,
} from "react";
import type { ImageComponentAttrs } from "../markdown/image-jsx.js";
import { Content } from "./Content.js";
import { hasImageFileItems, pickImageFiles } from "./image-files.js";
import {
    createImageComponentDescriptor,
    ImageComponentContext,
    type ImageComponentContextValue,
    imageComponentJsx,
} from "./image-jsx.js";
import { defaultPlugins, toolbarSupportPlugins } from "./plugins.js";
import { Toolbar } from "./Toolbar.js";

export interface HagakiEditorRootProps {
    markdown: string;
    onChange: (markdown: string) => void;
    editorRef?: MutableRefObject<MDXEditorMethods | null>;
    /**
     * Children of the editor. Provide `<HagakiEditor.Toolbar>` and
     * `<HagakiEditor.Content>` slots to customize each part.
     *
     * If `plugins` is supplied, children are ignored.
     */
    children?: ReactNode;
    /**
     * Pre-built plugin array. Pass this to fully take over plugin assembly —
     * children are ignored when this is set.
     */
    plugins?: RealmPlugin[];
    /** Async image upload handler (returns the URL to insert into markdown). */
    onImageUpload?: (file: File) => Promise<string>;
    /** Async image preview handler (resolves a URL to a display-able URL). */
    onImagePreview?: (src: string) => Promise<string>;
    /**
     * MDX image flow: analyze the file + start the pending encode
     * (`startPending` from `hagaki/pending-images`), resolving with the
     * attributes for the `<Image />` component to insert. Consumed by
     * `<HagakiEditor.InsertImage.ComponentButton>`, and by pasting or
     * dropping image files into the editor (unless `plugins` is set).
     */
    onInsertImage?: (file: File) => Promise<ImageComponentAttrs>;
    /**
     * MDX image flow: display URL for a committed image id. `<Image />`
     * components always render inline. Ids with a pending entry use that
     * entry's blurhash and `blob:` preview and never reach this callback;
     * ids without one (committed images) resolve through it. If it is
     * omitted, committed images show only the blurhash placeholder.
     */
    imagePreviewUrlFor?: (id: string) => string;
    /** Optional autocompletion suggestions for the image dialog. */
    imageAutocompleteSuggestions?: string[];
    /**
     * Languages offered by the code block editor's language select
     * (key → label). Replaces `defaultCodeBlockLanguages`; a plain text
     * `""` entry is always added so fences in other languages load.
     */
    codeBlockLanguages?: Record<string, string>;
    /**
     * Descriptors for custom directives such as `:::right`. They are matched
     * before the built-in admonitions. Without one, a body that contains the
     * directive fails to parse in the editor.
     */
    directiveDescriptors?: DirectiveDescriptor[];
    className?: string;
    /** Shown while the editor is empty (MDXEditor's `placeholder`). */
    placeholder?: ReactNode;
    /** Fallback when no `<HagakiEditor.Content>` slot is provided. */
    contentEditableClassName?: string;
    /** MDXEditor's `suppressHtmlProcessing`. Defaults to `true`. */
    suppressHtmlProcessing?: boolean;
    onError?: (e: unknown) => void;
    /**
     * Override i18n strings for the built-in image dialog, link dialog, alt
     * texts, etc. Either pass a `Translation` function (full control), or an
     * `i18n` object that maps keys (`"uploadImage.addViaUrlInstructions"` etc.)
     * to their replacements — unknown keys fall back to the default English.
     */
    translation?: Translation;
    i18n?: Record<string, string>;
}

interface ResolvedSlots {
    toolbarChildren?: ReactNode;
    toolbarClassName?: string;
    contentClassName?: string;
}

function resolveSlots(children: ReactNode): ResolvedSlots {
    const slots: ResolvedSlots = {};
    for (const child of Children.toArray(children)) {
        if (!isValidElement(child)) continue;
        if (child.type === Toolbar) {
            const props = child.props as {
                children?: ReactNode;
                className?: string;
            };
            slots.toolbarChildren = props.children;
            slots.toolbarClassName = props.className;
        } else if (child.type === Content) {
            const props = child.props as { className?: string };
            slots.contentClassName = props.className;
        }
    }
    return slots;
}

/**
 * Collapse the DOM selection to the drop point (if it is inside `root`), so a
 * drop inserts there instead of replacing the current selection. Lexical picks
 * the new selection up through its `selectionchange` listener.
 */
function placeCaretAtDrop(root: HTMLElement, event: DragEvent): void {
    const { clientX: x, clientY: y } = event;
    let range: Range | null = null;
    if (document.caretPositionFromPoint) {
        const pos = document.caretPositionFromPoint(x, y);
        if (pos) {
            range = document.createRange();
            range.setStart(pos.offsetNode, pos.offset);
        }
    } else {
        range = document.caretRangeFromPoint?.(x, y) ?? null;
    }
    if (!range || !root.contains(range.startContainer)) return;
    range.collapse(true);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
}

/**
 * Routes pasted / dropped image files through `onInsertImage` and inserts an
 * `<Image />` component for each, in order, instead of MDXEditor's default
 * `<img>` handling. Other payloads fall through untouched. Reads the handlers
 * through a ref because MDXEditor initializes plugins only once.
 */
function imagePastePlugin(
    handlers: RefObject<ImageComponentContextValue>,
): RealmPlugin {
    return realmPlugin({
        init(realm) {
            const insertFiles = async (files: File[]) => {
                for (const file of files) {
                    const { onInsertImage, onError } = handlers.current ?? {};
                    if (!onInsertImage) return;
                    try {
                        // insertJsx$ (like the ComponentButton) instead of
                        // insertMarkdown$: it focuses the active editor itself
                        // and also works inside nested editors (admonitions).
                        realm.pub(
                            insertJsx$,
                            imageComponentJsx(await onInsertImage(file)),
                        );
                    } catch (e) {
                        // Same reporting as the ComponentButton; keep going
                        // with the remaining files.
                        if (onError) onError(e);
                        else console.error(e);
                    }
                }
            };
            // DOM listeners instead of Lexical's PASTE_COMMAND / DROP_COMMAND:
            // command objects are compared by identity, so importing them
            // breaks when `lexical` and MDXEditor's copy are two instances.
            // Capturing on the root runs before Lexical's own root listeners
            // (and imagePlugin's `<img>` upload); stopImmediatePropagation
            // also skips them when the root itself is the event target.
            const handle = (event: ClipboardEvent | DragEvent) => {
                if (!handlers.current?.onInsertImage) return;
                const files = pickImageFiles(
                    "clipboardData" in event
                        ? event.clipboardData
                        : event.dataTransfer,
                );
                if (files.length === 0) return;
                event.preventDefault();
                event.stopImmediatePropagation();
                if (event.type === "drop" && current) {
                    placeCaretAtDrop(current, event as DragEvent);
                }
                void insertFiles(files);
            };
            // Without imagePlugin nothing cancels `dragover` for file drags,
            // and the browser then never fires `drop`.
            const allowDrop = (event: DragEvent) => {
                if (
                    handlers.current?.onInsertImage &&
                    hasImageFileItems(event.dataTransfer)
                ) {
                    event.preventDefault();
                }
            };
            let current: HTMLElement | null = null;
            const detach = () => {
                current?.removeEventListener("paste", handle, true);
                current?.removeEventListener("drop", handle, true);
                current?.removeEventListener("dragover", allowDrop, true);
            };
            realm.pub(createRootEditorSubscription$, (editor) => {
                const offRoot = editor.registerRootListener((root) => {
                    detach();
                    current = root;
                    root?.addEventListener("paste", handle, true);
                    root?.addEventListener("drop", handle, true);
                    root?.addEventListener("dragover", allowDrop, true);
                });
                return () => {
                    offRoot();
                    detach();
                };
            });
        },
    })();
}

function buildPlugins(
    props: HagakiEditorRootProps,
    slots: ResolvedSlots,
    pastePlugin: RealmPlugin,
): RealmPlugin[] {
    const plugins: RealmPlugin[] = [
        headingsPlugin(),
        linkPlugin(),
        tablePlugin(),
        listsPlugin(),
        directivesPlugin({
            directiveDescriptors: [
                ...(props.directiveDescriptors ?? []),
                AdmonitionDirectiveDescriptor,
            ],
        }),
        // MDX `<Image />` support. Registered even without a resolver so
        // bodies that contain the component still parse instead of erroring.
        jsxPlugin({
            jsxComponentDescriptors: [
                createImageComponentDescriptor({
                    previewUrlFor: props.imagePreviewUrlFor ?? (() => ""),
                }),
            ],
        }),
        codeBlockPlugin(),
        quotePlugin(),
        thematicBreakPlugin(),
        markdownShortcutPlugin(),
        ...toolbarSupportPlugins(props.codeBlockLanguages),
        pastePlugin,
    ];

    if (props.onImageUpload || props.onImagePreview) {
        plugins.push(
            imagePlugin({
                imageUploadHandler: props.onImageUpload,
                imagePreviewHandler: props.onImagePreview,
                imageAutocompleteSuggestions:
                    props.imageAutocompleteSuggestions,
            }),
        );
    }

    if (slots.toolbarChildren != null) {
        plugins.push(
            toolbarPlugin({
                toolbarClassName: slots.toolbarClassName,
                toolbarContents: () => slots.toolbarChildren,
            }),
        );
    }

    return plugins;
}

/**
 * Composite editor. Compose with `<HagakiEditor.Toolbar>` and
 * `<HagakiEditor.Content>` to style each region independently:
 *
 * ```tsx
 * <HagakiEditor markdown={md} onChange={setMd} onImageUpload={handleUpload}>
 *   <HagakiEditor.Toolbar className="...">
 *     <HagakiEditor.UndoRedo />
 *     <HagakiEditor.BoldItalicUnderlineToggles />
 *     <HagakiEditor.InsertImage />
 *   </HagakiEditor.Toolbar>
 *   <HagakiEditor.Content className="prose p-4" />
 * </HagakiEditor>
 * ```
 *
 * For full plugin control, pass a custom `plugins` prop (children are ignored).
 *
 * Note: MDXEditor is client-only. In Next.js or TanStack Start, load this via
 * `dynamic(() => import("./your-editor"), { ssr: false })` or `lazy(...)`.
 */
function resolveTranslation(
    translation: Translation | undefined,
    i18n: Record<string, string> | undefined,
): Translation | undefined {
    if (translation) return translation;
    if (!i18n) return undefined;
    return (key, defaultValue, interpolations) => {
        const override = i18n[key];
        if (override === undefined) return defaultValue;
        if (!interpolations) return override;
        // Same interpolation syntax as MDXEditor's default (`{{name}}`).
        return override.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => {
            const value = interpolations[name];
            return value == null ? "" : String(value);
        });
    };
}

export function HagakiEditorRoot(props: HagakiEditorRootProps) {
    const {
        markdown,
        onChange,
        editorRef,
        children,
        plugins,
        className,
        placeholder,
        contentEditableClassName,
        suppressHtmlProcessing = true,
        onError,
        onInsertImage,
        translation,
        i18n,
    } = props;

    // Carries the MDX image-flow insert handler down to the toolbar button
    // regardless of whether plugins were overridden.
    const imageComponentContext = useMemo(
        () => ({ onInsertImage, onError }),
        [onInsertImage, onError],
    );
    const imageHandlers = useRef(imageComponentContext);
    imageHandlers.current = imageComponentContext;

    const slots = plugins ? {} : resolveSlots(children);
    const finalPlugins =
        plugins ?? buildPlugins(props, slots, imagePastePlugin(imageHandlers));
    const finalTranslation = resolveTranslation(translation, i18n);

    return (
        <ImageComponentContext.Provider value={imageComponentContext}>
            <MDXEditor
                ref={editorRef}
                markdown={markdown}
                onChange={onChange}
                onError={onError}
                suppressHtmlProcessing={suppressHtmlProcessing}
                plugins={
                    finalPlugins.length > 0 ? finalPlugins : defaultPlugins()
                }
                className={className}
                placeholder={placeholder}
                contentEditableClassName={
                    slots.contentClassName ?? contentEditableClassName
                }
                translation={finalTranslation}
            />
        </ImageComponentContext.Provider>
    );
}

export type HagakiEditorProps = HagakiEditorRootProps;
