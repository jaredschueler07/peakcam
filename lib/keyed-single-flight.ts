/**
 * Share one in-flight load between overlapping callers that ask for the same
 * key in this runtime. The keyed sibling of `singleFlight` in lib/supabase.ts.
 *
 * Next's Data Cache (`unstable_cache`) reuses a *finished* load, but it does
 * not join callers that arrive while the first load is still running: three
 * pages rendered in the same tick each start their own. For a heavy read that
 * is the difference between one query and three running against each other.
 *
 * The promise is held only while the load runs and is dropped on success or
 * failure, so this cannot extend a freshness window or keep an error around.
 *
 * Wrap the raw read with it and put `unstable_cache` around the result, never
 * the other way round: a caller that joins a shared promise outside the cache
 * wrapper skips the wrapper, and with it the `revalidate` and tags Next would
 * have recorded for that caller's page.
 */
export function keyedSingleFlight<A extends unknown[], T>(
  load: (...args: A) => Promise<T>,
  keyOf: (...args: A) => string,
): (...args: A) => Promise<T> {
  const inFlight = new Map<string, Promise<T>>();
  return (...args: A) => {
    const key = keyOf(...args);
    const running = inFlight.get(key);
    if (running) return running;

    const current = Promise.resolve().then(() => load(...args));
    inFlight.set(key, current);
    const clear = () => {
      if (inFlight.get(key) === current) inFlight.delete(key);
    };
    current.then(clear, clear);
    return current;
  };
}
