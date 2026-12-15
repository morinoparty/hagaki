import type { Octokit } from "octokit";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { createHagakiClient } from "./client.js";
import { type CheckRun, commitState, getCommitStatus } from "./commits.js";
import { waitForPostOnCdn } from "./content.js";
import { pollUntil } from "./poll.js";

afterEach(() => {
    vi.useRealTimers();
});

function run(
    name: string,
    status: string,
    conclusion: string | null,
): CheckRun {
    return { id: 1, name, status, conclusion, htmlUrl: null };
}

/** Octokit stub answering check-runs with each list in turn. */
function octokit(...lists: CheckRun[][]) {
    const calls = { count: 0 };
    const stub = {
        request: async () => {
            const runs = lists[Math.min(calls.count++, lists.length - 1)];
            return {
                data: {
                    check_runs: (runs ?? []).map((r) => ({
                        ...r,
                        html_url: r.htmlUrl,
                    })),
                },
            };
        },
    } as unknown as Octokit;
    return { calls, deps: { octokit: stub, owner: "o", repo: "r" } };
}

describe("commitState", () => {
    it("is pending without runs or with an unfinished run", () => {
        expect(commitState([])).toBe("pending");
        expect(
            commitState([
                run("a", "completed", "success"),
                run("b", "in_progress", null),
            ]),
        ).toBe("pending");
    });

    it("fails when any completed run did not succeed", () => {
        expect(
            commitState([
                run("a", "completed", "skipped"),
                run("b", "completed", "failure"),
            ]),
        ).toBe("failure");
        expect(commitState([run("a", "completed", "neutral")])).toBe("success");
    });
});

describe("getCommitStatus", () => {
    it("computes the state from the filtered runs only", async () => {
        const { deps } = octokit([
            run("Workers Builds: wiki", "completed", "success"),
            run("lint", "completed", "failure"),
        ]);
        const status = await getCommitStatus(deps, "abc", {
            filter: (r) => r.name.startsWith("Workers Builds:"),
        });
        expect(status.state).toBe("success");
        expect(status.checkRuns.map((r) => r.name)).toEqual([
            "Workers Builds: wiki",
        ]);
    });
});

describe("pollUntil", () => {
    it("refetches until the status leaves pending", async () => {
        vi.useFakeTimers();
        const { calls, deps } = octokit(
            [],
            [run("ci", "in_progress", null)],
            [run("ci", "completed", "success")],
        );
        const promise = pollUntil(
            () => getCommitStatus(deps, "abc"),
            (s) => s.state !== "pending",
            { intervalMs: 1000 },
        );
        await vi.advanceTimersByTimeAsync(2000);
        expect((await promise).state).toBe("success");
        expect(calls.count).toBe(3);
    });

    it("resolves with the last value on timeout", async () => {
        vi.useFakeTimers();
        const promise = pollUntil(
            async () => "pending",
            () => false,
            { intervalMs: 1000, timeoutMs: 2500 },
        );
        await vi.advanceTimersByTimeAsync(3000);
        expect(await promise).toBe("pending");
    });

    it("rejects with the abort reason", async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        const promise = pollUntil(
            async () => 0,
            () => false,
            { signal: controller.signal },
        );
        const assertion = expect(promise).rejects.toThrow("stop");
        await vi.advanceTimersByTimeAsync(100);
        controller.abort(new Error("stop"));
        await assertion;
    });

    it("aborts an attempt in flight, even one that ignores the signal", async () => {
        vi.useFakeTimers();
        const controller = new AbortController();
        const signals: AbortSignal[] = [];
        const promise = pollUntil(
            (signal) => {
                signals.push(signal);
                return new Promise<number>(() => {});
            },
            () => true,
            { signal: controller.signal },
        );
        const assertion = expect(promise).rejects.toThrow("stop");
        controller.abort(new Error("stop"));
        await assertion;
        expect(signals[0]?.aborted).toBe(true);
    });

    it("times out an attempt in flight", async () => {
        vi.useFakeTimers();
        let calls = 0;
        const promise = pollUntil(
            () => (++calls === 1 ? Promise.resolve(0) : new Promise(() => {})),
            () => false,
            { intervalMs: 1000, timeoutMs: 5000 },
        );
        await vi.advanceTimersByTimeAsync(5000);
        expect(await promise).toBe(0);
        expect(calls).toBe(2);
    });

    it("rejects invalid timing", async () => {
        await expect(
            pollUntil(
                async () => 0,
                () => false,
                { intervalMs: Number.NaN },
            ),
        ).rejects.toThrow(RangeError);
        await expect(
            pollUntil(
                async () => 0,
                () => false,
                { intervalMs: 0 },
            ),
        ).rejects.toThrow(RangeError);
    });
});

describe("waitForPostOnCdn", () => {
    it("waits until article.json lists the uuid", async () => {
        vi.useFakeTimers();
        const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
        const manifests = [[], [{ uuid }]];
        const urls: string[] = [];
        const fetchImpl = (async (url: string) => {
            urls.push(url);
            return Response.json(manifests[Math.min(urls.length - 1, 1)]);
        }) as typeof fetch;
        const promise = waitForPostOnCdn(
            { config: { cdnBaseUrl: "https://cdn.test" }, fetchImpl },
            uuid.toUpperCase(),
            { intervalMs: 1000 },
        );
        await vi.advanceTimersByTimeAsync(1000);
        expect(await promise).toBe(true);
        expect(urls).toEqual([
            "https://cdn.test/article.json",
            "https://cdn.test/article.json",
        ]);
    });
});

describe("posts.waitForDeploy", () => {
    it("polls the configured posts manifest", async () => {
        const uuid = "0f8fad5b-d9cb-469f-a165-70867728950e";
        const urls: string[] = [];
        const fetchImpl = (async (url: string) => {
            urls.push(url);
            return url.endsWith("/posts.json")
                ? Response.json([{ uuid }])
                : new Response(null, { status: 404 });
        }) as typeof fetch;
        const client = createHagakiClient({
            github: { owner: "o", repo: "r", auth: "t" },
            content: { cdnBaseUrl: "https://cdn.test" },
            layout: { postsManifest: "posts.json" },
            fetch: fetchImpl,
        });
        expect(await client.posts.waitForDeploy(uuid)).toBe(true);
        expect(urls).toEqual(["https://cdn.test/posts.json"]);
    });
});
