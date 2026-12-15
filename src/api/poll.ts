/** Timing of {@link pollUntil}. */
export interface PollOptions {
    /** Delay between attempts in ms. Must be > 0. Default 5000. */
    intervalMs?: number;
    /**
     * Stop after this many ms and resolve with the last value, even if it is
     * not done yet. An attempt still in flight is aborted; if none has
     * finished yet, the promise rejects with a `TimeoutError`. Default 600000
     * (10 minutes).
     */
    timeoutMs?: number;
    /**
     * Abort the wait, including an attempt in flight; the promise rejects with
     * `signal.reason`.
     */
    signal?: AbortSignal;
}

// setTimeout fires at once for delays above this.
const MAX_DELAY = 2 ** 31 - 1;

/** Settle with `promise`, or reject with `signal.reason` once it aborts. */
function abortable<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    return new Promise((resolve, reject) => {
        const onAbort = () => reject(signal.reason);
        if (signal.aborted) return onAbort();
        signal.addEventListener("abort", onAbort, { once: true });
        promise
            .then(resolve, reject)
            .finally(() => signal.removeEventListener("abort", onAbort));
    });
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    return abortable(
        new Promise<void>((resolve) => {
            timer = setTimeout(resolve, ms);
        }),
        signal,
    ).finally(() => clearTimeout(timer));
}

/**
 * Call `load` until `done` accepts its value, waiting `intervalMs` between
 * calls. Resolves with the accepted value, or with the last value once
 * `timeoutMs` has passed. `load` gets a signal that aborts on timeout or
 * `options.signal`; pass it on to fetch so a hung request is cancelled.
 * Errors from `load` are not retried.
 */
export async function pollUntil<T>(
    load: (signal: AbortSignal) => Promise<T>,
    done: (value: T) => boolean,
    options: PollOptions = {},
): Promise<T> {
    const { intervalMs = 5000, timeoutMs = 600_000, signal } = options;
    if (!(intervalMs > 0) || !(timeoutMs >= 0)) {
        throw new RangeError("intervalMs must be > 0 and timeoutMs >= 0");
    }
    signal?.throwIfAborted();
    const stop = new AbortController();
    const onAbort = () => stop.abort(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    const timer =
        timeoutMs <= MAX_DELAY
            ? setTimeout(
                  () =>
                      stop.abort(
                          new DOMException("Polling timed out", "TimeoutError"),
                      ),
                  timeoutMs,
              )
            : undefined;
    let last: { value: T } | undefined;
    try {
        for (;;) {
            const value = await abortable(load(stop.signal), stop.signal);
            if (done(value)) return value;
            last = { value };
            await sleep(intervalMs, stop.signal);
        }
    } catch (error) {
        // Timed out (not aborted by the caller): settle with the last value.
        if (stop.signal.aborted && !signal?.aborted && last) return last.value;
        throw error;
    } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onAbort);
    }
}
