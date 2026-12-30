// Kept apart from image-jsx.ts so `hagaki/react` doesn't pull in remark-mdx.

/** Attributes with a meaning of their own; never part of `extra`. */
const KNOWN_ATTRIBUTES = new Set([
    "imageId",
    "blurHash64",
    "width",
    "height",
    "alt",
]);

/** Lowercase only, so a name survives the trip through `data-<name>`. */
const EXTRA_NAME = /^[a-z][a-z0-9-]*$/;

/** Whether an `<Image />` attribute is app-defined rather than hagaki's. */
export function isExtraName(name: string): boolean {
    return EXTRA_NAME.test(name) && !KNOWN_ATTRIBUTES.has(name);
}

/** `extra` as `data-*` props, ready to spread on an element. */
export function extraDataAttributes(
    extra: Record<string, string> | undefined,
): Record<`data-${string}`, string> {
    return Object.fromEntries(
        Object.entries(extra ?? {})
            .filter(([name]) => isExtraName(name))
            .map(([name, value]) => [`data-${name}`, value]),
    );
}
