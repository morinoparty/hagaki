/** The parts of a `DataTransfer` that {@link pickImageFiles} reads. */
export interface DataTransferLike {
    files: ArrayLike<File>;
    types: readonly string[];
}

/** The parts of a `DataTransfer` that {@link hasImageFileItems} reads. */
export interface DataTransferItemsLike {
    items: ArrayLike<{ kind: string; type: string }>;
    types: readonly string[];
}

/**
 * Image files of a paste / drop payload, in order. Returns `[]` when the
 * payload also carries plain text: Office apps put a rendered image of the
 * copied text on the clipboard, and that paste must stay text.
 */
export function pickImageFiles(data: DataTransferLike | null): File[] {
    if (!data || data.types.includes("text/plain")) return [];
    return Array.from(data.files).filter((f) => f.type.startsWith("image/"));
}

/**
 * Whether a drag carries image files, judged by `items` because `files` stays
 * empty until the drop. Same plain-text rule as {@link pickImageFiles}.
 */
export function hasImageFileItems(data: DataTransferItemsLike | null): boolean {
    if (!data || data.types.includes("text/plain")) return false;
    return Array.from(data.items).some(
        (i) => i.kind === "file" && i.type.startsWith("image/"),
    );
}
