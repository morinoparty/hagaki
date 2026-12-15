import type { Octokit } from "octokit";
import type { CommitWithChecks } from "./types.js";

export interface CommitsDeps {
    octokit: Octokit;
    owner: string;
    repo: string;
}

export async function getCommitWithChecks(
    deps: CommitsDeps,
    commitSha: string,
): Promise<CommitWithChecks> {
    const { octokit, owner, repo } = deps;
    const commit = await octokit.request(
        "GET /repos/{owner}/{repo}/commits/{ref}",
        { owner, repo, ref: commitSha },
    );
    const checks = await octokit.request(
        "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
        { owner, repo, ref: commitSha },
    );
    return { commit: commit.data, checks: checks.data };
}

/** One GitHub check run of a commit. */
export interface CheckRun {
    id: number;
    /** e.g. `Workers Builds: wiki-content`. */
    name: string;
    /** `queued`, `in_progress`, `completed`, ... */
    status: string;
    /** Set once `status` is `completed` (`success`, `failure`, ...). */
    conclusion: string | null;
    /** Page of the run on GitHub. */
    htmlUrl: string | null;
}

/**
 * Combined state of check runs: `pending` while any run is not completed —
 * or when there is no run yet, since CI registers its runs a little after the
 * push — then `failure` if any run did not end in `success`, `neutral` or
 * `skipped`, else `success`.
 */
export type CommitState = "pending" | "success" | "failure";

/** Check runs of one commit and their combined state. */
export interface CommitStatus {
    sha: string;
    state: CommitState;
    /** The runs `state` was computed from (after `filter`). */
    checkRuns: CheckRun[];
}

/** Options of `commits.status` / `commits.waitForStatus`. */
export interface CommitStatusOptions {
    /**
     * Keep only the matching runs, e.g.
     * `(run) => run.name.startsWith("Workers Builds:")`.
     */
    filter?: (run: CheckRun) => boolean;
    /** Cancels the GitHub request. */
    signal?: AbortSignal;
}

const OK_CONCLUSIONS = new Set(["success", "neutral", "skipped"]);

/** See {@link CommitState}. */
export function commitState(runs: CheckRun[]): CommitState {
    if (runs.length === 0) return "pending";
    if (runs.some((r) => r.status !== "completed")) return "pending";
    return runs.every((r) => OK_CONCLUSIONS.has(r.conclusion ?? ""))
        ? "success"
        : "failure";
}

/** Check runs of a commit and their combined {@link CommitState}. */
export async function getCommitStatus(
    deps: CommitsDeps,
    sha: string,
    options?: CommitStatusOptions,
): Promise<CommitStatus> {
    const { octokit, owner, repo } = deps;
    // shortcut: reads the first 100 runs only; paginate if a commit ever
    // gets more.
    const res = await octokit.request(
        "GET /repos/{owner}/{repo}/commits/{ref}/check-runs",
        {
            owner,
            repo,
            ref: sha,
            per_page: 100,
            request: { signal: options?.signal },
        },
    );
    const runs: CheckRun[] = res.data.check_runs.map((r) => ({
        id: Number(r.id),
        name: r.name,
        status: r.status,
        conclusion: r.conclusion,
        htmlUrl: r.html_url,
    }));
    const checkRuns = options?.filter ? runs.filter(options.filter) : runs;
    return { sha, state: commitState(checkRuns), checkRuns };
}
