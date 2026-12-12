// js-yaml 3 on purpose: it is what gray-matter used, and js-yaml 4 dumps
// emoji, `#` and `0o` strings differently (see __golden__/frontmatter.json).
// Default import: js-yaml 3 is CommonJS, so Node ESM sees no named exports.
import yaml from "js-yaml";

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
    const parsed = isEmpty ? {} : yaml.safeLoad(block);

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
    const dumped = yaml.safeDump(data).trim();
    const head = dumped === "{}" ? "" : `${FENCE}\n${dumped}\n${FENCE}\n`;
    return head + (content.endsWith("\n") ? content : `${content}\n`);
}
