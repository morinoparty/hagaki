/**
 * Splits text into index terms. Use the same function to tokenize the
 * documents and the search query, or queries won't match.
 */
export type Tokenizer = (text: string) => string[];

// One run per character class: CJK scripts are split apart from each other
// (kanji / hiragana / katakana boundaries roughly follow word boundaries in
// Japanese), everything else is a letters-and-digits word. The word class
// excludes CJK so `GitHubの` splits into `github` + `の`.
const RUN =
    /\p{Script=Han}+|\p{Script=Hiragana}+|[\p{Script=Katakana}ー]+|(?:(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー])[\p{L}\p{N}])+/gu;
const CJK = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}ー]/u;

/**
 * Built-in tokenizer: NFKC-normalized and lowercased, split into runs by
 * character class. Latin / digit runs are kept as words; Japanese (CJK)
 * runs are cut into overlapping bigrams (a one-character run stays as is),
 * so two-character-or-longer substrings of a run match without a
 * dictionary; a one-character query only matches a one-character run
 * (`猫` does not find `子猫`). Punctuation and
 * whitespace separate terms and are dropped.
 *
 * Pass your own {@link Tokenizer} (e.g. a TinySegmenter or kuromoji
 * wrapper) where better segmentation is worth a dictionary.
 */
export function tokenize(text: string): string[] {
    const terms: string[] = [];
    for (const [run] of text.normalize("NFKC").toLowerCase().matchAll(RUN)) {
        if (!CJK.test(run)) {
            terms.push(run);
            continue;
        }
        const chars = [...run];
        if (chars.length === 1) terms.push(run);
        for (let i = 0; i + 1 < chars.length; i++) {
            terms.push(`${chars[i]}${chars[i + 1]}`);
        }
    }
    return terms;
}
