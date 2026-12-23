import { before, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { PUBLIC_API_REVALIDATE_SECONDS } from "./headers";
import { createForecastRunsLoader, usableFallbackForecast } from "./forecast-cache";

type CachedEntry = {
  value: { kind: "FETCH"; data: { body?: string; headers: Record<string, string>; status: number; url: string }; revalidate: number };
  expiresAt: number;
  tags: string[];
};

class FakeIncrementalCache {
  entries = new Map<string, CachedEntry>();
  writes = 0;
  isOnDemandRevalidate = false;
  now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  async generateCacheKey(key: string) {
    return key;
  }

  async get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    return { value: entry.value, isStale: this.now() >= entry.expiresAt };
  }

  async set(key: string, value: CachedEntry["value"], ctx?: { tags?: string[] }) {
    this.writes += 1;
    this.entries.set(key, {
      value,
      expiresAt: this.now() + value.revalidate * 1000,
      tags: ctx?.tags ? [...ctx.tags] : [],
    });
  }

  onlyEntry() {
    const pair = this.entries.entries().next().value as [string, CachedEntry] | undefined;
    assert.ok(pair, "expected a cached entry");
    return { key: pair[0], entry: pair[1] };
  }

  setBody(key: string, body: unknown, expiresAt: number) {
    const entry = this.entries.get(key);
    assert.ok(entry, `missing cache entry for ${key}`);
    entry.value = { ...entry.value, data: { ...entry.value.data, body: JSON.stringify(body) } };
    entry.expiresAt = expiresAt;
  }
}

const MINUTE_MS = 60_000;
const HOUR_MS = 3_600_000;
const MAX_FUTURE_SKEW_MS = 15 * MINUTE_MS;
const BASE_TIME_MS = Date.parse("2026-12-23T16:00:00Z");
const CYCLE_07Z = "2026-12-23T07:00:00.000Z";
const CYCLE_15Z = "2026-12-23T15:00:00.000Z";

function makeRun(id: string, resortId: string, issuedAt: string, point: "summit" | "base" = "summit", model = "gfs_seamless") {
  return {
    runRow: { id, resort_id: resortId, point, model, issued_at: issuedAt, horizon_days: 14 },
    dailyRow: {
      run_id: id,
      date: "2026-12-24",
      snowfall_cm: issuedAt === CYCLE_15Z ? 12 : 4,
      snowfall_lo: null,
      snowfall_hi: null,
      temp_max: -3,
      temp_min: -9,
      precip_prob: 80,
      wind_gust: 30,
      weather_code: 73,
    },
  };
}

let loadResortForecast: (resortId: string) => Promise<import("@/lib/forecast/store").StoredForecast>;
let FORECAST_RUN_MAX_AGE_HOURS: number;
let supabaseClient: typeof import("@/lib/supabase").supabase;
let workAsyncStorage: typeof import("next/dist/server/app-render/work-async-storage.external").workAsyncStorage;

before(async () => {
  (globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage ??= AsyncLocalStorage;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://fixture.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY = "public-fixture";
  ({ workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external"));
  ({ FORECAST_RUN_MAX_AGE_HOURS, supabase: supabaseClient } = await import("@/lib/supabase"));
  ({ loadResortForecast } = await import("./data"));
});

function createContext(now: () => number) {
  const cache = new FakeIncrementalCache(now);
  const run = async <T>(fn: () => Promise<T>): Promise<{ value: T; pending: Promise<unknown>[] }> => {
    const workStore = {
      isStaticGeneration: false,
      incrementalCache: cache,
      nextFetchId: 1,
      route: "/api/v1/resorts/[slug]/forecast",
      pendingRevalidates: {} as Record<string, Promise<unknown>>,
    };
    const value = await workAsyncStorage.run(workStore as never, fn);
    return { value, pending: Object.values(workStore.pendingRevalidates) };
  };
  return { cache, run };
}

function mockForecastFetch(
  t: import("node:test").TestContext,
  handler: (resortId: string, call: number) => Promise<{ runs?: ReturnType<typeof makeRun>[]; error?: { code: string; message: string } }>,
) {
  const callsByResort = new Map<string, number>();
  const allRunCalls: string[] = [];
  const runsById = new Map<string, ReturnType<typeof makeRun>>();
  const originalFrom = supabaseClient.from;
  t.after(() => {
    supabaseClient.from = originalFrom;
  });
  // @ts-expect-error — test seam matching lib/supabase.test.ts
  supabaseClient.from = (table: string) => {
    let resortId = "";
    let runIds: string[] = [];
    const resolve = async () => {
      if (table === "forecast_runs") {
        const call = (callsByResort.get(resortId) ?? 0) + 1;
        callsByResort.set(resortId, call);
        allRunCalls.push(resortId);
        const outcome = await handler(resortId, call);
        if (outcome.error) return { data: null, error: outcome.error };
        const list = outcome.runs ?? [];
        for (const item of list) runsById.set(item.runRow.id, item);
        return { data: list.map((item) => item.runRow), error: null };
      }
      if (table === "forecast_daily") {
        return { data: runIds.map((id) => runsById.get(id)?.dailyRow).filter(Boolean), error: null };
      }
      throw new Error(`Unexpected table: ${table}`);
    };
    const builder = {
      select() { return builder; },
      eq(col: string, val: string) { if (col === "resort_id") resortId = val; return builder; },
      in(col: string, vals: string[]) { if (col === "run_id") runIds = vals; return builder; },
      gte() { return builder; },
      order() { return builder; },
      limit() { return resolve(); },
      then<T1, T2>(onFulfilled?: ((v: unknown) => T1 | PromiseLike<T1>) | null, onRejected?: ((e: unknown) => T2 | PromiseLike<T2>) | null) {
        return resolve().then(onFulfilled, onRejected);
      },
    };
    return builder;
  };
  return { allRunCalls, callsByResort };
}

test("first hit on a very old cached entry returns fresh 15:00Z forecast and caches a v2 envelope", async (t) => {
  let now = BASE_TIME_MS - 8 * HOUR_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  const fetcher = mockForecastFetch(t, async (resortId, call) => ({
    runs: [makeRun(`${resortId}-run-${call}`, resortId, call === 1 ? CYCLE_07Z : CYCLE_15Z)],
  }));

  const first = await ctx.run(() => loadResortForecast("resort-stale"));
  await Promise.all(first.pending);
  assert.equal(first.value.runs[0]?.issuedAt, CYCLE_07Z);
  assert.equal(fetcher.allRunCalls.length, 1);

  const cached = ctx.cache.onlyEntry();
  assert.match(cached.key, /peakcam:public-api:forecast-runs:v2/);
  assert.equal(cached.entry.value.revalidate, PUBLIC_API_REVALIDATE_SECONDS);
  assert.deepEqual(cached.entry.tags, ["peakcam-resort-catalog"]);
  const envelope = JSON.parse(cached.entry.value.data.body ?? "null");
  assert.equal(envelope?.fetchedAtMs, now);
  assert.equal(envelope?.stored?.runs?.[0]?.issuedAt, CYCLE_07Z);

  // Advance 8 hours: low-traffic resort's cached entry is far past 2 * 900s.
  now = BASE_TIME_MS;
  const second = await ctx.run(() => loadResortForecast("resort-stale"));
  await Promise.all(second.pending);
  assert.equal(second.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(fetcher.allRunCalls.length, 2, "foreground refresh should share Next's background revalidation");

  const updated = JSON.parse(ctx.cache.onlyEntry().entry.value.data.body ?? "null");
  assert.equal(updated?.fetchedAtMs, BASE_TIME_MS);
  assert.equal(updated?.stored?.runs?.[0]?.issuedAt, CYCLE_15Z);
});

test("concurrent calls on a stale entry deduplicate via keyedSingleFlight", async (t) => {
  let now = BASE_TIME_MS - 8 * HOUR_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  let releaseRefresh!: () => void;
  const refreshGate = new Promise<void>((resolve) => {
    releaseRefresh = resolve;
  });

  const fetcher = mockForecastFetch(t, async (resortId, call) => {
    if (call > 1) await refreshGate;
    return { runs: [makeRun(`${resortId}-run-${call}`, resortId, call === 1 ? CYCLE_07Z : CYCLE_15Z)] };
  });

  const seed = await ctx.run(() => loadResortForecast("resort-conc"));
  await Promise.all(seed.pending);
  assert.equal(fetcher.allRunCalls.length, 1);

  now = BASE_TIME_MS;
  const p1 = ctx.run(() => loadResortForecast("resort-conc"));
  const p2 = ctx.run(() => loadResortForecast("resort-conc"));
  await new Promise((resolve) => setImmediate(resolve));
  releaseRefresh();
  const [r1, r2] = await Promise.all([p1, p2]);
  await Promise.all([...r1.pending, ...r2.pending]);

  assert.equal(r1.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(r2.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(fetcher.allRunCalls.length, 2, "concurrent stale reads must trigger only one fresh DB read");
});

test("normal fresh reads and TTL reads inside 2 * PUBLIC_API_REVALIDATE_SECONDS avoid blocking refreshes", async (t) => {
  let now = BASE_TIME_MS;
  t.mock.method(Date, "now", () => now);
  const ctx = createContext(() => now);
  const fetcher = mockForecastFetch(t, async (resortId, call) => ({
    runs: [makeRun(`${resortId}-run-${call}`, resortId, call === 1 ? CYCLE_07Z : CYCLE_15Z)],
  }));

  const seed = await ctx.run(() => loadResortForecast("resort-normal"));
  await Promise.all(seed.pending);
  assert.equal(seed.value.runs[0]?.issuedAt, CYCLE_07Z);
  assert.equal(fetcher.allRunCalls.length, 1);

  // Fresh hit (age = 10 min): zero DB calls.
  now = BASE_TIME_MS + 600_000;
  const freshHit = await ctx.run(() => loadResortForecast("resort-normal"));
  await Promise.all(freshHit.pending);
  assert.equal(freshHit.value.runs[0]?.issuedAt, CYCLE_07Z);
  assert.equal(fetcher.allRunCalls.length, 1);

  // Exact 2x boundary with non-stale cache entry: zero DB calls.
  const key = ctx.cache.onlyEntry().key;
  now = BASE_TIME_MS + 2 * PUBLIC_API_REVALIDATE_SECONDS * 1000;
  ctx.cache.setBody(key, { stored: seed.value, fetchedAtMs: BASE_TIME_MS }, now + 10_000);
  const atBoundary = await ctx.run(() => loadResortForecast("resort-normal"));
  await Promise.all(atBoundary.pending);
  assert.equal(atBoundary.value.runs[0]?.issuedAt, CYCLE_07Z);
  assert.equal(fetcher.allRunCalls.length, 1);

  // Normal TTL just past 900s (age = 20 min <= 30 min): serves cached immediately, lets single background fill update.
  now = BASE_TIME_MS + 1_200_000;
  ctx.cache.setBody(key, { stored: seed.value, fetchedAtMs: BASE_TIME_MS }, BASE_TIME_MS + PUBLIC_API_REVALIDATE_SECONDS * 1000);
  const withinWindow = await ctx.run(() => loadResortForecast("resort-normal"));
  assert.equal(withinWindow.value.runs[0]?.issuedAt, CYCLE_07Z, "should not block inside 2x refresh window");
  await Promise.all(withinWindow.pending);
  assert.equal(fetcher.allRunCalls.length, 2, "only Next's single background revalidation should run");
});

test("failed refresh retains only runs within 36h, avoids caching failures, and preserves real errors otherwise", async (t) => {
  let now = BASE_TIME_MS - 8 * HOUR_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  const recentRun = makeRun("run-recent", "resort-err", new Date(BASE_TIME_MS - 10 * HOUR_MS).toISOString(), "summit", "gfs_seamless");
  const expiredRun = makeRun("run-expired", "resort-err", new Date(BASE_TIME_MS - (FORECAST_RUN_MAX_AGE_HOURS + 2) * HOUR_MS).toISOString(), "base", "ecmwf_ifs025");

  let failNext = false;
  const fetcher = mockForecastFetch(t, async () => {
    if (failNext) return { error: { code: "XX000", message: "db boom" } };
    return { runs: [recentRun, expiredRun] };
  });

  // Cold error throws and writes nothing to cache.
  failNext = true;
  await assert.rejects(() => ctx.run(() => loadResortForecast("resort-cold-err")), (err: unknown) => (err as { message?: string })?.message === "db boom");
  assert.equal(ctx.cache.writes, 0);

  // Seed cache with one valid (10h) and one expired (38h) run.
  failNext = false;
  const seed = await ctx.run(() => loadResortForecast("resort-err"));
  await Promise.all(seed.pending);
  assert.equal(seed.value.runs.length, 2);
  const writesBeforeFailure = ctx.cache.writes;

  // Stale refresh fails: retains only the 10h run, never substitutes points/models, does not overwrite cache.
  failNext = true;
  now = BASE_TIME_MS;
  const fallback = await ctx.run(() => loadResortForecast("resort-err"));
  await Promise.all(fallback.pending);
  assert.deepEqual(
    fallback.value.runs.map((r) => ({ id: r.id, point: r.point, model: r.model })),
    [{ id: "run-recent", point: "summit", model: "gfs_seamless" }],
  );
  assert.equal(ctx.cache.writes, writesBeforeFailure);

  // Once the retained run itself ages past 36h, refresh failure must re-throw instead of serving expired data.
  now = BASE_TIME_MS + FORECAST_RUN_MAX_AGE_HOURS * HOUR_MS;
  await assert.rejects(() => ctx.run(() => loadResortForecast("resort-err")), (err: unknown) => (err as { message?: string })?.message === "db boom");
  assert.equal(ctx.cache.writes, writesBeforeFailure);
  assert.ok(fetcher.allRunCalls.length >= 4);
});

test("stale cached empty refreshes on first hit and re-throws when refresh fails", async (t) => {
  let now = BASE_TIME_MS - 8 * HOUR_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  let mode: "empty" | "fail" | "fresh" = "empty";
  mockForecastFetch(t, async (resortId) => {
    if (mode === "empty") return { runs: [] };
    if (mode === "fail") return { error: { code: "XX000", message: "upstream down" } };
    return { runs: [makeRun("run-now", resortId, CYCLE_15Z)] };
  });

  const seed = await ctx.run(() => loadResortForecast("resort-empty"));
  await Promise.all(seed.pending);
  assert.deepEqual(seed.value, { runs: [] });

  // Stale empty + failing refresh must throw real error, never return stale empty.
  now = BASE_TIME_MS;
  mode = "fail";
  await assert.rejects(() => ctx.run(() => loadResortForecast("resort-empty")), (err: unknown) => (err as { message?: string })?.message === "upstream down");

  // Stale empty + succeeding refresh returns fresh 15:00Z on the first hit.
  mode = "fresh";
  const recovered = await ctx.run(() => loadResortForecast("resort-empty"));
  await Promise.all(recovered.pending);
  assert.equal(recovered.value.runs[0]?.issuedAt, CYCLE_15Z);
});

test("entry past 2x window refreshes even if cache marks it non-stale, and malformed envelopes refresh", async (t) => {
  let now = BASE_TIME_MS;
  t.mock.method(Date, "now", () => now);
  const ctx = createContext(() => now);
  const fetcher = mockForecastFetch(t, async (resortId, call) => ({
    runs: [makeRun(`${resortId}-run-${call}`, resortId, call === 1 ? CYCLE_07Z : CYCLE_15Z)],
  }));

  const seed = await ctx.run(() => loadResortForecast("resort-edge"));
  await Promise.all(seed.pending);
  const key = ctx.cache.onlyEntry().key;

  // Age = 2 * PUBLIC_API_REVALIDATE_SECONDS * 1000 + 1 with isStale=false still triggers refresh.
  now = BASE_TIME_MS + 2 * PUBLIC_API_REVALIDATE_SECONDS * 1000 + 1;
  ctx.cache.setBody(key, { stored: seed.value, fetchedAtMs: BASE_TIME_MS }, now + 60_000);
  const refreshed = await ctx.run(() => loadResortForecast("resort-edge"));
  await Promise.all(refreshed.pending);
  assert.equal(refreshed.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(fetcher.allRunCalls.length, 2);

  // Malformed envelope (e.g. non-finite fetchedAtMs) triggers refresh.
  ctx.cache.setBody(key, { stored: { runs: [] }, fetchedAtMs: null }, now + 60_000);
  const repaired = await ctx.run(() => loadResortForecast("resort-edge"));
  await Promise.all(repaired.pending);
  assert.equal(repaired.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(fetcher.allRunCalls.length, 3);
});

test("future-dated cached fetchedAtMs (>15m ahead) cannot stay fresh or serve as fallback", async (t) => {
  const now = BASE_TIME_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  let failNext = false;
  const fetcher = mockForecastFetch(t, async (resortId, call) => {
    if (failNext) return { error: { code: "XX000", message: "db boom" } };
    return { runs: [makeRun(`${resortId}-run-${call}`, resortId, call === 1 ? CYCLE_07Z : CYCLE_15Z)] };
  });

  const seed = await ctx.run(() => loadResortForecast("resort-future"));
  await Promise.all(seed.pending);
  const key = ctx.cache.onlyEntry().key;
  const writesAfterSeed = ctx.cache.writes;
  assert.equal(fetcher.allRunCalls.length, 1);

  // Exact +15m boundary stays fresh and remains acceptable as a fallback envelope.
  ctx.cache.setBody(key, { stored: seed.value, fetchedAtMs: now + MAX_FUTURE_SKEW_MS }, now + HOUR_MS);
  const atBoundary = await ctx.run(() => loadResortForecast("resort-future"));
  await Promise.all(atBoundary.pending);
  assert.equal(atBoundary.value.runs[0]?.issuedAt, CYCLE_07Z);
  assert.equal(fetcher.allRunCalls.length, 1);
  const recentTemplate = { ...seed.value.runs[0]!, issuedAt: new Date(now - HOUR_MS).toISOString() };
  assert.equal(
    usableFallbackForecast({ stored: { runs: [recentTemplate] }, fetchedAtMs: now + MAX_FUTURE_SKEW_MS }, now, FORECAST_RUN_MAX_AGE_HOURS * HOUR_MS)?.runs.length,
    1,
  );
  assert.equal(
    usableFallbackForecast({ stored: { runs: [recentTemplate] }, fetchedAtMs: now + MAX_FUTURE_SKEW_MS + 1 }, now, FORECAST_RUN_MAX_AGE_HOURS * HOUR_MS),
    null,
  );

  // >15m ahead forces a blocking refresh even when cache marks it non-stale.
  ctx.cache.setBody(key, { stored: seed.value, fetchedAtMs: now + MAX_FUTURE_SKEW_MS + 1 }, now + HOUR_MS);
  const refreshed = await ctx.run(() => loadResortForecast("resort-future"));
  await Promise.all(refreshed.pending);
  assert.equal(refreshed.value.runs[0]?.issuedAt, CYCLE_15Z);
  assert.equal(fetcher.allRunCalls.length, 2);

  // >15m ahead is also rejected as fallback when the refresh fails.
  const writesBeforeFail = ctx.cache.writes;
  assert.ok(writesBeforeFail >= writesAfterSeed);
  failNext = true;
  ctx.cache.setBody(key, { stored: { runs: [recentTemplate] }, fetchedAtMs: now + MAX_FUTURE_SKEW_MS + 1 }, now + HOUR_MS);
  await assert.rejects(() => ctx.run(() => loadResortForecast("resort-future")), (err: unknown) => (err as { message?: string })?.message === "db boom");
  assert.equal(ctx.cache.writes, writesBeforeFail);
});

test("fallback drops null, malformed, >15m future, and >36h runs without throwing while preserving valid runs", async (t) => {
  let now = BASE_TIME_MS - 8 * HOUR_MS;
  t.mock.method(Date, "now", () => now);
  t.mock.method(console, "error", () => {});
  const ctx = createContext(() => now);
  let failNext = false;
  mockForecastFetch(t, async (resortId) => {
    if (failNext) return { error: { code: "XX000", message: "db boom" } };
    return { runs: [makeRun("seed-run", resortId, CYCLE_07Z)] };
  });

  const seed = await ctx.run(() => loadResortForecast("resort-dirty-fallback"));
  await Promise.all(seed.pending);
  const key = ctx.cache.onlyEntry().key;
  const template = seed.value.runs[0]!;

  now = BASE_TIME_MS;
  failNext = true;
  const maxAgeMs = FORECAST_RUN_MAX_AGE_HOURS * HOUR_MS;
  const runRecent = { ...template, id: "run-recent", issuedAt: new Date(now - 10 * HOUR_MS).toISOString() };
  const runAtExpiry = { ...template, id: "run-at-36h", issuedAt: new Date(now - maxAgeMs).toISOString() };
  const runAtFutureLimit = { ...template, id: "run-at-15m", issuedAt: new Date(now + MAX_FUTURE_SKEW_MS).toISOString() };
  const runExpired = { ...template, id: "run-expired", issuedAt: new Date(now - maxAgeMs - 1).toISOString() };
  const runFutureTooFar = { ...template, id: "run-future-bad", issuedAt: new Date(now + MAX_FUTURE_SKEW_MS + 1).toISOString() };

  // Mixed bad + legitimate entries: keeps only valid runs within [-15m, 36h].
  ctx.cache.setBody(
    key,
    {
      fetchedAtMs: now - 8 * HOUR_MS,
      stored: {
        runs: [
          null,
          "bad-entry",
          [],
          { ...template, id: "run-num-issued", issuedAt: now },
          { ...template, id: "run-invalid-issued", issuedAt: "not-a-date" },
          runFutureTooFar,
          runExpired,
          runRecent,
          runAtExpiry,
          runAtFutureLimit,
        ],
      },
    },
    now + HOUR_MS,
  );
  const fallback = await ctx.run(() => loadResortForecast("resort-dirty-fallback"));
  await Promise.all(fallback.pending);
  assert.deepEqual(
    fallback.value.runs.map((r) => r.id),
    ["run-recent", "run-at-36h", "run-at-15m"],
  );

  // Only bad entries (including null/undefined/invalid/future): returns null / rethrows db error instead of throwing TypeError.
  assert.equal(
    usableFallbackForecast(
      {
        fetchedAtMs: now - 8 * HOUR_MS,
        stored: {
          runs: [
            null,
            undefined,
            { ...template, id: "run-coerced", issuedAt: { toString: () => new Date(now).toISOString() } },
            { ...template, id: "run-invalid", issuedAt: "not-a-date" },
            runFutureTooFar,
          ],
        },
      },
      now,
      maxAgeMs,
    ),
    null,
  );
  ctx.cache.setBody(
    key,
    {
      fetchedAtMs: now - 8 * HOUR_MS,
      stored: { runs: [null, { ...template, id: "run-invalid", issuedAt: "not-a-date" }, runFutureTooFar] },
    },
    now + HOUR_MS,
  );
  await assert.rejects(() => ctx.run(() => loadResortForecast("resort-dirty-fallback")), (err: unknown) => (err as { message?: string })?.message === "db boom");
});

test("still-fresh cached envelopes and fresh reads honor run issue times without extra refreshes", async (t) => {
  let now = BASE_TIME_MS;
  t.mock.method(Date, "now", () => now);
  const ctx = createContext(() => now);
  const maxAgeMs = FORECAST_RUN_MAX_AGE_HOURS * HOUR_MS;
  const agingIssuedAt = new Date(now - maxAgeMs + 5 * MINUTE_MS).toISOString();
  const fetcher = mockForecastFetch(t, async (resortId) => ({
    runs: [makeRun("run-aging", resortId, agingIssuedAt)],
  }));

  // Seed while run is 35h55m old: valid at seed time.
  const seed = await ctx.run(() => loadResortForecast("resort-fresh-filter"));
  await Promise.all(seed.pending);
  assert.deepEqual(seed.value.runs.map((r) => r.id), ["run-aging"]);
  assert.equal(fetcher.allRunCalls.length, 1);
  const key = ctx.cache.onlyEntry().key;
  const template = seed.value.runs[0]!;

  // 10m later, envelope fetchedAtMs is still fresh (<30m), but run is now 36h05m old.
  now = BASE_TIME_MS + 10 * MINUTE_MS;
  const agedHit = await ctx.run(() => loadResortForecast("resort-fresh-filter"));
  await Promise.all(agedHit.pending);
  assert.deepEqual(agedHit.value, { runs: [] });
  assert.equal(fetcher.allRunCalls.length, 1, "filtering expired runs on a fresh envelope must not trigger a refresh");

  // Still-fresh envelope with mixed bad, expired, >15m future, boundary, and valid runs.
  const runRecent = { ...template, id: "run-recent", issuedAt: new Date(now - 10 * HOUR_MS).toISOString() };
  const runAtExpiry = { ...template, id: "run-at-36h", issuedAt: new Date(now - maxAgeMs).toISOString() };
  const runAtFutureLimit = { ...template, id: "run-at-15m", issuedAt: new Date(now + MAX_FUTURE_SKEW_MS).toISOString() };
  const runExpired = { ...template, id: "run-expired", issuedAt: new Date(now - maxAgeMs - 1).toISOString() };
  const runFutureTooFar = { ...template, id: "run-future-bad", issuedAt: new Date(now + MAX_FUTURE_SKEW_MS + 1).toISOString() };
  ctx.cache.setBody(
    key,
    {
      fetchedAtMs: now - 5 * MINUTE_MS,
      stored: {
        runs: [
          null,
          "bad-entry",
          [],
          { ...template, id: "run-num-issued", issuedAt: now },
          { ...template, id: "run-invalid-issued", issuedAt: "not-a-date" },
          runFutureTooFar,
          runExpired,
          runRecent,
          runAtExpiry,
          runAtFutureLimit,
        ],
      },
    },
    now + HOUR_MS,
  );
  const mixedHit = await ctx.run(() => loadResortForecast("resort-fresh-filter"));
  await Promise.all(mixedHit.pending);
  assert.deepEqual(
    mixedHit.value.runs.map((r) => r.id),
    ["run-recent", "run-at-36h", "run-at-15m"],
  );
  assert.equal(fetcher.allRunCalls.length, 1);

  // Legitimate empty result on a still-fresh envelope remains { runs: [] }.
  ctx.cache.setBody(key, { fetchedAtMs: now - 5 * MINUTE_MS, stored: { runs: [] } }, now + HOUR_MS);
  const emptyHit = await ctx.run(() => loadResortForecast("resort-fresh-filter"));
  await Promise.all(emptyHit.pending);
  assert.deepEqual(emptyHit.value, { runs: [] });
  assert.equal(fetcher.allRunCalls.length, 1);

  // Fresh foreground refresh branch also filters expired/malformed/>15m future runs and preserves { runs: [] }.
  let freshPayload: { runs: unknown[] } = {
    runs: [null, { ...template, id: "run-invalid", issuedAt: "not-a-date" }, runFutureTooFar, runExpired, runRecent, runAtExpiry, runAtFutureLimit],
  };
  let loaderCalls = 0;
  const loader = createForecastRunsLoader(
    async () => {
      loaderCalls += 1;
      return freshPayload as import("@/lib/forecast/store").StoredForecast;
    },
    () => async () => ({ stored: { runs: [] }, fetchedAtMs: now - HOUR_MS }),
    { refreshAfterMs: 30 * MINUTE_MS, maxRunAgeMs: maxAgeMs, nowMs: () => now },
  );
  const freshMixed = await loader.load("resort-fresh-branch");
  assert.deepEqual(freshMixed.runs.map((r) => r.id), ["run-recent", "run-at-36h", "run-at-15m"]);
  assert.equal(loaderCalls, 1);

  freshPayload = { runs: [] };
  const freshEmpty = await loader.load("resort-fresh-branch");
  assert.deepEqual(freshEmpty, { runs: [] });
  assert.equal(loaderCalls, 2);

  freshPayload = { runs: [null, runExpired, runFutureTooFar] };
  const freshAllBad = await loader.load("resort-fresh-branch");
  assert.deepEqual(freshAllBad, { runs: [] });
  assert.equal(loaderCalls, 3);
});
