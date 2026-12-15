import { execFileSync } from "node:child_process";
import { promises as fs } from "node:fs";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { loadGitHistory } from "./git-history.js";

/**
 * A repo whose content dir is `content/`, with merges that make the
 * per-article simplification differ from the posts-dir-wide one.
 */
async function repoWithMerges() {
    const root = await fs.mkdtemp(path.join(tmpdir(), "hagaki-git-"));
    const content = path.join(root, "content");
    // One timestamp for every commit, so git's walk order is all ties.
    const date = "1700000000 +0900";
    const git = (...args: string[]) => {
        return execFileSync("git", args, {
            cwd: root,
            encoding: "utf-8",
            env: {
                ...process.env,
                GIT_AUTHOR_NAME: "alice (u1)",
                GIT_AUTHOR_EMAIL: "a@example.com",
                GIT_COMMITTER_NAME: "alice (u1)",
                GIT_COMMITTER_EMAIL: "a@example.com",
                GIT_AUTHOR_DATE: date,
                GIT_COMMITTER_DATE: date,
            },
        });
    };
    const write = async (file: string, body: string) => {
        const p = path.join(content, "article", file);
        await fs.mkdir(path.dirname(p), { recursive: true });
        await fs.writeFile(p, body);
    };
    const commit = async (files: Record<string, string>) => {
        for (const [file, body] of Object.entries(files)) {
            await write(file, body);
        }
        git("add", "-A");
        git("commit", "-q", "-m", "c");
    };

    git("init", "-q", "-b", "main");
    await commit({ "a/index.mdx": "a0", "b/index.mdx": "b0", "c/x": "c0" });
    await commit({ "a/index.mdx": "a1", "d/index.mdx": "d0" });

    // Side edits a, main edits b: the merge is TREESAME to a different
    // parent per article, so each article walks a different side.
    git("switch", "-q", "-c", "side");
    await commit({ "a/index.mdx": "a2", "c/x": "c-side" });
    git("switch", "-q", "main");
    await commit({ "b/index.mdx": "b1", "c/x": "c-main" });
    git("merge", "-q", "--no-ff", "-X", "ours", "-m", "m1", "side");

    // Both sides edit d and the merge resolves to new content: listed.
    git("switch", "-q", "side");
    await commit({ "d/index.mdx": "d-side" });
    git("switch", "-q", "main");
    await commit({ "d/index.mdx": "d-main" });
    git("merge", "-q", "--no-ff", "-X", "ours", "-m", "m2", "side");
    await write("d/index.mdx", "d-evil");
    git("add", "-A");
    git("commit", "-q", "--amend", "--no-edit");

    // A move touches both the old and the new article directory.
    await fs.mkdir(path.join(content, "article", "e"));
    await fs.rename(
        path.join(content, "article", "b", "index.mdx"),
        path.join(content, "article", "e", "index.mdx"),
    );
    git("add", "-A");
    git("commit", "-q", "-m", "move");
    return { content, git };
}

describe("loadGitHistory", () => {
    it("lists exactly what per-article git log lists", async () => {
        const { content, git } = await repoWithMerges();
        const history = await loadGitHistory(content, "article");
        for (const dir of ["a", "b", "c", "d", "e", "missing"]) {
            const expected = git(
                "log",
                "--format=%H",
                "--",
                `content/article/${dir}`,
            )
                .split("\n")
                .filter(Boolean)
                .reverse();
            const actual = history(dir).map((e) => e.commit);
            expect(actual, dir).toEqual(expected);
        }
        expect(history("a")[0]).toMatchObject({ source: "git", userId: "u1" });
    });

    it("ignores log.showSignature on signed commits", async () => {
        const root = await fs.mkdtemp(path.join(tmpdir(), "hagaki-sig-"));
        const key = path.join(root, "key");
        execFileSync("ssh-keygen", [
            "-q",
            "-t",
            "ed25519",
            "-N",
            "",
            "-f",
            key,
        ]);
        const repo = path.join(root, "repo");
        await fs.mkdir(path.join(repo, "article", "a"), { recursive: true });
        await fs.writeFile(path.join(repo, "article", "a", "index.mdx"), "a");
        const git = (...args: string[]) =>
            execFileSync("git", args, { cwd: repo, encoding: "utf-8" });
        git("init", "-q");
        git("add", "-A");
        git(
            ...["-c", "user.name=alice (u1)", "-c", "user.email=a@example.com"],
            ...["-c", "gpg.format=ssh", "-c", `user.signingkey=${key}`],
            ...["commit", "-q", "-S", "-m", "c"],
        );
        const env = {
            GIT_CONFIG_COUNT: "1",
            GIT_CONFIG_KEY_0: "log.showSignature",
            GIT_CONFIG_VALUE_0: "true",
        };
        Object.assign(process.env, env);
        try {
            const history = await loadGitHistory(repo, "article");
            expect(history("a").map((e) => e.commit)).toEqual([
                git("rev-parse", "HEAD").trim(),
            ]);
        } finally {
            for (const k of Object.keys(env)) delete process.env[k];
        }
    });

    it("returns empty histories outside a git checkout", async () => {
        const dir = await fs.mkdtemp(path.join(tmpdir(), "hagaki-nogit-"));
        const history = await loadGitHistory(dir, "article");
        expect(history("a")).toEqual([]);
    });
});
