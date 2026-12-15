// Output must stay byte-identical to gray-matter (js-yaml 3 `safeLoad` /
// `safeDump`); see __golden__/frontmatter.json. The schema and the folding
// rule below restore the js-yaml 3 behaviour that later majors changed.
import {
    binaryTag,
    boolCoreTag,
    CORE_SCHEMA,
    DEFAULT_SCALAR_STYLE_RULES,
    defineScalarTag,
    dump,
    floatYaml11Tag,
    intYaml11Tag,
    load,
    mergeTag,
    NOT_RESOLVED,
    nullCoreTag,
    omapTag,
    pairsTag,
    SCALAR_STYLE,
    type ScalarLayout,
    type ScalarStyle,
    setTag,
    timestampTag,
} from "js-yaml";

// js-yaml 3's int: like YAML 1.1, but `0:30` and a trailing `_` stay strings.
const V3_INT =
    /^[-+]?(?:0|0b[01_]*[01]|0x[0-9a-fA-F_]*[0-9a-fA-F]|0[0-7_]*[0-7]|[1-9](?:[0-9_]*[0-9])?|[1-9][0-9_]*(?::[0-5]?[0-9])+)$/;

const intV3Tag = defineScalarTag("tag:yaml.org,2002:int", {
    ...intYaml11Tag,
    resolve: (source) => {
        if (!V3_INT.test(source)) return NOT_RESOLVED;
        let value = source.replace(/_/g, "");
        const sign = value[0] === "-" ? -1 : 1;
        if ("+-".includes(value[0] ?? "")) value = value.slice(1);
        if (value === "0") return 0;
        if (value.startsWith("0b")) {
            return sign * Number.parseInt(value.slice(2), 2);
        }
        if (value.startsWith("0x")) return sign * Number.parseInt(value, 16);
        if (value.startsWith("0")) return sign * Number.parseInt(value, 8);
        // Sexagesimal, such as `1:30`.
        return (
            sign *
            value
                .split(":")
                .reduce((sum, part) => sum * 60 + Number.parseInt(part, 10), 0)
        );
    },
    checkPattern: (source) => V3_INT.test(source),
});

// js-yaml 3's float: YAML 1.1 forms plus `1e3`-style exponents without a dot.
const V3_FLOAT =
    /^(?:[-+]?(?:0|[1-9][0-9_]*)(?:\.[0-9_]*)?(?:[eE][-+]?[0-9]+)?|\.[0-9_]+(?:[eE][-+]?[0-9]+)?|[-+]?[0-9][0-9_]*(?::[0-5]?[0-9])+\.[0-9_]*|[-+]?\.(?:inf|Inf|INF)|\.(?:nan|NaN|NAN))$/;

const floatV3Tag = defineScalarTag("tag:yaml.org,2002:float", {
    ...floatYaml11Tag,
    resolve: (source) => {
        if (!V3_FLOAT.test(source) || source.endsWith("_")) {
            return NOT_RESOLVED;
        }
        let value = source.replace(/_/g, "").toLowerCase();
        const sign = value[0] === "-" ? -1 : 1;
        if ("+-".includes(value[0] ?? "")) value = value.slice(1);
        if (value === ".inf") return sign * Number.POSITIVE_INFINITY;
        if (value === ".nan") return Number.NaN;
        if (!value.includes(":")) return sign * Number.parseFloat(value);
        // Sexagesimal, such as `1:30.5`.
        return (
            sign *
            value
                .split(":")
                .reduce((sum, part) => sum * 60 + Number.parseFloat(part), 0)
        );
    },
    checkPattern: (source) => V3_FLOAT.test(source) && !source.endsWith("_"),
});

// js-yaml 3's safe schema: core null/bool, v3 int and float, timestamps.
const SCHEMA = CORE_SCHEMA.withTags(
    intV3Tag,
    floatV3Tag,
    timestampTag,
    mergeTag,
    binaryTag,
    omapTag,
    pairsTag,
    setTag,
);

// Port of js-yaml 3's `chooseScalarStyle` (lib/js-yaml/dumper.js), run as
// the first scalar style rule so strings get the style js-yaml 3 picked.
// js-yaml 3 checks printability per UTF-16 unit, so any astral character
// (such as an emoji) forces a double-quoted scalar, escaped as `\UXXXXXXXX`.
const ASTRAL_ALL = /[\u{10000}-\u{10FFFF}]/gu;
const DEPRECATED_BOOLEANS = new Set([
    ...["y", "Y", "yes", "Yes", "YES", "on", "On", "ON"],
    ...["n", "N", "no", "No", "NO", "off", "Off", "OFF"],
]);

// Strings that would load as another type must be quoted.
const IMPLICIT_TAGS = [
    nullCoreTag,
    boolCoreTag,
    intV3Tag,
    floatV3Tag,
    timestampTag,
    mergeTag,
];

function isPrintable(c: number): boolean {
    return (
        (c >= 0x20 && c <= 0x7e) ||
        (c >= 0xa1 && c <= 0xd7ff && c !== 0x2028 && c !== 0x2029) ||
        (c >= 0xe000 && c <= 0xfffd && c !== 0xfeff)
    );
}

const isWhitespace = (c: number) => c === 0x20 || c === 0x09;
const isNsChar = (c: number) =>
    isPrintable(c) && !isWhitespace(c) && c !== 0x0d && c !== 0x0a;
// c-flow-indicator, `:` and `#`, plus the other c-indicators for the first.
const NOT_PLAIN = new Set([..."{}[],:"].map((c) => c.charCodeAt(0)));
const NOT_PLAIN_FIRST = new Set(
    [..."-?:,[]{}#&*!|=>'\"%@`"].map((c) => c.charCodeAt(0)),
);

function isPlainSafe(c: number, prev: number | null): boolean {
    if (!isPrintable(c) || NOT_PLAIN.has(c)) return false;
    return c !== 0x23 || (prev !== null && isNsChar(prev));
}

function isPlainSafeFirst(c: number): boolean {
    return isPrintable(c) && !isWhitespace(c) && !NOT_PLAIN_FIRST.has(c);
}

function v3ScalarStyle(layout: ScalarLayout): void {
    const { node, presenterOptions: options } = layout;
    if (node.tag !== options.schema.defaultScalarTag.tagName) return;
    const string = node.value;
    const allowed = (style: number) =>
        (layout.allowedStylesMask & (1 << style)) !== 0;
    const set = (style: ScalarStyle) => {
        layout.style = allowed(style) ? style : SCALAR_STYLE.DOUBLE_QUOTED;
    };
    if (string.length === 0 || DEPRECATED_BOOLEANS.has(string)) {
        set(SCALAR_STYLE.SINGLE_QUOTED);
        return;
    }
    const singleLineOnly = layout.isKey || layout.flowOnly;
    const width = options.lineWidth;
    const lineWidth =
        width === -1
            ? -1
            : Math.max(Math.min(width, 40), width - layout.shiftOfContent);
    const trackWidth = lineWidth !== -1;
    let plain =
        isPlainSafeFirst(string.charCodeAt(0)) &&
        !isWhitespace(string.charCodeAt(string.length - 1));
    let hasLineBreak = false;
    let hasFoldableLine = false;
    let previousLineBreak = -1;
    let i = 0;
    for (; i < string.length; i++) {
        const c = string.charCodeAt(i);
        if (c === 0x0a && !singleLineOnly) {
            hasLineBreak = true;
            if (trackWidth) {
                hasFoldableLine ||=
                    i - previousLineBreak - 1 > lineWidth &&
                    string[previousLineBreak + 1] !== " ";
                previousLineBreak = i;
            }
        } else if (!isPrintable(c)) {
            set(SCALAR_STYLE.DOUBLE_QUOTED);
            return;
        }
        plain &&= isPlainSafe(c, i > 0 ? string.charCodeAt(i - 1) : null);
    }
    if (!singleLineOnly && trackWidth) {
        hasFoldableLine ||=
            i - previousLineBreak - 1 > lineWidth &&
            string[previousLineBreak + 1] !== " ";
    }
    if (!hasLineBreak && !hasFoldableLine) {
        const ambiguous = IMPLICIT_TAGS.some((tag) => tag.checkPattern(string));
        set(
            plain && !ambiguous
                ? SCALAR_STYLE.PLAIN
                : SCALAR_STYLE.SINGLE_QUOTED,
        );
        return;
    }
    if (options.indent > 9 && /^\n* /.test(string)) {
        set(SCALAR_STYLE.DOUBLE_QUOTED);
        return;
    }
    set(
        hasFoldableLine
            ? SCALAR_STYLE.FOLDED_BLOCK
            : SCALAR_STYLE.LITERAL_BLOCK,
    );
}

const SCALAR_STYLE_RULES = [
    v3ScalarStyle,
    ...Object.values(DEFAULT_SCALAR_STYLE_RULES),
];

/** A markdown file split into its YAML frontmatter and body. */
export interface Frontmatter {
    data: Record<string, unknown>;
    content: string;
}

const FENCE = "---";
const CLOSE = `\n${FENCE}`;

/**
 * Split `markdown` into YAML frontmatter and body.
 *
 * Mirrors the gray-matter parsing hagaki used before (a leading BOM is
 * dropped, an empty block gives `{}`, a missing closing fence makes the rest
 * of the file frontmatter with an empty body), but only a bare `---` fence is
 * accepted: `---js` / `---json` throw instead of picking another engine, so
 * frontmatter is never evaluated as code.
 *
 * @throws when the fence names a language or the YAML is invalid.
 */
export function parseFrontmatter(markdown: string): Frontmatter {
    const str =
        markdown.charCodeAt(0) === 0xfeff ? markdown.slice(1) : markdown;
    // `----` is a thematic break, not a fence.
    if (!str.startsWith(FENCE) || str.charAt(FENCE.length) === "-") {
        return { data: {}, content: str };
    }

    let rest = str.slice(FENCE.length);
    const eol = rest.search(/\r?\n/);
    const language = eol === -1 ? rest : rest.slice(0, eol);
    if (language.trim() !== "") {
        throw new Error(
            `parseFrontmatter: unsupported fence "${FENCE}${language.trim()}", only a "${FENCE}" YAML fence is allowed`,
        );
    }
    rest = rest.slice(language.length);

    const close = rest.indexOf(CLOSE);
    const end = close === -1 ? rest.length : close;
    const block = rest.slice(0, end);
    const isEmpty = block.replace(/^\s*#[^\n]+/gm, "").trim() === "";
    const parsed = isEmpty ? {} : load(block, { schema: SCHEMA });

    let content = close === -1 ? "" : rest.slice(close + CLOSE.length);
    if (content[0] === "\r") content = content.slice(1);
    if (content[0] === "\n") content = content.slice(1);

    return {
        // A scalar or list document carries no fields.
        data:
            typeof parsed === "object" &&
            parsed !== null &&
            !Array.isArray(parsed)
                ? (parsed as Record<string, unknown>)
                : {},
        content,
    };
}

/**
 * Serialize `data` as YAML frontmatter followed by `content`, byte-identical
 * to gray-matter's `matter.stringify` (js-yaml 3 `safeDump` defaults:
 * 2-space indent, 80-column folding). Empty `data` writes no fence; the
 * output always ends with a newline. Unlike gray-matter, `content` is not
 * re-parsed, so a body that starts with `---` is kept as is.
 */
export function stringifyFrontmatter(
    content: string,
    data: Record<string, unknown>,
): string {
    const dumped = dump(data, {
        schema: SCHEMA,
        scalarStyleRules: SCALAR_STYLE_RULES,
    })
        .replace(
            ASTRAL_ALL,
            (c) =>
                `\\U${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(8, "0")}`,
        )
        // js-yaml 5 ends the document after a trailing `|+` block; 3 did not.
        .replace(/\n\.\.\.\n$/, "\n")
        .trim();
    const head = dumped === "{}" ? "" : `${FENCE}\n${dumped}\n${FENCE}\n`;
    return head + (content.endsWith("\n") ? content : `${content}\n`);
}
