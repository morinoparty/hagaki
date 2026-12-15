import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import * as path from "node:path";
import { promisify } from "node:util";
import {
    parseOptionValues,
    parseThumbnail,
    toIsoDate,
} from "../api/content.js";
import { summarizeEditors } from "../api/editors.js";
import { parseFrontmatter } from "../api/frontmatter.js";
import { type ContentLayout, resolveContentLayout } from "../api/layout.js";
import { toUrlSlug } from "../api/slug.js";
import type {
    ArticleInfo,
    ArticleSummary,
    HistoryEntry,
} from "../api/types.js";
import { userIdFromCommitterName } from "../auth/index.js";

const execFileAsync = promisify(execFile);

async function ensureDir(dir: string) {
    await fs.mkdir(dir, { recursive: true });
}

async function writeJson(filePath: string, value: unknown) {
    await fs.writeFile(filePath, `${JSON.stringify(value, null, 2)}\n`);
}

/**
 * Frontmatter `modified` — the edit history imported from the pre-git system.
 * Git commits are the primary history; these entries only cover what happened
 * before the migration.
 */
function importedHistory(data: Record<string, unknown>): HistoryEntry[] {
    const modified = data.modified;
    if (!Array.isArray(modified)) return [];
    const entries: HistoryEntry[] = [];
    for (const raw of modified) {
        if (typeof raw !== "object" || raw === null) continue;
        const entry = raw as { date?: unknown; userId?: unknown };
        const date = toIsoDate(entry.date);
        if (!date) continue;
        entries.push({
            date,
            userId: typeof entry.userId === "string" ? entry.userId : null,
            source: "imported",
        });
    }
    return entries;
}

/**
 * Commits that touched the article directory, oldest first. The user id
 * is recovered from the committer-name convention `"name (<id>)"`
 * (`makeCommitter`'s default format). Requires a full clone — in Actions,
 * check out with `fetch-depth: 0`.
 */
async function gitHistory(
    contentDir: string,
    postsDir: string,
    articleDirName: string,
): Promise<HistoryEntry[]> {
    try {
        const { stdout } = await execFileAsync(
            "git",
            [
                "log",
                "--format=%H%x09%aI%x09%an",
                "--",
                path.join(postsDir, articleDirName),
            ],
            { cwd: contentDir },
        );
        return stdout
            .trim()
            .split("\n")
            .filter(Boolean)
            .map((line) => {
                const [commit, rawDate, name] = line.split("\t");
                return {
                    date: toIsoDate(rawDate) ?? "",
                    userId: userIdFromCommitterName(name ?? ""),
                    source: "git" as const,
                    commit,
                };
            })
            .filter((e) => e.date)
            .reverse();
    } catch {
        // Not a git checkout (or git unavailable) — imported history only.
        return [];
    }
}

/**
 * Scan `<contentDir>/article/<uuid>/index.mdx` (names from `layout`) and
 * emit:
 *   - `article/<uuid>/info.json` — per-article metadata with the merged
 *     history (frontmatter `modified` + git commits) baked in
 *   - `article.json`  — manifest of every article (info minus `history`, plus
 *     `editors` folded out of it)
 *   - `slug-index.json` — slug → uuid map, so `getPostBySlug` can resolve a
 *     slug without scanning the manifest
 *
 * Draft posts (`draft: true`) still get an `info.json` — so publishing later
 * only changes the manifests — but stay out of `article.json` and
 * `slug-index.json`; the content worker blocks their `article/<uuid>/` files.
 */
async function generateArticleLists(contentDir: string, layout: ContentLayout) {
    const { postFile } = layout;
    const articleDir = path.join(contentDir, layout.postsDir);
    await ensureDir(articleDir);
    const entries = await fs.readdir(articleDir, { withFileTypes: true });
    const manifest: ArticleSummary[] = [];
    const slugIndex: Record<string, string> = {};
    let drafts = 0;
    for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const indexPath = path.join(articleDir, entry.name, postFile);
        let raw: string;
        try {
            raw = await fs.readFile(indexPath, "utf-8");
        } catch {
            console.warn(`skip ${entry.name}: missing ${postFile}`);
            continue;
        }
        const { data } = parseFrontmatter(raw);
        if (!data.uuid) {
            console.warn(`uuid missing in ${entry.name}/${postFile}`);
        } else if (String(data.uuid) !== entry.name) {
            // The worker and getPostByUuid serve `article/<dir>/`, so the
            // directory name is the uuid that counts; the frontmatter value
            // is only reported, never trusted for the manifests.
            console.warn(
                `uuid mismatch in ${entry.name}/${postFile}: frontmatter uuid "${data.uuid}" differs from its directory name; using the directory name`,
            );
        }
        if (!data.slug) {
            console.warn(`slug missing in ${entry.name}/${postFile}`);
        }

        const history = [
            ...importedHistory(data),
            ...(await gitHistory(contentDir, layout.postsDir, entry.name)),
        ].sort((a, b) => a.date.localeCompare(b.date));

        // Bake the post's option values in too: without them a listing built
        // from `article.json` can't filter on what a category declared.
        const option = parseOptionValues(data.option);

        const info: ArticleInfo = {
            title: (data.title as string | undefined) ?? "",
            slug: toUrlSlug((data.slug as string | undefined) ?? entry.name),
            // Always the directory name, so slug-index and article.json point
            // at the directory the worker actually serves.
            uuid: entry.name,
            // Passed through only when the frontmatter has the key, so a
            // blog without categories gets none and `''` stays `''`.
            ...(data.category != null
                ? { category: data.category as string }
                : {}),
            ...(data.description != null
                ? { description: data.description as string }
                : {}),
            thumbnail: parseThumbnail(data.thumbnail),
            ...(option ? { option } : {}),
            created: history[0]?.date ?? null,
            updated: history[history.length - 1]?.date ?? null,
            history,
        };

        await writeJson(path.join(articleDir, entry.name, "info.json"), info);

        if (data.draft === true) {
            drafts += 1;
            continue;
        }
        const existing = slugIndex[info.slug];
        if (existing) {
            throw new Error(
                `duplicate slug "${info.slug}": ${existing} and ${info.uuid}`,
            );
        }
        const { history: _history, ...summary } = info;
        manifest.push({ ...summary, editors: summarizeEditors(history) });
        slugIndex[info.slug] = info.uuid;
    }
    await writeJson(path.join(contentDir, layout.postsManifest), manifest);
    await writeJson(path.join(contentDir, layout.slugIndex), slugIndex);
    console.info(
        `${layout.postsManifest}: ${manifest.length} posts${drafts > 0 ? ` (${drafts} drafts excluded)` : ""}`,
    );
}

/**
 * Concatenate `categories/*.json` into `categories.json`. Content without
 * categories (no directory, or no `.json` in it) gets no manifest at all,
 * and a stale one from an earlier run is removed; `categories.list()` reads
 * the resulting 404 as `[]`.
 */
async function generateCategoriesList(
    contentDir: string,
    manifestName: string,
) {
    const categoriesDir = path.join(contentDir, "categories");
    const files = await fs.readdir(categoriesDir).catch((e: unknown) => {
        if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
        throw e;
    });
    const categories: Array<Record<string, unknown>> = [];
    for (const file of files) {
        if (!file.endsWith(".json")) continue;
        const raw = await fs.readFile(path.join(categoriesDir, file), "utf-8");
        categories.push(JSON.parse(raw));
    }
    if (categories.length === 0) {
        await fs.rm(path.join(contentDir, manifestName), { force: true });
        console.info(`${manifestName}: skipped (no categories)`);
        return;
    }
    await writeJson(path.join(contentDir, manifestName), categories);
    console.info(`${manifestName}: ${categories.length} categories`);
}

/**
 * Generate every manifest for a hagaki content directory, with the names
 * from `layout` (defaults: {@link ContentLayout}). Throws when `contentDir`
 * is not an existing directory, so a mistyped `--content-dir` fails instead
 * of producing empty manifests.
 */
export async function generateManifests(
    contentDir: string,
    layout?: Partial<ContentLayout>,
) {
    const resolved = resolveContentLayout(layout);
    const stat = await fs.stat(contentDir).catch(() => null);
    if (!stat?.isDirectory()) {
        throw new Error(`content directory not found: ${contentDir}`);
    }
    await generateArticleLists(contentDir, resolved);
    await generateCategoriesList(contentDir, resolved.categoriesManifest);
}
