/** Timing of {@link pollUntil}. */
export interface PollOptions {
    /** Delay between attempts in ms. Default 5000. */
    intervalMs?: number;
    /**
     * Stop after this many ms and resolve with the last value, even if it is
     * not done yet. Default 600000 (10 minutes).
     */
    timeoutMs?: number;
    /** Abort the wait; the promise rejects with `signal.reason`. */
    signal?: AbortSignal;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        signal?.throwIfAborted();
        const onAbort = () => {
            clearTimeout(timer);
            reject(signal?.reason);
        };
        const timer = setTimeout(() => {
            signal?.removeEventListener("abort", onAbort);
            resolve();
        }, ms);
        signal?.addEventListener("abort", onAbort, { once: true });
    });
}

/**
 * Call `load` until `done` accepts its value, waiting `intervalMs` between
 * calls. Resolves with the accepted value, or with the last value once
 * `timeoutMs` has passed. Errors from `load` are not retried.
 */
export async function pollUntil<T>(
    load: () => Promise<T>,
    done: (value: T) => boolean,
    options: PollOptions = {},
): Promise<T> {
    const { intervalMs = 5000, timeoutMs = 600_000, signal } = options;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        signal?.throwIfAborted();
        const value = await load();
        if (done(value)) return value;
        const wait = Math.min(intervalMs, deadline - Date.now());
        if (wait <= 0) return value;
        await sleep(wait, signal);
    }
}
