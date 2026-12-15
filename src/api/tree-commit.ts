import type { Octokit } from "octokit";
import type { Committer } from "../auth/index.js";

export interface CommitFile {
    /**
     * Repository path, e.g. `content/article/<uuid>/index.mdx` or
     * `content/article/<uuid>/assets/<imageId>.avif`.
     */
    path: string;
    /**
     * File body. Binary content (images) can be passed as bytes or a `Blob` —
     * e.g. a `File` taken straight from a request's `FormData` — or as a
     * base64 string with `encoding: "base64"` when it arrived in a JSON
     * payload.
     */
    content: ArrayBuffer | Uint8Array | Blob | string;
    /**
     * How a string `content` is interpreted: `"utf-8"` text (default) or
     * already-encoded `"base64"` bytes. Ignored for non-string content.
     */
    encoding?: "utf-8" | "base64";
}

export interface CommitFilesInput {
    files?: CommitFile[];
    /**
     * Repository paths to remove in the same commit. Each path is recorded as
     * a null-sha entry in the new tree, which tells GitHub to drop it.
     */
    deletePaths?: string[];
    committer?: Committer;
    commitMessage: string;
    /**
     * Optimistic-concurrency check: refuse the commit with a
     * {@link SaveConflictError} unless `path` has blob sha `sha` at the branch
     * head this commit builds on. If the branch moves before the ref update,
     * the update fails and is reported as a conflict when `path` changed.
     */
    expected?: { path: string; sha: string };
}

/**
 * Thrown when a save's expected blob sha no longer matches the repository —
 * someone else committed the file since it was loaded.
 */
export class SaveConflictError extends Error {
    override name = "SaveConflictError";

    constructor(
        readonly path: string,
        readonly expectedSha: string,
        /**
         * Blob sha found at the head; `null` when the file is gone or the
         * contents API did not say (it only answers 409).
         */
        readonly actualSha: string | null,
    ) {
        super(
            `${path} changed since it was loaded (expected blob ${expectedSha})`,
        );
    }
}

export interface CommitFilesResult {
    commitSha: string;
    commitUrl: string;
    /** Added or updated paths. */
    paths: string[];
    /** Paths removed in this commit, if any. */
    deletedPaths: string[];
    /** Blob sha of each entry of {@link paths}, in the same order. */
    blobShas: string[];
}

export interface CommitFilesDeps {
    octokit: Octokit;
    owner: string;
    repo: string;
    branch: string;
}

/** Base64-encode bytes. Works in browsers, Workers and Node. */
export function bytesToBase64(bytes: Uint8Array): string {
    if (typeof Buffer !== "undefined") {
        return Buffer.from(bytes).toString("base64");
    }
    let bin = "";
    for (const b of bytes) bin += String.fromCharCode(b);
    return btoa(bin);
}

/** Decode base64 into bytes. Throws on malformed input. */
export function base64ToBytes(base64: string): Uint8Array {
    return Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
}

async function toBase64(file: CommitFile): Promise<string> {
    const { content } = file;
    if (typeof content === "string") {
        return file.encoding === "base64"
            ? content
            : bytesToBase64(new TextEncoder().encode(content));
    }
    if (content instanceof Uint8Array) return bytesToBase64(content);
    if (content instanceof ArrayBuffer) {
        return bytesToBase64(new Uint8Array(content));
    }
    return bytesToBase64(new Uint8Array(await content.arrayBuffer()));
}

/**
 * Commit multiple files as a single commit on the configured branch via the
 * GitHub Git Data API (blobs → tree → commit → updateRef). Use this when you
 * want atomicity (e.g. a markdown post + the images it references, or a post
 * update + the images it no longer references).
 */
export async function commitFiles(
    deps: CommitFilesDeps,
    input: CommitFilesInput,
): Promise<CommitFilesResult> {
    const { octokit, owner, repo, branch } = deps;
    const files = input.files ?? [];
    const deletePaths = dedupe(input.deletePaths ?? []);
    if (files.length === 0 && deletePaths.length === 0) {
        throw new Error(
            "commitFiles: at least one file or deletePath is required",
        );
    }

    const { data: refData } = await octokit.rest.git.getRef({
        owner,
        repo,
        ref: `heads/${branch}`,
    });
    const baseCommitSha = refData.object.sha;
    if (input.expected) {
        const { path, sha } = input.expected;
        const actual = await blobShaAt(deps, path, baseCommitSha);
        if (actual !== sha) throw new SaveConflictError(path, sha, actual);
    }

    const { data: baseCommit } = await octokit.rest.git.getCommit({
        owner,
        repo,
        commit_sha: baseCommitSha,
    });
    const baseTreeSha = baseCommit.tree.sha;

    const blobs = await Promise.all(
        files.map(async (file) => {
            const { data } = await octokit.rest.git.createBlob({
                owner,
                repo,
                content: await toBase64(file),
                encoding: "base64",
            });
            return { path: file.path, sha: data.sha };
        }),
    );

    // GitHub's createTree treats a tree entry with `sha: null` as "delete this
    // path from the resulting tree". We cast because Octokit's generated type
    // wants `string` but the underlying API documents `null` as the delete
    // sentinel.
    const deleteEntries = deletePaths.map((path) => ({
        path,
        mode: "100644" as const,
        type: "blob" as const,
        sha: null as unknown as string,
    }));

    const { data: tree } = await octokit.rest.git.createTree({
        owner,
        repo,
        base_tree: baseTreeSha,
        tree: [
            ...blobs.map((b) => ({
                path: b.path,
                mode: "100644" as const,
                type: "blob" as const,
                sha: b.sha,
            })),
            ...deleteEntries,
        ],
    });

    const committer = input.committer;
    const { data: commit } = await octokit.rest.git.createCommit({
        owner,
        repo,
        message: input.commitMessage,
        tree: tree.sha,
        parents: [baseCommitSha],
        ...(committer && { committer, author: committer }),
    });

    try {
        await octokit.rest.git.updateRef({
            owner,
            repo,
            ref: `heads/${branch}`,
            sha: commit.sha,
        });
    } catch (e) {
        // The branch moved after the check: report a conflict if the move
        // touched the expected file, otherwise the original error.
        if (input.expected) {
            const { path, sha } = input.expected;
            const { data: head } = await octokit.rest.git.getRef({
                owner,
                repo,
                ref: `heads/${branch}`,
            });
            const actual = await blobShaAt(deps, path, head.object.sha);
            if (actual !== sha) throw new SaveConflictError(path, sha, actual);
        }
        throw e;
    }

    return {
        commitSha: commit.sha,
        commitUrl: commit.html_url,
        paths: files.map((f) => f.path),
        deletedPaths: deletePaths,
        blobShas: blobs.map((b) => b.sha),
    };
}

/** Blob sha of `path` at commit `ref`, or `null` when it does not exist. */
async function blobShaAt(
    deps: CommitFilesDeps,
    path: string,
    ref: string,
): Promise<string | null> {
    try {
        const { data } = await deps.octokit.rest.repos.getContent({
            owner: deps.owner,
            repo: deps.repo,
            path,
            ref,
        });
        return !Array.isArray(data) && "sha" in data ? data.sha : null;
    } catch (e) {
        if ((e as { status?: number } | null)?.status === 404) return null;
        throw e;
    }
}

function dedupe(values: string[]): string[] {
    return Array.from(new Set(values));
}
