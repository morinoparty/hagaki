import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { toIsoDate } from "../api/content.js";
import type { HistoryEntry } from "../api/types.js";
import { userIdFromCommitterName } from "../auth/index.js";

const execFileAsync = promisify(execFile);

// The whole history goes through one pipe, so execFile's 1 MiB default
// would overflow (and silently drop every history) on a large repo.
const maxBuffer = 1024 ** 3;

interface Commit {
    id: string;
    parents: string[];
    /** Committer date (unix seconds), which orders git's default walk. */
    time: number;
    entry: HistoryEntry;
    /**
     * Article directories that differ from each parent, in parent order;
     * a root commit has one set, against the empty tree.
     */
    changed: Set<string>[];
}

/**
 * The commits `git log -- <postsDir>/<articleDirName>` would list, newest
 * first, replayed from the shared commit graph. It follows git's default
 * history simplification: a commit is TREESAME to a parent when the article
 * did not change between them; a commit TREESAME to some parent is hidden
 * and only the first such parent is walked, otherwise it is listed and every
 * parent is walked.
 */
function walkArticle(
    commits: Map<string, Commit>,
    head: Commit,
    articleDirName: string,
): Commit[] {
    const listed: Commit[] = [];
    // Newest committer date first, ties in insertion order — git's
    // `commit_list_insert_by_date`.
    const queue = [head];
    const seen = new Set([head.id]);
    for (let commit = queue.shift(); commit; commit = queue.shift()) {
        const same = commit.changed.findIndex((c) => !c.has(articleDirName));
        if (same === -1) listed.push(commit);
        const next =
            same === -1 ? commit.parents : commit.parents.slice(same, same + 1);
        for (const id of next) {
            const parent = commits.get(id);
            if (!parent || seen.has(id)) continue;
            seen.add(id);
            const at = queue.findIndex((c) => c.time < parent.time);
            queue.splice(at === -1 ? queue.length : at, 0, parent);
        }
    }
    return listed;
}

/**
 * Load the git history of every article under `<contentDir>/<postsDir>` with
 * two git processes, instead of one full-history `git log` per article.
 * The returned lookup gives the commits that touched an article directory,
 * oldest first — exactly what `git log -- <postsDir>/<dir>` lists (the name
 * is matched literally, not as a pathspec glob). The user
 * id is recovered from the committer-name convention `"name (<id>)"`
 * (`makeCommitter`'s default format). Requires a full clone — in Actions,
 * check out with `fetch-depth: 0`. Outside a git checkout (or without git)
 * every article gets an empty history.
 */
export async function loadGitHistory(
    contentDir: string,
    postsDir: string,
): Promise<(articleDirName: string) => HistoryEntry[]> {
    const commits = new Map<string, Commit>();
    try {
        const { stdout } = await execFileAsync(
            "git",
            [
                "log",
                // `log.showSignature` would mix signature lines into stdout.
                "--no-show-signature",
                "--format=%H%x09%P%x09%ct%x09%aI%x09%an",
            ],
            { cwd: contentDir, maxBuffer },
        );
        for (const line of stdout.split("\n")) {
            if (!line) continue;
            const [id = "", parents = "", time, rawDate, name] =
                line.split("\t");
            commits.set(id, {
                id,
                parents: parents.split(" ").filter(Boolean),
                time: Number(time),
                entry: {
                    date: toIsoDate(rawDate) ?? "",
                    userId: userIdFromCommitterName(name ?? ""),
                    source: "git",
                    commit: id,
                },
                changed: [],
            });
        }

        // One diff per (commit, parent) pair, limited to the posts
        // directory. `--always` prints a header for every pair, even an
        // empty one, so headers line up with the input; `-z` keeps paths
        // unquoted.
        const pairs = [...commits.values()].flatMap((c) =>
            c.parents.length === 0
                ? [{ commit: c, input: c.id }]
                : c.parents.map((p) => ({ commit: c, input: `${c.id} ${p}` })),
        );
        const diff = execFileAsync(
            "git",
            [
                "diff-tree",
                "--stdin",
                "--root",
                "--always",
                "-r",
                "-z",
                "--name-only",
                "--no-renames",
                "--relative",
                "--",
                postsDir,
            ],
            { cwd: contentDir, maxBuffer },
        );
        // An early exit of git surfaces as the rejection of `diff`; without
        // this handler the EPIPE on stdin would crash the process instead.
        diff.child.stdin?.on("error", () => {});
        diff.child.stdin?.end(pairs.map((p) => `${p.input}\n`).join(""));
        const prefix = `${postsDir}/`;
        let index = -1;
        let changed: Set<string> | undefined;
        for (const token of (await diff).stdout.split("\0")) {
            const pair = pairs[index + 1];
            if (pair && token === pair.commit.id) {
                index += 1;
                changed = new Set();
                pair.commit.changed.push(changed);
            } else if (token.startsWith(prefix)) {
                changed?.add(token.slice(prefix.length).split("/")[0] ?? "");
            }
        }
    } catch {
        // Not a git checkout (or git unavailable) — imported history only.
        return () => [];
    }

    const head = commits.values().next().value;
    return (articleDirName) => {
        if (!head) return [];
        return walkArticle(commits, head, articleDirName)
            .map((c) => c.entry)
            .filter((e) => e.date)
            .reverse();
    };
}
