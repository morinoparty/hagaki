"use client";

import type {
    JsxComponentDescriptor,
    JsxEditorProps,
    JsxProperties,
} from "@mdxeditor/editor";
import { useLexicalNodeRemove } from "@mdxeditor/editor";
import {
    type CSSProperties,
    createContext,
    useCallback,
    useMemo,
    useState,
    useSyncExternalStore,
} from "react";
import { blurhashToDataUrl } from "../markdown/blurhash-data-url.js";
import { blurhashToBase64 } from "../markdown/blurhash64.js";
import {
    IMAGE_COMPONENT_NAME,
    type ImageComponentAttrs,
    parseImageComponentAttributes,
} from "../markdown/image-jsx.js";
import {
    getPending,
    removePending,
    subscribe,
} from "../pending-images/store.js";

/**
 * Context that carries the image-flow callbacks from `<HagakiEditor>` down to
 * `<HagakiEditor.InsertImage.ComponentButton>`. Provided by
 * `HagakiEditorRoot`; consumers normally never touch it directly.
 */
export interface ImageComponentContextValue {
    /**
     * Analyze the file + start the pending encode (`startPending` from
     * `hagaki/pending-images`), resolving with the attributes for the
     * `<Image />` component to insert.
     */
    onInsertImage?: (file: File) => Promise<ImageComponentAttrs>;
    /** Error sink for failed inserts. Falls back to `console.error`. */
    onError?: (e: unknown) => void;
}

export const ImageComponentContext = createContext<ImageComponentContextValue>(
    {},
);

/** `insertJsx$` payload for an `<Image />` flow component. */
export function imageComponentJsx(attrs: ImageComponentAttrs): {
    kind: "flow";
    name: string;
    props: JsxProperties;
} {
    return {
        kind: "flow",
        name: IMAGE_COMPONENT_NAME,
        // String attributes only — hagaki/react's <Image> coerces
        // width/height back to numbers.
        props: {
            imageId: attrs.id,
            ...(attrs.blurhash
                ? { blurHash64: blurhashToBase64(attrs.blurhash) }
                : {}),
            ...(attrs.width != null ? { width: String(attrs.width) } : {}),
            ...(attrs.height != null ? { height: String(attrs.height) } : {}),
            alt: attrs.alt ?? "",
            ...(attrs.size ? { size: attrs.size } : {}),
            ...(attrs.frame ? { frame: attrs.frame } : {}),
        },
    };
}

export interface ImageComponentConfig {
    /**
     * Display URL for an image that has no pending entry — normally one that
     * is already committed (CDN).
     */
    previewUrlFor: (id: string) => string;
}

/** Internal: the descriptor smuggles its config to the shared Editor. */
interface ConfiguredImageComponentDescriptor extends JsxComponentDescriptor {
    config: ImageComponentConfig;
}

/**
 * Build a {@link JsxComponentDescriptor} that renders
 * `<Image imageId="…" />` MDX components inside the editor:
 *
 *   - while the pending entry is encoding — blurhash placeholder with a
 *     "変換中…" overlay;
 *   - once ready — the entry's in-memory `blob:` preview URL, fading in over
 *     the blurhash;
 *   - on encode error — an inline error with a delete button;
 *   - no pending entry (already committed) — `config.previewUrlFor(id)`.
 *
 * Node selection and Backspace deletion are left to MDXEditor's standard
 * JSX-node behavior. No `source` is set — the MDX body carries no import
 * statement; consumers map the `Image` component at render time.
 */
export function createImageComponentDescriptor(
    config: ImageComponentConfig,
): JsxComponentDescriptor {
    const descriptor: ConfiguredImageComponentDescriptor = {
        name: IMAGE_COMPONENT_NAME,
        kind: "flow",
        props: [
            { name: "imageId", type: "string" },
            { name: "blurHash64", type: "string" },
            { name: "width", type: "string" },
            { name: "height", type: "string" },
            { name: "alt", type: "string" },
            { name: "size", type: "string" },
            { name: "frame", type: "string" },
        ],
        hasChildren: false,
        // Module-level component so its identity is stable even though the
        // descriptor object itself is rebuilt on every editor render — this
        // keeps React from remounting (and re-fading) every image.
        Editor: ImageComponentEditor,
        config,
    };
    return descriptor;
}

/**
 * Subscribe to the pending store and re-render when the entry for `id`
 * changes. Entries mutate in place, so the snapshot serializes the fields the
 * view depends on instead of relying on object identity.
 */
function usePendingSnapshot(id: string): void {
    const getSnapshot = useCallback(() => {
        const entry = getPending(id);
        if (!entry) return "";
        return `${entry.status} ${entry.previewUrl ?? ""}`;
    }, [id]);
    useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const SPINNER_CSS = "@keyframes hagaki-img-spin{to{transform:rotate(360deg)}}";

const overlayStyle: CSSProperties = {
    position: "absolute",
    inset: 0,
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: "0.5rem",
    background: "rgba(0,0,0,0.35)",
    color: "#fff",
    fontSize: "0.875rem",
    lineHeight: 1.4,
};

const spinnerStyle: CSSProperties = {
    width: "1.25rem",
    height: "1.25rem",
    borderRadius: "50%",
    border: "2px solid rgba(255,255,255,0.4)",
    borderTopColor: "#fff",
    animation: "hagaki-img-spin 0.8s linear infinite",
};

const errorBoxStyle: CSSProperties = {
    display: "inline-flex",
    alignItems: "center",
    gap: "0.5rem",
    padding: "0.5rem 0.75rem",
    border: "1px solid #dc2626",
    borderRadius: "0.5rem",
    color: "#dc2626",
    fontSize: "0.875rem",
    lineHeight: 1.4,
};

const errorButtonStyle: CSSProperties = {
    padding: "0.125rem 0.5rem",
    border: "1px solid currentcolor",
    borderRadius: "0.25rem",
    background: "transparent",
    color: "inherit",
    font: "inherit",
    cursor: "pointer",
};

function ImageComponentEditor(props: JsxEditorProps) {
    const { mdastNode, descriptor } = props;
    const { config } = descriptor as ConfiguredImageComponentDescriptor;
    const attrs = parseImageComponentAttributes(mdastNode.attributes);
    // Hooks must run unconditionally; an invalid element just subscribes to a
    // key that never exists.
    usePendingSnapshot(attrs?.id ?? "");
    const [loaded, setLoaded] = useState(false);
    const removeNode = useLexicalNodeRemove();
    // Decoding the blurhash is not free; memoize it so typing elsewhere in
    // the document (which re-renders every node) doesn't re-decode it.
    const placeholder = useMemo(
        () =>
            attrs?.blurhash
                ? blurhashToDataUrl(attrs.blurhash, attrs.width, attrs.height)
                : "",
        [attrs?.blurhash, attrs?.width, attrs?.height],
    );

    if (!attrs) {
        return <span style={errorBoxStyle}>画像の指定が不正です</span>;
    }
    const { id, width, height, alt, size, frame } = attrs;
    const entry = getPending(id);

    if (entry?.status === "error") {
        const handleRemove = () => {
            removeNode();
            removePending(id);
        };
        return (
            <span style={errorBoxStyle}>
                画像の変換に失敗しました
                <button
                    type="button"
                    style={errorButtonStyle}
                    onClick={handleRemove}
                >
                    削除
                </button>
            </span>
        );
    }

    // Encoding entries have no display URL yet; ready entries use their
    // in-memory object URL, committed images resolve through the config.
    const src = entry ? (entry.previewUrl ?? "") : config.previewUrlFor(id);
    const busy = entry?.status === "encoding";

    // Same visual structure as `hagaki/react`'s `<Image>`
    // (`<span data-hagaki-img>`): aspect-ratio reserves the box, the blurhash
    // sits behind, the real image fades in on load.
    const wrapperStyle: CSSProperties = {
        position: "relative",
        display: "inline-block",
        overflow: "hidden",
        lineHeight: 0,
        background: "#0001",
        borderRadius: "0.5rem",
        aspectRatio: width && height ? `${width} / ${height}` : undefined,
        maxWidth: "100%",
        width: width && height ? `${width}px` : undefined,
    };

    return (
        <span
            data-hagaki-img=""
            data-size={size}
            data-frame={frame}
            style={wrapperStyle}
        >
            {placeholder ? (
                <img
                    src={placeholder}
                    alt=""
                    aria-hidden="true"
                    style={{
                        position: "absolute",
                        inset: 0,
                        width: "100%",
                        height: "100%",
                        objectFit: "cover",
                        filter: "blur(18px)",
                        transform: "scale(1.1)",
                    }}
                />
            ) : null}
            {src ? (
                <img
                    src={src}
                    alt={alt ?? ""}
                    width={width}
                    height={height}
                    onLoad={() => setLoaded(true)}
                    onError={() => setLoaded(true)}
                    style={{
                        position: "relative",
                        display: "block",
                        width: "100%",
                        height: "auto",
                        opacity: placeholder && !loaded ? 0 : 1,
                        transition: "opacity 350ms ease-in",
                    }}
                />
            ) : null}
            {busy ? (
                <span style={overlayStyle}>
                    <style>{SPINNER_CSS}</style>
                    <span style={spinnerStyle} />
                    変換中…
                </span>
            ) : null}
        </span>
    );
}
