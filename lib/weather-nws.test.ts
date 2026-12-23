import { before, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import type { unstable_cache as UnstableCache } from "next/cache";
import { NWS_USER_AGENT } from "./nws-config";
import {
  NWS_ATTEMPT_TIMEOUT_MS, NWS_BACKOFF_BASE_MS, NWS_FORECAST_REVALIDATE_SECONDS, NWS_MAX_BYTES,
  NWS_POINTS_REVALIDATE_SECONDS, NWS_TOTAL_TIMEOUT_MS, NwsRequestError, createNwsClient,
  formatNwsError, parseNwsUrl, type NwsRequestFn,
} from "./weather-nws";

let unstable_cache: typeof UnstableCache;
before(async () => {
  (globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage ??= AsyncLocalStorage;
  ({ unstable_cache } = await import("next/cache"));
});

const POINTS_URL = "https://api.weather.gov/points/39.7000,-105.8000";
const FORECAST_URL = "https://api.weather.gov/gridpoints/BOU/5,12/forecast";
const HOURLY_URL = "https://api.weather.gov/gridpoints/BOU/5,12/forecast/hourly";
const GRID_URL = "https://api.weather.gov/gridpoints/BOU/5,12";
const OTHER_URL = "https://api.weather.gov/gridpoints/SLC/90,40/forecast";
const okJson = (data: unknown) => ({ status: 200, text: JSON.stringify(data) });
const timeoutErr = (msg = "Request timed out") => Object.assign(new Error(msg), { name: "TimeoutError" });
function makeClock() {
  let now = 1_000_000;
  const sleeps: number[] = [];
  return { now: () => now, advance: (ms: number) => { now += ms; }, sleep: async (ms: number) => { sleeps.push(ms); now += ms; }, sleeps };
}
class FakeCache {
  entries = new Map<string, { value: { kind: "FETCH"; data: unknown; revalidate: number }; expiresAt: number }>();
  writes = 0; isOnDemandRevalidate = false;
  async generateCacheKey(key: string) { return key; }
  async get(key: string) { const e = this.entries.get(key); return e ? { value: e.value, isStale: Date.now() >= e.expiresAt } : null; }
  async set(key: string, value: { kind: "FETCH"; data: unknown; revalidate: number }) {
    this.writes += 1; this.entries.set(key, { value, expiresAt: Date.now() + value.revalidate * 1000 });
  }
  expireWhere(pred: (revalidate: number) => boolean) { for (const e of this.entries.values()) if (pred(e.value.revalidate)) e.expiresAt = 0; }
}

test("parseNwsUrl preserves strict URL rules and 24h points / 1h forecast+grid TTLs", () => {
  for (const ok of [POINTS_URL, FORECAST_URL, HOURLY_URL, GRID_URL]) assert.equal(parseNwsUrl(ok).href, ok);
  for (const bad of [
    `${GRID_URL}?x=1`, `${GRID_URL}#frag`, GRID_URL.replace("gov", "gov:8123"), GRID_URL.replace("api.", "user@api."),
    "https://elsewhere.example/points/39.7000,-105.8000", "http://api.weather.gov/points/39.7000,-105.8000",
  ]) assert.throws(() => parseNwsUrl(bad), /Invalid NWS/);
  assert.equal(NWS_POINTS_REVALIDATE_SECONDS, 86_400);
  assert.equal(NWS_FORECAST_REVALIDATE_SECONDS, 3_600);
});

test("timeout, 5xx, and network errors retry once with jitter and bounded total budget", async (t) => {
  const warnings: string[] = []; const timeouts: number[] = [];
  const origTimeout = AbortSignal.timeout.bind(AbortSignal);
  t.mock.method(console, "warn", (...args: unknown[]) => warnings.push(args.join(" ")));
  t.mock.method(AbortSignal, "timeout", (ms: number) => { timeouts.push(ms); return origTimeout(ms); });
  const clock = makeClock(); const jitter = [0, 1, 0.5]; let calls = 0;
  const client = createNwsClient({
    request: async (_url, init) => {
      assert.equal(init.headers["User-Agent"], NWS_USER_AGENT);
      assert.equal(init.maxBytes, NWS_MAX_BYTES);
      assert.ok(init.signal instanceof AbortSignal);
      calls += 1;
      if (calls === 1) { clock.advance(NWS_ATTEMPT_TIMEOUT_MS); throw timeoutErr(); }
      if (calls === 2) { clock.advance(200); return okJson({ ok: true }); }
      if (calls === 3 || calls === 4) { clock.advance(50); return { status: calls === 3 ? 503 : 502, text: "" }; }
      if (calls === 5) throw new Error("Destination lookup failed");
      return okJson({ netRecovered: true });
    },
    now: clock.now, sleep: clock.sleep, random: () => jitter.shift() ?? 0.5,
  });
  assert.deepEqual(await client.load(FORECAST_URL), { ok: true });
  assert.equal(warnings.length, 0);
  assert.deepEqual(timeouts, [NWS_ATTEMPT_TIMEOUT_MS, NWS_TOTAL_TIMEOUT_MS - NWS_ATTEMPT_TIMEOUT_MS - clock.sleeps[0]]);
  await assert.rejects(client.load(GRID_URL), (err: unknown) => {
    assert.ok(err instanceof NwsRequestError && err.kind === "http_5xx" && err.status === 502 && err.attempts === 2);
    assert.match(formatNwsError(err), /NWS grid http_5xx status=502 after 2 attempts/);
    return true;
  });
  assert.deepEqual(await client.load(POINTS_URL), { netRecovered: true });
  assert.equal(calls, 6);
  assert.notEqual(clock.sleeps[0], clock.sleeps[1]);
  assert.ok(clock.sleeps.every((ms) => ms > 0 && ms <= NWS_BACKOFF_BASE_MS * 2));

  const tight = makeClock(); let tightCalls = 0;
  const tightClient = createNwsClient({
    request: async () => { tightCalls += 1; tight.advance(NWS_TOTAL_TIMEOUT_MS - 500); throw timeoutErr(); },
    now: tight.now, sleep: tight.sleep, random: () => 0.5,
  });
  await assert.rejects(tightClient.load(HOURLY_URL), (e: unknown) => e instanceof NwsRequestError && e.kind === "timeout" && e.attempts === 1);
  assert.equal(tightCalls, 1);
});

test("rate limits, permanent HTTP/JSON, and SSRF/TLS errors never retry or block other resorts", async () => {
  const clock = makeClock();
  const seq: Array<number | Error | { status: number; text: string }> = [
    429, 503, 503, 503, 503, 503, 503, 302, 400, 403, 404, 422,
    new Error("Non-public destination"), new Error("Response too large"), new Error("Unexpected encoding"),
    Object.assign(new Error("Hostname mismatch"), { code: "ERR_TLS_CERT_ALTNAME_INVALID" }),
    { status: 200, text: "{bad json" }, okJson({ unrelated: true }),
  ];
  let idx = 0;
  const request: NwsRequestFn = async () => {
    const next = seq[idx++]; if (next instanceof Error) throw next;
    return typeof next === "number" ? { status: next, text: "" } : next;
  };
  const client = createNwsClient({ request, now: clock.now, sleep: clock.sleep, random: () => 0.5 });
  assert.equal("getLastGood" in client, false);
  await assert.rejects(client.load(FORECAST_URL), (e: unknown) => e instanceof NwsRequestError && e.kind === "rate_limit" && e.attempts === 1);
  assert.equal(clock.sleeps.length, 0);
  for (let i = 0; i < 3; i++) await assert.rejects(client.load(FORECAST_URL), (e: unknown) => e instanceof NwsRequestError && e.attempts === 2);
  for (let i = 0; i < 10; i++) await assert.rejects(client.load(FORECAST_URL), (e: unknown) => e instanceof NwsRequestError && e.attempts === 1);
  assert.deepEqual(await client.load(OTHER_URL), { unrelated: true });
  assert.equal(idx, seq.length);
});

test("single-flight dedupes overlapping loads; unstable_cache keeps stale entries and never caches null", async (t) => {
  const { workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external");
  const errors: string[] = [];
  t.mock.method(console, "error", (...args: unknown[]) => errors.push(args.map((a) => (a instanceof Error ? a.message : String(a))).join(" ")));
  let release!: (value: { status: number; text: string }) => void; let pointsCalls = 0, forecastCalls = 0;
  const clock = makeClock();
  const client = createNwsClient({
    request: async (url) => {
      if (url.pathname.startsWith("/points/")) { pointsCalls += 1; return okJson({ gridId: "BOU" }); }
      forecastCalls += 1;
      if (forecastCalls <= 2) throw timeoutErr("cold stall");
      if (forecastCalls === 3) return new Promise((resolve) => { release = resolve; });
      clock.advance(NWS_ATTEMPT_TIMEOUT_MS); throw timeoutErr("refresh stall");
    },
    now: clock.now, sleep: clock.sleep, random: () => 0.5,
  });
  assert.deepEqual(await Promise.all([client.load(POINTS_URL), client.load(POINTS_URL)]), [{ gridId: "BOU" }, { gridId: "BOU" }]);
  assert.equal(pointsCalls, 1);
  const cachedPoints = unstable_cache(client.load, ["test:pts"], { revalidate: NWS_POINTS_REVALIDATE_SECONDS });
  const cachedForecast = unstable_cache(client.load, ["test:fc"], { revalidate: NWS_FORECAST_REVALIDATE_SECONDS });
  const cache = new FakeCache();
  const g = globalThis as typeof globalThis & { __incrementalCache?: unknown };
  const prev = g.__incrementalCache; g.__incrementalCache = cache;
  const inStore = <T>(fn: () => Promise<T>) => workAsyncStorage.run({ isStaticGeneration: true, incrementalCache: cache, nextFetchId: 1, route: "/resorts/test" } as never, fn);
  try {
    await assert.rejects(inStore(() => cachedForecast(FORECAST_URL)), NwsRequestError);
    assert.equal(cache.writes, 0);
    await inStore(() => cachedPoints(POINTS_URL));
    const pending = inStore(() => cachedForecast(FORECAST_URL));
    await new Promise((r) => setImmediate(r)); release(okJson({ fresh: 1 }));
    assert.deepEqual(await pending, { fresh: 1 }); assert.equal(cache.writes, 2);
    cache.expireWhere((rev) => rev === NWS_FORECAST_REVALIDATE_SECONDS);
    await inStore(() => cachedPoints(POINTS_URL)); assert.equal(pointsCalls, 2);
    assert.deepEqual(await inStore(() => cachedForecast(FORECAST_URL)), { fresh: 1 });
    assert.equal(cache.writes, 2);
    assert.match(errors.join(" "), /NWS forecast timeout after 2 attempts/);
  } finally {
    if (prev === undefined) delete g.__incrementalCache; else g.__incrementalCache = prev;
  }
});
