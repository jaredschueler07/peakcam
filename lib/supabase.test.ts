import { test, before } from "node:test";
import assert from "node:assert";
import { AsyncLocalStorage } from "node:async_hooks";
import type {
  supabase as SupabaseClient,
  getAllResorts as GetAllResorts,
  getLatestSnowpackDays as GetLatestSnowpackDays,
  getPowderProbabilities as GetPowderProbabilities,
  getResortBySlug as GetResortBySlug,
  withFetchTimeout as WithFetchTimeout,
} from "./supabase";

// `lib/supabase.ts` throws at import time if these are unset (see the file's
// top-of-module guard, which matters for real builds/deploys). The values
// here are never used for a real network call: every test below replaces
// `supabase.from` before invoking a query function. Static `import` would be
// hoisted above these assignments (and top-level `await import(...)` isn't
// supported by this project's CJS test transform), so the module is loaded
// dynamically in a `before` hook, after the env vars are set.
let supabase: typeof SupabaseClient;
let getAllResorts: typeof GetAllResorts;
let getLatestSnowpackDays: typeof GetLatestSnowpackDays;
let getResortBySlug: typeof GetResortBySlug;
let getPowderProbabilities: typeof GetPowderProbabilities;
let withFetchTimeout: typeof WithFetchTimeout;

const TEST_SUPABASE_URL = "http://localhost:54321";
const TEST_DEPLOYMENT_ID = "dpl-test-resort-list";

before(async () => {
  const overrides = {
    NEXT_PUBLIC_SUPABASE_URL: TEST_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "test-anon-key",
    VERCEL_DEPLOYMENT_ID: TEST_DEPLOYMENT_ID,
  };
  const previous = Object.keys(overrides).map((key) => [key, process.env[key]] as const);
  Object.assign(process.env, overrides);
  // Next normally supplies this runtime global. Unit tests run outside the
  // Next server, so provide Node's equivalent before importing next/cache.
  (globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage ??= AsyncLocalStorage;
  try {
    ({
      supabase,
      getAllResorts,
      getLatestSnowpackDays,
      getResortBySlug,
      getPowderProbabilities,
      withFetchTimeout,
    } = await import("./supabase"));
  } finally {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

// ─────────────────────────────────────────────────────────────
// withFetchTimeout
// ─────────────────────────────────────────────────────────────

test("withFetchTimeout injects an AbortSignal when the caller supplies none", async () => {
  let seenInit: RequestInit | undefined;
  const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenInit = init;
    return new Response("ok");
  }) as typeof fetch;

  const wrapped = withFetchTimeout(fakeFetch, 8_000);
  await wrapped("https://example.com");

  assert.ok(seenInit?.signal instanceof AbortSignal);
});

test("withFetchTimeout preserves caller-supplied options (headers, method, body)", async () => {
  let seenInit: RequestInit | undefined;
  const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenInit = init;
    return new Response("ok");
  }) as typeof fetch;

  const wrapped = withFetchTimeout(fakeFetch, 8_000);
  await wrapped("https://example.com", {
    method: "POST",
    headers: { "X-Test": "1" },
    body: "payload",
  });

  assert.strictEqual(seenInit?.method, "POST");
  assert.strictEqual((seenInit?.headers as Record<string, string>)["X-Test"], "1");
  assert.strictEqual(seenInit?.body, "payload");
  assert.ok(seenInit?.signal instanceof AbortSignal);
});

test("withFetchTimeout does not clobber a caller-supplied signal", async () => {
  let seenInit: RequestInit | undefined;
  const fakeFetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    seenInit = init;
    return new Response("ok");
  }) as typeof fetch;

  const callerController = new AbortController();
  const wrapped = withFetchTimeout(fakeFetch, 8_000);
  await wrapped("https://example.com", { signal: callerController.signal });

  assert.strictEqual(seenInit?.signal, callerController.signal);
});

test("withFetchTimeout causes the fetch to reject once the timeout elapses", async () => {
  const neverSettles = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    return new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
    });
  }) as typeof fetch;

  const wrapped = withFetchTimeout(neverSettles, 10); // 10ms — fast for the test
  // AbortSignal.timeout uses an unreferenced timer in Node. The mocked fetch
  // has no socket to keep the loop alive as a real request would.
  const keepAlive = setInterval(() => {}, 1000);
  try { await assert.rejects(() => wrapped("https://example.com")); }
  finally { clearInterval(keepAlive); }
});

type Result = { data: unknown; error: unknown };

/**
 * Minimal fake query builder: chainable methods return itself, and it is
 * thenable so `await` works whether or not the caller adds `.maybeSingle()`
 * (mirrors how `lib/supabase.ts` sometimes awaits the builder directly, e.g.
 * for the `cams` query, and sometimes calls `.maybeSingle()` first).
 */
interface RecordedQuery {
  table: string;
  eqs: Array<[string, unknown]>;
  limitValue: number | null;
  usedRange: boolean;
  columns: string | null;
}

class FakeQuery implements PromiseLike<Result> {
  private sliceRange: [number, number] | null = null;
  private limitValue: number | null = null;
  private readonly eqs: Array<[string, unknown]> = [];
  private columns: string | null = null;
  constructor(
    private readonly table: string,
    private readonly result: Result | ((q: RecordedQuery) => Result),
    private readonly delayMs = 0,
    private readonly onResolve?: (q: RecordedQuery) => void,
  ) {}
  select(columns?: string) {
    this.columns = columns ?? null;
    return this;
  }
  neq() { return this; }
  eq(col: string, val: unknown) {
    this.eqs.push([col, val]);
    return this;
  }
  gte() { return this; }
  lt() { return this; }
  order() { return this; }
  in() { return this; }
  limit(n: number) {
    this.limitValue = n;
    return this;
  }
  range(from: number, to: number) {
    this.sliceRange = [from, to];
    return this;
  }
  private async resolve() {
    if (this.delayMs > 0) await new Promise((resolve) => setTimeout(resolve, this.delayMs));
    const recorded: RecordedQuery = {
      table: this.table,
      eqs: this.eqs,
      limitValue: this.limitValue,
      usedRange: this.sliceRange !== null,
      columns: this.columns,
    };
    this.onResolve?.(recorded);
    const res = typeof this.result === "function" ? this.result(recorded) : this.result;
    if (this.sliceRange && Array.isArray(res.data)) {
      const [from, to] = this.sliceRange;
      return { data: res.data.slice(from, to + 1), error: res.error };
    }
    if (this.limitValue !== null && Array.isArray(res.data)) {
      return { data: res.data.slice(0, this.limitValue), error: res.error };
    }
    return res;
  }
  maybeSingle() { return this.resolve(); }
  then<T1 = Result, T2 = never>(
    onfulfilled?: ((value: Result) => T1 | PromiseLike<T1>) | null,
    onrejected?: ((reason: unknown) => T2 | PromiseLike<T2>) | null
  ): PromiseLike<T1 | T2> {
    return this.resolve().then(onfulfilled, onrejected);
  }
}

type CatalogTable = "resorts" | "latest_snow_reports" | "cams";
type FakeTable = CatalogTable | "latest_powder_probabilities" | "cam_still_timeline" | "snowpack_daily";
type TableStub = Result | ((q: RecordedQuery) => Result);

/** Stub `supabase.from` for the duration of `fn`, then restore it. */
async function withFakeFrom(
  byTable: Partial<Record<FakeTable, TableStub>>,
  fn: () => Promise<void>,
  options: { delayMs?: number; onQuery?: (table: CatalogTable) => void; onResolve?: (q: RecordedQuery) => void } = {},
) {
  const original = supabase.from;
  // @ts-expect-error — test seam: `supabase.from` is a mutable object
  // property (not the module `const` binding), so this monkey-patch is
  // safe to do per-test and restore afterward.
  supabase.from = (table: string) => {
    const result = byTable[table as keyof typeof byTable];
    if (!result) throw new Error(`unexpected table in test: ${table}`);
    options.onQuery?.(table as CatalogTable);
    return new FakeQuery(table, result, options.delayMs, options.onResolve);
  };
  try {
    await fn();
  } finally {
    supabase.from = original;
  }
}

type CachedFetchValue = {
  kind: string;
  data: { body?: string; headers: Record<string, string>; status: number; url: string };
  revalidate: number;
};

/** Minimal Next incremental-cache seam for exercising `unstable_cache` in node:test. */
class FakeIncrementalCache {
  private entries = new Map<string, { value: CachedFetchValue; expiresAt: number }>();
  writes = 0;
  isOnDemandRevalidate = false;

  async generateCacheKey(key: string) { return key; }
  async get(key: string) {
    const entry = this.entries.get(key);
    if (!entry) return null;
    return { value: entry.value, isStale: Date.now() >= entry.expiresAt };
  }
  async set(key: string, value: CachedFetchValue) {
    this.writes += 1;
    this.entries.set(key, { value, expiresAt: Date.now() + value.revalidate * 1000 });
  }
  expireAll() {
    for (const entry of this.entries.values()) entry.expiresAt = 0;
  }
  get onlyEntry() {
    return this.entries.values().next().value as { value: CachedFetchValue; expiresAt: number } | undefined;
  }
  get onlyKey() {
    return this.entries.keys().next().value as string | undefined;
  }
}

type GlobalWithIncrementalCache = typeof globalThis & { __incrementalCache?: unknown };
const globalWithIncrementalCache = globalThis as GlobalWithIncrementalCache;

async function withIncrementalCache(cache: FakeIncrementalCache, fn: () => Promise<void>) {
  const hadPrevious = Object.prototype.hasOwnProperty.call(globalWithIncrementalCache, "__incrementalCache");
  const previous = globalWithIncrementalCache.__incrementalCache;
  globalWithIncrementalCache.__incrementalCache = cache;
  try {
    await fn();
  } finally {
    if (hadPrevious) globalWithIncrementalCache.__incrementalCache = previous;
    else delete globalWithIncrementalCache.__incrementalCache;
  }
}

function successfulCatalog(): Record<CatalogTable, Result> {
  return {
    resorts: {
      data: [{ id: "r1", name: "Breckenridge", slug: "breckenridge", state: "CO", country: "US", region: "Colorado Rockies", lat: 39.48, lng: -106.07, cond_rating: "good", is_active: true }],
      error: null,
    },
    latest_snow_reports: {
      data: [{ resort_id: "r1", base_depth: 40, updated_at: "2026-10-02T12:00:00Z" }],
      error: null,
    },
    cams: {
      data: [{ id: "c1", resort_id: "r1", name: "Peak 8", embed_type: "youtube", youtube_id: "abcdefghijk", is_active: true }],
      error: null,
    },
  };
}

test("getAllResorts coalesces concurrent cold loads and reuses the 15-minute deployment-scoped cache", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const rows = successfulCatalog();
  const queryCounts: Record<CatalogTable, number> = { resorts: 0, latest_snow_reports: 0, cams: 0 };

  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(rows, async () => {
      const [first, second, third] = await Promise.all([
        getAllResorts(),
        getAllResorts(),
        getAllResorts(),
      ]);
      assert.deepStrictEqual(first, second);
      assert.deepStrictEqual(second, third);
      assert.strictEqual(first[0]?.snow_report?.base_depth, 40);
      assert.strictEqual(first[0]?.cams.length, 1);

      // A later route request reads the shared result without hitting PostgREST.
      const cached = await getAllResorts();
      assert.deepStrictEqual(cached, first);
      assert.strictEqual(incrementalCache.onlyEntry?.value.revalidate, 900);
      const cacheKey = incrementalCache.onlyKey;
      assert.ok(cacheKey?.includes("peakcam:get-all-resorts:v7"), "resort list cache key must use v7");
      assert.ok(cacheKey?.includes(TEST_DEPLOYMENT_ID), "resort list cache key must include deployment identity");
      assert.ok(cacheKey?.includes(TEST_SUPABASE_URL), "resort list cache key must include Supabase URL");
    }, {
      delayMs: 10,
      onQuery: (table) => { queryCounts[table] += 1; },
    });
  });

  assert.deepStrictEqual(queryCounts, { resorts: 1, latest_snow_reports: 1, cams: 1 });
});

test("getAllResorts returns fresh official_depth after a cached fallback expires", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const rows = successfulCatalog();
  const officialDepth = {
    minIn: 18,
    maxIn: 30,
    observedAt: "2026-12-29T12:15:00Z",
    label: "Reported base depth",
    url: "https://example-resort.com/snow",
  };
  rows.latest_snow_reports = {
    data: [{ resort_id: "r1", source: "open_meteo", base_depth: 32, official_depth: null, updated_at: "2026-12-29T12:00:00Z" }],
    error: null,
  };
  const queryCounts: Record<CatalogTable, number> = { resorts: 0, latest_snow_reports: 0, cams: 0 };

  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(rows, async () => {
      const fallback = await getAllResorts();
      assert.strictEqual(fallback[0]?.snow_report?.base_depth, 32);
      assert.strictEqual(fallback[0]?.snow_report?.official_depth, null);
      assert.strictEqual(incrementalCache.onlyEntry?.value.revalidate, 900);

      rows.latest_snow_reports = {
        data: [{ resort_id: "r1", source: "open_meteo", base_depth: 32, official_depth: officialDepth, updated_at: "2026-12-29T12:16:00Z" }],
        error: null,
      };
      const cached = await getAllResorts();
      assert.strictEqual(cached[0]?.snow_report?.official_depth, null);
      assert.strictEqual(queryCounts.latest_snow_reports, 1);

      incrementalCache.expireAll();
      const refreshed = await getAllResorts();
      assert.strictEqual(refreshed[0]?.snow_report?.base_depth, 32);
      assert.deepStrictEqual(refreshed[0]?.snow_report?.official_depth, officialDepth);
      assert.strictEqual(queryCounts.latest_snow_reports, 2);
      assert.strictEqual(incrementalCache.onlyEntry?.value.revalidate, 900);
    }, {
      onQuery: (table) => { queryCounts[table] += 1; },
    });
  });
});

test("getAllResorts refreshes a successful expired entry", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const rows = successfulCatalog();
  const queryCounts: Record<CatalogTable, number> = { resorts: 0, latest_snow_reports: 0, cams: 0 };

  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(rows, async () => {
      const first = await getAllResorts();
      assert.strictEqual(first[0]?.name, "Breckenridge");

      incrementalCache.expireAll();
      (rows.resorts.data as Array<{ name: string }>)[0].name = "Updated Breckenridge";
      const refreshed = await getAllResorts();
      assert.strictEqual(refreshed[0]?.name, "Updated Breckenridge");
      assert.strictEqual(queryCounts.resorts, 2);
    }, {
      onQuery: (table) => { queryCounts[table] += 1; },
    });
  });
});

test("getAllResorts does not cache a failed cold catalog read and retries it later", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const rows = successfulCatalog();
  rows.latest_snow_reports = { data: null, error: { message: "view unavailable" } };
  const queryCounts: Record<CatalogTable, number> = { resorts: 0, latest_snow_reports: 0, cams: 0 };

  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(rows, async () => {
      await assert.rejects(
        () => getAllResorts(),
        (error: Error) => error.message === "view unavailable",
      );
      assert.strictEqual(incrementalCache.writes, 0, "a failed cold load must not write an error/partial result");
    }, {
      onQuery: (table) => { queryCounts[table] += 1; },
    });

    rows.latest_snow_reports = { data: [{ resort_id: "r1", base_depth: 44 }], error: null };
    await withFakeFrom(rows, async () => {
      const retried = await getAllResorts();
      assert.strictEqual(retried[0]?.snow_report?.base_depth, 44);
      assert.strictEqual(queryCounts.resorts, 2, "a failed cold load is not memoized; a later request retries");
      assert.strictEqual(incrementalCache.writes, 1);
    }, {
      onQuery: (table) => { queryCounts[table] += 1; },
    });
  });
});

test("getResortBySlug throws when the resort query fails (does not treat a DB error as not-found)", async () => {
  await withFakeFrom(
    { resorts: { data: null, error: { message: "connection refused" } } },
    async () => {
      await assert.rejects(
        () => getResortBySlug("breckenridge"),
        (err: Error) => err.message === "connection refused"
      );
    }
  );
});

test("getResortBySlug returns null when the query succeeds with zero rows (genuine not-found)", async () => {
  await withFakeFrom(
    { resorts: { data: null, error: null } },
    async () => {
      const result = await getResortBySlug("no-such-resort");
      assert.strictEqual(result, null);
    }
  );
});

test("getResortBySlug throws when the snow report query fails, even though the resort was found", async () => {
  await withFakeFrom(
    {
      resorts: { data: { id: "r1", slug: "breckenridge" }, error: null },
      latest_snow_reports: { data: null, error: { message: "view unavailable" } },
      cams: { data: [], error: null },
    },
    async () => {
      await assert.rejects(
        () => getResortBySlug("breckenridge"),
        (err: Error) => err.message === "view unavailable"
      );
    }
  );
});

test("getResortBySlug throws when the cams query fails, even though the resort was found", async () => {
  await withFakeFrom(
    {
      resorts: { data: { id: "r1", slug: "breckenridge" }, error: null },
      latest_snow_reports: { data: null, error: null },
      cams: { data: null, error: { message: "cams table unavailable" } },
    },
    async () => {
      await assert.rejects(
        () => getResortBySlug("breckenridge"),
        (err: Error) => err.message === "cams table unavailable"
      );
    }
  );
});

// ─────────────────────────────────────────────────────────────
// getPowderProbabilities (migration 021; pre-gate, no UI yet)
// ─────────────────────────────────────────────────────────────

const POWDER_ROW = {
  resort_id: "r1",
  model_init_at: "2026-10-12T00:00:00Z",
  horizon_start_at: "2026-10-12T08:00:00Z",
  valid_start: "2026-10-12T08:00:00Z",
  valid_end: "2026-10-15T08:00:00Z",
  probability_kind: "raw_frequency",
  method_version: "wn3-powder-v1:test",
  computed_at: "2026-10-12T08:30:00Z",
  p_ge_6in: 0.5, p_ge_8in: 0.25, p_ge_12in: 0.125,
  p10_snow_in: 0, p50_snow_in: 6, p90_snow_in: 14,
  degraded: false,
};

test("getPowderProbabilities returns null when the view is missing (migration 021 not applied)", async () => {
  await withFakeFrom(
    { latest_powder_probabilities: { data: null, error: { code: "PGRST205", message: "relation not found" } } },
    async () => {
      assert.strictEqual(await getPowderProbabilities("r1"), null);
    }
  );
});

test("getPowderProbabilities returns null on zero rows (pre-gate RLS) and without a next_72h row", async () => {
  await withFakeFrom(
    { latest_powder_probabilities: { data: [], error: null } },
    async () => {
      assert.strictEqual(await getPowderProbabilities("r1"), null);
    }
  );
  await withFakeFrom(
    { latest_powder_probabilities: { data: [{ ...POWDER_ROW, window_kind: "best_7d" }], error: null } },
    async () => {
      assert.strictEqual(await getPowderProbabilities("r1"), null);
    }
  );
});

test("getPowderProbabilities groups same-run windows and drops a best_7d row from another run", async () => {
  await withFakeFrom(
    {
      latest_powder_probabilities: {
        data: [
          { ...POWDER_ROW, window_kind: "next_72h" },
          { ...POWDER_ROW, window_kind: "best_7d", p_ge_8in: 0.75 },
        ],
        error: null,
      },
    },
    async () => {
      const result = await getPowderProbabilities("r1");
      assert.strictEqual(result?.next72h.p_ge_8in, 0.25);
      assert.strictEqual(result?.best7d?.p_ge_8in, 0.75);
      assert.strictEqual(result?.horizon_start_at, "2026-10-12T08:00:00Z");
    }
  );
  await withFakeFrom(
    {
      latest_powder_probabilities: {
        data: [
          { ...POWDER_ROW, window_kind: "next_72h" },
          { ...POWDER_ROW, window_kind: "best_7d", model_init_at: "2026-10-11T18:00:00Z" },
        ],
        error: null,
      },
    },
    async () => {
      const result = await getPowderProbabilities("r1");
      assert.ok(result);
      assert.strictEqual(result?.best7d, null);
    }
  );
});

test("getResortBySlug returns the stitched resort when every query succeeds", async () => {
  await withFakeFrom(
    {
      resorts: { data: { id: "r1", slug: "breckenridge", name: "Breckenridge" }, error: null },
      latest_snow_reports: { data: { resort_id: "r1", base_depth: 40 }, error: null },
      cams: { data: [{ id: "c1", resort_id: "r1", name: "Peak 8" }], error: null },
    },
    async () => {
      const result = await getResortBySlug("breckenridge");
      assert.ok(result);
      assert.strictEqual(result?.name, "Breckenridge");
      assert.strictEqual(result?.snow_report?.base_depth, 40);
      assert.strictEqual(result?.cams.length, 1);
    }
  );
});

test("getAllResorts paginates cams past PostgREST's 1,000-row ceiling", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const manyCams = Array.from({ length: 1005 }, (_, i) => ({
    id: `cam-${String(i).padStart(4, "0")}`,
    resort_id: "r1",
    name: `Cam ${i}`,
    embed_type: "image",
    embed_url: `https://cams.example/${i}.jpg`,
    is_active: true,
  }));
  const rows: Record<CatalogTable, Result> = {
    resorts: {
      data: [{ id: "r1", name: "Breckenridge", slug: "breckenridge", state: "CO", country: "US", region: "Colorado Rockies", lat: 39.48, lng: -106.07, cond_rating: "good", is_active: true }],
      error: null,
    },
    latest_snow_reports: { data: [{ resort_id: "r1", base_depth: 40, updated_at: "2026-10-02T12:00:00Z" }], error: null },
    cams: { data: manyCams, error: null },
  };
  let camQueries = 0;
  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(rows, async () => {
      const list = await getAllResorts();
      assert.strictEqual(list[0]?.cams.length, 1005);
      assert.strictEqual(camQueries, 2);
    }, { onQuery: (t) => { if (t === "cams") camQueries += 1; } });
  });
});

// ─────────────────────────────────────────────────────────────
// getLatestSnowpackDays (audit #4): which day's station reading each SNOTEL
// report carries. Its own read, never part of the catalogue's query set
// (withFakeFrom above throws on any table a test does not stub, so the
// getAllResorts tests would fail if the catalogue started reading it).
// ─────────────────────────────────────────────────────────────

async function withQuietWarnings(fn: (warnings: unknown[][]) => Promise<void>) {
  const original = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...args: unknown[]) => { warnings.push(args); };
  try {
    await fn(warnings);
  } finally {
    console.warn = original;
  }
}

test("getLatestSnowpackDays groups station days per resort, reads past the 1,000-row page and is cached 15 minutes", async () => {
  const incrementalCache = new FakeIncrementalCache();
  // 1,001 rows in the query's own order (resort, then newest day first): two pages.
  const filler = Array.from({ length: 999 }, (_, i) => ({ resort_id: `z${String(i).padStart(4, "0")}`, date: "2026-12-07", station_id: "1:XX:SNTL", created_at: "2026-12-08T11:15:00+00:00" }));
  const rows = [
    { resort_id: "alta", date: "2026-12-07", station_id: "766:UT:SNTL", created_at: "2026-12-08T11:15:02+00:00" },
    { resort_id: "alta", date: "2026-12-06", station_id: "766:UT:SNTL", created_at: "2026-12-07T11:15:03+00:00" },
    ...filler,
  ];
  let queries = 0;
  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom({ snowpack_daily: { data: rows, error: null } }, async () => {
      const before = Date.now();
      const index = await getLatestSnowpackDays();
      assert.deepStrictEqual(index.byResort.alta, [
        { date: "2026-12-07", stationId: "766:UT:SNTL", createdAt: "2026-12-08T11:15:02+00:00" },
        { date: "2026-12-06", stationId: "766:UT:SNTL", createdAt: "2026-12-07T11:15:03+00:00" },
      ]);
      assert.strictEqual(Object.keys(index.byResort).length, 1000, "the row on the second page is not dropped");
      assert.ok(index.readAt && Date.parse(index.readAt) >= before - 1000 && Date.parse(index.readAt) <= Date.now());
      assert.strictEqual(queries, 2);
      assert.strictEqual(incrementalCache.onlyEntry?.value.revalidate, 900);

      const cached = await getLatestSnowpackDays();
      assert.deepStrictEqual(cached, index);
      assert.strictEqual(queries, 2, "the second call is served from the Data Cache");
    }, { onResolve: (q) => { if (q.table === "snowpack_daily") queries += 1; } });
  });
});

test("getLatestSnowpackDays reads without created_at when the column is missing", async () => {
  const selects: Array<string | null> = [];
  await withIncrementalCache(new FakeIncrementalCache(), async () => {
    await withFakeFrom(
      {
        snowpack_daily: (q) => {
          selects.push(q.columns);
          return q.columns?.includes("created_at")
            ? { data: null, error: { code: "42703", message: "column snowpack_daily.created_at does not exist" } }
            : { data: [{ resort_id: "alta", date: "2026-12-07", station_id: "766:UT:SNTL" }], error: null };
        },
      },
      async () => {
        const index = await getLatestSnowpackDays();
        assert.deepStrictEqual(index.byResort, { alta: [{ date: "2026-12-07", stationId: "766:UT:SNTL", createdAt: null }] });
      },
    );
  });
  assert.deepStrictEqual(selects, ["resort_id,date,station_id,created_at", "resort_id,date,station_id"]);
});

test("getLatestSnowpackDays never rejects: a failed read gives the empty index, is not cached, and the next call retries", async () => {
  const incrementalCache = new FakeIncrementalCache();
  await withQuietWarnings(async (warnings) => {
    await withIncrementalCache(incrementalCache, async () => {
      await withFakeFrom({ snowpack_daily: { data: null, error: { message: "statement timeout" } } }, async () => {
        assert.deepStrictEqual(await getLatestSnowpackDays(), { readAt: null, byResort: {} });
      });
      assert.strictEqual(incrementalCache.writes, 0, "a failed read must not be cached as an empty index");
      assert.strictEqual(warnings.length, 1);
      assert.match(String(warnings[0][0]), /reading days are left unknown/);

      await withFakeFrom({ snowpack_daily: { data: [{ resort_id: "alta", date: "2026-12-07", station_id: "766:UT:SNTL", created_at: null }], error: null } }, async () => {
        const retried = await getLatestSnowpackDays();
        assert.deepStrictEqual(Object.keys(retried.byResort), ["alta"]);
      });
      assert.strictEqual(incrementalCache.writes, 1);
    });
  });
});

test("getLatestSnowpackDays treats a missing table as an empty index and survives running outside Next's cache", async () => {
  await withIncrementalCache(new FakeIncrementalCache(), async () => {
    await withFakeFrom({ snowpack_daily: { data: null, error: { code: "PGRST205", message: "relation not found" } } }, async () => {
      const index = await getLatestSnowpackDays();
      assert.deepStrictEqual(index.byResort, {});
      assert.ok(index.readAt, "a missing table is a stable answer, not a failed read");
    });
  });
  // No incremental cache at all (a script or a test importing the catalogue load): unstable_cache throws, the wrapper does not.
  await withQuietWarnings(async (warnings) => {
    await withFakeFrom({ snowpack_daily: { data: [], error: null } }, async () => {
      assert.deepStrictEqual(await getLatestSnowpackDays(), { readAt: null, byResort: {} });
    });
    assert.strictEqual(warnings.length, 1);
  });
});

test("getAllResorts applies publicSnowReport: nulls open_meteo <= 0, keeps station zero and official_depth", async () => {
  const incrementalCache = new FakeIncrementalCache();
  const officialDepth = {
    minIn: 12,
    maxIn: 24,
    observedAt: "2026-12-23T16:00:00Z",
    label: "Reported base depth",
    url: "https://example-resort.com/snow",
  };
  await withIncrementalCache(incrementalCache, async () => {
    await withFakeFrom(
      {
        resorts: {
          data: [
            { id: "r-model-0", name: "Model Zero", slug: "model-zero", state: "CO", country: "US", region: "CO", lat: 39, lng: -106, cond_rating: "good", is_active: true },
            { id: "r-model-neg", name: "Model Neg", slug: "model-neg", state: "CO", country: "US", region: "CO", lat: 39, lng: -106, cond_rating: "good", is_active: true },
            { id: "r-station-0", name: "Station Zero", slug: "station-zero", state: "CO", country: "US", region: "CO", lat: 39, lng: -106, cond_rating: "good", is_active: true },
          ],
          error: null,
        },
        latest_snow_reports: {
          data: [
            { resort_id: "r-model-0", source: "open_meteo", base_depth: 0, official_depth: officialDepth },
            { resort_id: "r-model-neg", source: "open_meteo", base_depth: -2, official_depth: null },
            { resort_id: "r-station-0", source: "snotel", base_depth: 0, official_depth: officialDepth },
          ],
          error: null,
        },
        cams: { data: [], error: null },
      },
      async () => {
        const list = await getAllResorts();
        const byId = new Map(list.map((r) => [r.id, r.snow_report]));
        assert.strictEqual(byId.get("r-model-0")?.base_depth, null);
        assert.deepStrictEqual(byId.get("r-model-0")?.official_depth, officialDepth);
        assert.strictEqual(byId.get("r-model-neg")?.base_depth, null);
        assert.strictEqual(byId.get("r-station-0")?.base_depth, 0);
        assert.deepStrictEqual(byId.get("r-station-0")?.official_depth, officialDepth);
      },
    );
  });
});

test("getResortBySlug applies publicSnowReport: nulls open_meteo <= 0, keeps station zero and official_depth", async () => {
  const officialDepth = {
    minIn: 18,
    maxIn: 30,
    observedAt: "2026-12-23T16:00:00Z",
    label: "Base depth",
    url: "https://example-resort.com/conditions",
  };
  await withFakeFrom(
    {
      resorts: { data: { id: "r-model", slug: "model-resort", name: "Model Resort" }, error: null },
      latest_snow_reports: {
        data: { resort_id: "r-model", source: "open_meteo", base_depth: 0, official_depth: officialDepth },
        error: null,
      },
      cams: { data: [], error: null },
    },
    async () => {
      const result = await getResortBySlug("model-resort");
      assert.strictEqual(result?.snow_report?.base_depth, null);
      assert.deepStrictEqual(result?.snow_report?.official_depth, officialDepth);
    },
  );
  await withFakeFrom(
    {
      resorts: { data: { id: "r-station", slug: "station-resort", name: "Station Resort" }, error: null },
      latest_snow_reports: {
        data: { resort_id: "r-station", source: "snotel", base_depth: 0, official_depth: officialDepth },
        error: null,
      },
      cams: { data: [], error: null },
    },
    async () => {
      const result = await getResortBySlug("station-resort");
      assert.strictEqual(result?.snow_report?.base_depth, 0);
      assert.deepStrictEqual(result?.snow_report?.official_depth, officialDepth);
    },
  );
});
