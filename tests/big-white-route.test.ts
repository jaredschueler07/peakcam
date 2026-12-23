import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { AsyncLocalStorage } from "node:async_hooks";
import { publicHttps } from "../lib/public-https";
import { BIG_WHITE_PAGE } from "../lib/big-white.mjs";

type RouteHandler = (req: Request, ctx: { params: Promise<{ camera: string }> }) => Promise<Response>;
type UpstreamRes = { status: number; type: string; text: string };
type CachedValue = { kind: "FETCH"; data: { body?: string; headers: Record<string, string>; status: number; url: string }; revalidate: number };
type CacheEntry = { value: CachedValue; expiresAt: number };

const STEM_TO_SUFFIX: Readonly<Record<string, string>> = {
  village: "village-centre", happyvalley: "happy-valley-2", powpow: "pow", cliff: "cliff",
  bullet: "bullet", snowghost: "snow-ghost-2", blackforest: "black-forest", hwy33: "easy-street-3",
  teluspark: "telus-park-2", gemlake: "gem-lake-top", westridge: "westridge", tubepark: "tube-park-0",
};
const ALL_STEMS = Object.keys(STEM_TO_SUFFIX);
const BASE_NOW = Date.parse("2026-12-23T18:00:00Z");
const imageUrl = (stem: string, num: number) => `https://www.bigwhite.com/sites/default/files/${stem}_${num}.jpg`;
const htmlRes = (text: string, type = "text/html; charset=utf-8", status = 200): UpstreamRes => ({ status, type, text });
const panel = (suffix: string, src: string, alt = suffix) =>
  `<article class="webcam-panel" about="/mountain-conditions/webcams/${suffix}"><img src="${src}" alt="${alt}" /></article>`;
const buildHtml = (num: number, stems: readonly string[] = ALL_STEMS) =>
  stems.map((s) => panel(STEM_TO_SUFFIX[s], imageUrl(s, num), s)).join("\n");

class FakeCache {
  entries = new Map<string, CacheEntry>();
  writes = 0;
  isOnDemandRevalidate = false;
  async generateCacheKey(key: string) { return key; }
  async get(key: string) {
    const entry = this.entries.get(key);
    return entry ? { value: entry.value, isStale: Date.now() >= entry.expiresAt } : null;
  }
  async set(key: string, value: CachedValue) {
    this.writes += 1;
    this.entries.set(key, { value, expiresAt: Date.now() + value.revalidate * 1000 });
  }
  mutateBody(patch: Record<string, unknown>) {
    const [[key, entry]] = this.entries.entries();
    const body = JSON.stringify({ ...(JSON.parse(entry.value.data.body ?? "{}") as Record<string, unknown>), ...patch });
    this.entries.set(key, { ...entry, value: { ...entry.value, data: { ...entry.value.data, body } } });
  }
}

let GET: RouteHandler;
let workAsyncStorage: (typeof import("next/dist/server/app-render/work-async-storage.external"))["workAsyncStorage"];
const origRequest = publicHttps.request;
const origBytes = publicHttps.bytes;
const makeStore = (cache: FakeCache) => ({
  isStaticGeneration: false, incrementalCache: cache, nextFetchId: 1,
  route: "/cam-frames/big-white/[camera]", pendingRevalidates: {} as Record<string, Promise<unknown>>,
});
const callRoute = (camera: string, query = "") =>
  GET(new Request(`https://peakcam.test/cam-frames/big-white/${encodeURIComponent(camera)}${query ? `?${query}` : ""}`), { params: Promise.resolve({ camera }) });

async function runGet(cache: FakeCache, camera: string, query = "") {
  const store = makeStore(cache);
  const res = await workAsyncStorage.run(store as never, () => callRoute(camera, query));
  return { res, settle: () => Promise.allSettled(Object.values(store.pendingRevalidates)) };
}
async function get(cache: FakeCache, camera: string, query = "") {
  const { res, settle } = await runGet(cache, camera, query);
  await settle();
  return res;
}

async function assertEmpty(res: Response, status: number, label: string) {
  assert.equal(res.status, status, label);
  assert.equal(res.headers.get("cache-control"), "no-store", label);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", label);
  assert.equal(res.headers.get("location"), null, label);
  assert.equal(await res.text(), "", label);
}
async function assertRedirect(res: Response, target: string, label: string) {
  assert.equal(res.status, 307, label);
  assert.equal(res.headers.get("location"), target, label);
  assert.equal(res.headers.get("cache-control"), "public, max-age=60, s-maxage=120", label);
  assert.equal(res.headers.get("x-content-type-options"), "nosniff", label);
  assert.equal(res.headers.get("set-cookie"), null, label);
  assert.equal(await res.text(), "", label);
}

before(async () => {
  const blockLive = async (): Promise<never> => { throw new Error("live provider access disabled"); };
  publicHttps.request = blockLive;
  publicHttps.bytes = blockLive;
  (globalThis as typeof globalThis & { AsyncLocalStorage?: typeof AsyncLocalStorage }).AsyncLocalStorage ??= AsyncLocalStorage;
  ({ workAsyncStorage } = await import("next/dist/server/app-render/work-async-storage.external"));
  ({ GET } = await import("../app/cam-frames/big-white/[camera]/route"));
});
after(() => {
  publicHttps.request = origRequest;
  publicHttps.bytes = origBytes;
});

test("unknown camera keys return 404 no-store without network or cache writes", async (t) => {
  const cache = new FakeCache();
  const requests = t.mock.method(publicHttps, "request", async () => { throw new Error("unexpected fetch"); });
  for (const bad of ["unknown", "", "VILLAGE", "village ", "../village", "blackforest_505.jpg", "__proto__", "constructor", "toString", "hasOwnProperty", "village?x=1", "<script>"]) {
    await assertEmpty(await get(cache, bad, "_t=123"), 404, bad);
  }
  assert.equal(requests.mock.callCount(), 0);
  assert.equal(cache.writes, 0);
});

test("overlapping cold requests across all 12 stems coalesce into one cached fetch", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  const cache = new FakeCache();
  let release!: (value: UpstreamRes) => void;
  let calls = 0;
  t.mock.method(publicHttps, "request", async (url: URL, init: { signal: AbortSignal; headers: Record<string, string>; maxBytes?: number }) => {
    calls += 1;
    assert.equal(url.href, BIG_WHITE_PAGE);
    assert.ok(init.signal instanceof AbortSignal);
    assert.equal(init.maxBytes, 512 * 1024);
    assert.equal(init.headers["Accept-Encoding"], "identity");
    return new Promise<UpstreamRes>((resolve) => { release = resolve; });
  });
  const store = makeStore(cache);
  const pending = workAsyncStorage.run(store as never, () =>
    Promise.all(ALL_STEMS.map((stem, i) => callRoute(stem, i % 2 === 0 ? `_t=${i}&extra=1` : ""))),
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(calls, 1);
  release(htmlRes(buildHtml(505)));
  const responses = await pending;
  await Promise.allSettled(Object.values(store.pendingRevalidates));
  assert.equal(calls, 1);
  assert.equal(cache.entries.size, 1);
  for (let i = 0; i < ALL_STEMS.length; i += 1) await assertRedirect(responses[i], imageUrl(ALL_STEMS[i], 505), ALL_STEMS[i]);
  t.mock.timers.tick(60_000);
  await assertRedirect(await get(cache, "blackforest", "_t=99&redirect=https://evil.invalid"), imageUrl("blackforest", 505), "repeat");
  assert.equal(calls, 1);
});

test("non-200 statuses, non-HTML types, and upstream errors return 503 no-store without caching", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  t.mock.method(console, "error", () => {});
  const cases: Array<() => Promise<UpstreamRes>> = [
    ...[301, 302, 307, 308, 403, 404, 500, 503].map((s) => async () => htmlRes(buildHtml(1), "text/html", s)),
    ...["", "text/plain; charset=utf-8", "application/json", "image/jpeg", "text/htmlish"].map((ct) => async () => htmlRes(buildHtml(1), ct, 200)),
    async () => { throw Object.assign(new Error("timeout SECRET=abc"), { name: "TimeoutError" }); },
    async () => { throw new Error("Response too large"); },
    async () => { throw new Error("Unexpected encoding"); },
    async () => { throw new Error("Non-public destination"); },
  ];
  for (let i = 0; i < cases.length; i += 1) {
    const cache = new FakeCache();
    const mock = t.mock.method(publicHttps, "request", cases[i]);
    await assertEmpty(await get(cache, "blackforest", "_t=42&note=raw"), 503, `case ${i}`);
    mock.mock.restore();
    assert.equal(cache.writes, 0, `case ${i}`);
  }
});

test("empty or malformed HTML is never cached, and valid XHTML retry succeeds", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  const cache = new FakeCache();
  const payloads = [
    "", "   ", "<html><body>maintenance</body></html>",
    panel("black-forest", "http://www.bigwhite.com/sites/default/files/blackforest_1.jpg"),
    panel("black-forest", "https://www.bigwhite.com/sites/default/files/blackforest_1.jpg?evil=1"),
    panel("black-forest", imageUrl("village", 1)),
    panel("black-forest", "https://evil.invalid/sites/default/files/blackforest_1.jpg"),
    buildHtml(601),
  ];
  let idx = 0;
  t.mock.method(publicHttps, "request", async () => htmlRes(payloads[idx++], "application/xhtml+xml; charset=utf-8"));
  for (let i = 0; i < payloads.length - 1; i += 1) {
    await assertEmpty(await get(cache, "blackforest"), 503, `payload ${i}`);
    assert.equal(cache.writes, 0, `payload ${i}`);
  }
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 601), "retry");
  assert.equal(cache.writes, 1);
});

test("partial manifest redirects present cameras and returns 503 for missing known camera", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  const cache = new FakeCache();
  let calls = 0;
  t.mock.method(publicHttps, "request", async () => { calls += 1; return htmlRes(buildHtml(700, ALL_STEMS.filter((s) => s !== "gemlake"))); });
  await assertRedirect(await get(cache, "village"), imageUrl("village", 700), "present");
  await assertEmpty(await get(cache, "gemlake", "token=secret"), 503, "missing");
  assert.equal(calls, 1);
});

test("stale manifest serves during SWR then expires past absolute fetchedAt age", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  t.mock.method(console, "error", () => {});
  const cache = new FakeCache();
  let calls = 0;
  let mode: 101 | 202 | 303 | "fail" = 101;
  t.mock.method(publicHttps, "request", async () => {
    calls += 1;
    await Promise.resolve();
    if (mode === "fail") throw new Error("upstream down");
    return htmlRes(buildHtml(mode));
  });
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 101), "fill");
  t.mock.timers.tick(180_000);
  mode = 202;
  const swr = await runGet(cache, "blackforest");
  await assertRedirect(swr.res, imageUrl("blackforest", 101), "swr");
  await swr.settle();
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 202), "afterSwr");
  t.mock.timers.tick(301_000);
  mode = "fail";
  await assertEmpty(await get(cache, "blackforest"), 503, "expired");
  t.mock.timers.tick(5_000);
  mode = 303;
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 303), "recovered");
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 303), "warm");
  assert.equal(calls, 4);
});

test("tampered cached manifest entries fail closed and refresh instead of redirecting", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: BASE_NOW });
  const cache = new FakeCache();
  let calls = 0;
  let failUpstream = false;
  t.mock.method(publicHttps, "request", async () => {
    calls += 1;
    if (failUpstream) throw new Error("upstream unavailable");
    return htmlRes(buildHtml(calls * 11));
  });
  await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", 11), "initial");
  const patches: Array<Record<string, unknown>> = [
    { fetchedAt: BASE_NOW + 120_000 },
    { fetchedAt: BASE_NOW, frames: { blackforest: "https://evil.invalid/blackforest_99.jpg" } },
    { fetchedAt: BASE_NOW, frames: { blackforest: imageUrl("village", 99) } },
  ];
  for (let i = 0; i < patches.length; i += 1) {
    cache.mutateBody(patches[i]);
    await assertRedirect(await get(cache, "blackforest"), imageUrl("blackforest", (i + 2) * 11), `patch ${i}`);
  }
  failUpstream = true;
  await assertEmpty(await get(cache, "blackforest"), 503, "tampered while down");
  assert.equal(calls, 5);
});
