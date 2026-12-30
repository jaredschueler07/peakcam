import { test } from "node:test";
import assert from "node:assert/strict";
import { safeHttpsUrl } from "./public";
import type { DepthSource } from "./types";
import {
  DEFAULT_DOMAIN_DELAY_MS, DEPTH_USER_AGENT, MissingDepthTableError, SKIP_RECENT_MS,
  formatDepthSummary, shouldRunOfficialDepthSync, syncOfficialDepths,
  type DepthActiveResort, type DepthExistingRow, type DepthSyncResult,
} from "./sync";

const NOW_ISO = "2026-12-23T18:00:00.000Z";
const NOW_MS = Date.parse(NOW_ISO);
const SECRET = "SECRET_TOKEN_DO_NOT_LOG_123";
const CANARY = "UNTRUSTED_BODY_CANARY_987";
const mkSrc = (o: Partial<DepthSource> = {}): DepthSource => ({
  slug: "alta", url: "https://alta.example.test/snow-report",
  parse: () => ({ minIn: 48, maxIn: 56, observedAt: "2026-12-23T16:00:00Z", label: "Base" }), ...o,
});
const mkResorts = (slugs: string[]): DepthActiveResort[] =>
  slugs.map((slug, i) => ({ id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`, slug }));
const mockFetch = (fn: (u: URL, init?: RequestInit) => Response | Promise<Response>) => {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    calls.push({ url, init });
    return await fn(new URL(url), init);
  };
  return { fetchImpl, calls };
};
const txt = (body: string, status = 200, headers: Record<string, string> = {}) => new Response(body, { status, headers });
const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
const get = (results: DepthSyncResult[], slug: string) => {
  const r = results.find((x) => x.slug === slug);
  assert.ok(r, `missing result for ${slug}`);
  return r;
};

test("pinned PDF reports keep binary bytes, reject substitutions and obey size and robots limits", async () => {
  const bytes = Buffer.from("%PDF-1.4\n%\x00\x80\xff\xc2\xa0\x0a%%EOF", "latin1");
  const seen: string[] = [];
  const source = mkSrc({
    feedUrl: "https://alta.example.test/slopes.pdf", format: "pdf",
    parse: body => {
      seen.push(body);
      return { minIn: 15, maxIn: 20, label: "Average base", observedAt: NOW_ISO };
    },
  });
  async function check(mime: string, data = bytes, limit = 1024, denied = false) {
    const { fetchImpl, calls } = mockFetch(url => url.pathname === "/robots.txt"
      ? txt(denied ? "User-agent: *\nDisallow: /slopes.pdf" : "")
      : new Response(new Uint8Array(data), { headers: { "Content-Type": mime } }));
    const result = await syncOfficialDepths({ sources:[source], dryRun:true, now:()=>new Date(NOW_ISO),
      sleep:async()=>{}, log:()=>{}, maxBodyBytes:limit, fetchImpl });
    const row = result.results[0];
    if (denied) assert.equal(calls.length, 1);
    else assert.equal(new Headers(calls.at(-1)?.init?.headers).get("accept"), "application/pdf");
    return row.status === "failed" ? row.reason : row.status;
  }
  assert.equal(await check("application/pdf"), "dry_run_ok");
  assert.equal(await check("text/html"), "invalid_data");
  assert.equal(await check("application/pdf", Buffer.from("<html>offline</html>")), "invalid_data");
  assert.equal(await check("application/pdf", bytes, bytes.length - 1), "too_large");
  assert.equal(await check("application/pdf", bytes, 1024, true), "robots");
  assert.deepEqual(seen, [bytes.toString("latin1")]);
});

test("shouldRunOfficialDepthSync allows only full unfiltered non-dry runs", () => {
  assert.equal(shouldRunOfficialDepthSync({ dryRun: false, onlySlug: null, onlyState: null, onlyList: null }), true);
  assert.equal(shouldRunOfficialDepthSync({ dryRun: false, onlySlug: null, onlyState: null, onlyList: [] }), true);
  for (const f of [
    { dryRun: true, onlySlug: null, onlyState: null, onlyList: null },
    { dryRun: false, onlySlug: "alta", onlyState: null, onlyList: null },
    { dryRun: false, onlySlug: null, onlyState: "UT", onlyList: null },
    { dryRun: false, onlySlug: null, onlyState: null, onlyList: ["alta"] },
  ]) assert.equal(shouldRunOfficialDepthSync(f), false);
});

test("exports safeHttpsUrl and validates URLs, timestamps, ranges, labels, and staleness distinctly", async () => {
  assert.equal(safeHttpsUrl("https://www.mtbachelor.com/the-mountain/mountain-report/"), "https://www.mtbachelor.com/the-mountain/mountain-report/");
  assert.equal(safeHttpsUrl("http://a.example.test/s"), null);
  assert.equal(safeHttpsUrl("https://u:p@a.example.test/s"), null);
  assert.equal(safeHttpsUrl("https://localhost/s"), null);
  assert.equal(safeHttpsUrl("https://127.0.0.1/s"), null);
  const { fetchImpl, calls } = mockFetch((u) => (u.pathname === "/robots.txt" ? txt("", 404) : txt("ok")));
  const badSrc: [string, Partial<DepthSource>, string, RegExp][] = [
    ["http", { url: "http://a.example.test/s" }, "invalid_source", /HTTPS/i],
    ["creds", { url: "https://u:p@a.example.test/s" }, "invalid_source", /HTTPS/i],
    ["local", { url: "https://localhost/s" }, "invalid_source", /HTTPS/i],
    ["ip", { url: "https://127.0.0.1/s" }, "invalid_source", /HTTPS/i],
    ["bad-feed", { url: "https://a.example.test/s", feedUrl: "https://localhost/f" }, "invalid_source", /HTTPS/i],
    ["no-sec", { parse: () => ({ minIn: 10, maxIn: 12, observedAt: "2026-12-23T16:00Z", label: "Base" }) }, "invalid_data", /timestamp/i],
    ["undated", { parse: () => ({ minIn: 10, maxIn: 12, observedAt: "", label: "Base" }) }, "invalid_data", /timestamp/i],
    ["stale", { parse: () => ({ minIn: 10, maxIn: 12, observedAt: "2026-12-22T05:59:59Z", label: "Base" }) }, "stale", /stale|36h/i],
    ["stale-bad", { parse: () => ({ minIn: 30, maxIn: 20, observedAt: "2026-12-22T05:59:59Z", label: "Base" }) }, "invalid_data", /invalid depth/i],
    ["future", { parse: () => ({ minIn: 10, maxIn: 12, observedAt: "2026-12-23T18:15:01Z", label: "Base" }) }, "invalid_data", /future/i],
    ["range", { parse: () => ({ minIn: 30, maxIn: 20, observedAt: NOW_ISO, label: "Base" }) }, "invalid_data", /invalid depth/i],
    ["label", { parse: () => ({ minIn: 10, maxIn: 20, observedAt: NOW_ISO, label: "Base\nX" }) }, "invalid_data", /invalid depth/i],
  ];
  const summary = await syncOfficialDepths({
    sources: badSrc.map(([slug, o]) => mkSrc({ slug, url: "https://a.example.test/s", ...o })),
    dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
  });
  for (const [slug, , reason, detailRe] of badSrc) {
    const r = get(summary.results, slug) as { status: string; reason?: string; detail?: string };
    assert.equal(r.status, "failed", slug);
    assert.equal(r.reason, reason, slug);
    assert.match(r.detail ?? "", detailRe, slug);
  }
  assert.equal(summary.failuresByReason.stale, 1);
  assert.equal(summary.failuresByReason.invalid_data, 6);
  assert.equal(summary.failuresByReason.invalid_source, 5);
  assert.ok(!calls.some((c) => c.url.includes("localhost") || c.url.includes("127.0.0.1")));
});

test("fetches feedUrl without credential headers, upserts resort_depths only, and rejects duplicates", async () => {
  const logs: string[] = [];
  const written: unknown[] = [];
  const { fetchImpl, calls } = mockFetch((u, init) => {
    if (u.hostname === "sb.example.test") {
      if (init?.method !== "POST") return json([]);
      assert.equal(u.pathname + u.search, "/rest/v1/resort_depths?on_conflict=resort_id");
      const body = JSON.parse(String(init.body)); written.push(body); return json([body], 201);
    }
    return u.pathname === "/robots.txt" ? txt("User-agent: *\nAllow: /api/\n") : json({ base: 48, upper: 56 });
  });
  const summary = await syncOfficialDepths({
    sources: [
      mkSrc({ feedUrl: "https://feed.example.test/api/d.json", parse: (b) => ({ minIn: JSON.parse(b).base, maxIn: JSON.parse(b).upper, observedAt: "2026-12-23T17:00:00Z", label: " Main Base " }) }),
      mkSrc({ slug: "dup" }), mkSrc({ slug: "dup", url: "https://dup.example.test/s" }),
    ],
    activeResorts: mkResorts(["alta", "dup"]), supabase: { url: "https://sb.example.test", serviceKey: SECRET },
    now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: (l) => logs.push(l),
  });
  assert.equal(get(summary.results, "alta").status, "upserted");
  assert.equal(summary.results.filter((r) => r.slug === "dup" && r.status === "failed" && r.reason === "invalid_source").length, 2);
  assert.deepEqual(written, [{ resort_id: "00000000-0000-4000-8000-000000000001", min_in: 48, max_in: 56, observed_at: "2026-12-23T17:00:00.000Z", fetched_at: NOW_ISO, label: "Main Base", source_url: "https://alta.example.test/snow-report" }]);
  const resortCalls = calls.filter((c) => c.url.includes("feed.example.test"));
  assert.equal(resortCalls.length, 2);
  for (const c of resortCalls) {
    const h = new Headers(c.init?.headers);
    assert.equal(c.init?.redirect, "error");
    assert.equal(h.get("User-Agent"), DEPTH_USER_AGENT);
    assert.ok(!h.has("authorization") && !h.has("apikey") && !h.has("cookie") && c.init?.signal);
  }
  assert.ok(!logs.join("\n").includes(SECRET));
  assert.match(formatDepthSummary(summary, false), /1 upserted, failures: invalid_source 2\./);
});

test("robots fail closed, error classes stay distinct, and body/secret canaries never leak", async () => {
  const logs: string[] = [];
  const cases: { slug: string; robots?: () => Response | Promise<Response>; run?: () => Response | Promise<Response>; parse?: DepthSource["parse"]; reason: string }[] = [
    { slug: "r-dis", robots: () => txt("User-agent: PeakCam\nDisallow: /snow\n"), reason: "robots" },
    { slug: "r-401", robots: () => txt(CANARY, 401), reason: "robots" },
    { slug: "r-403", robots: () => txt(CANARY, 403), reason: "robots" },
    { slug: "r-5xx", robots: () => txt("err", 503), reason: "robots" },
    { slug: "r-3xx", robots: () => new Response(null, { status: 302 }), reason: "robots" },
    { slug: "r-big", robots: () => txt("x".repeat(205_000)), reason: "robots" },
    { slug: "r-net", robots: () => Promise.reject(new TypeError("fail")), reason: "network" },
    { slug: "redir", run: () => new Response(CANARY, { status: 301 }), reason: "redirect" },
    { slug: "redir-err", run: () => Promise.reject(Object.assign(new TypeError("fail"), { cause: new Error("redirect refused") })), reason: "redirect" },
    { slug: "blk-403", run: () => txt(CANARY, 403), reason: "blocked" },
    { slug: "blk-cf", run: () => txt(`Just a moment ${CANARY}`, 200, { "cf-mitigated": "challenge" }), reason: "blocked" },
    { slug: "http-500", run: () => txt(CANARY, 500), reason: "http" },
    { slug: "timeout", run: () => Promise.reject(Object.assign(new Error("aborted"), { name: "TimeoutError" })), reason: "timeout" },
    { slug: "big-hdr", run: () => txt("hi", 200, { "content-length": "5000" }), reason: "too_large" },
    { slug: "big-body", run: () => txt("x".repeat(1500)), reason: "too_large" },
    { slug: "empty", run: () => txt("  "), reason: "parse_empty" },
    { slug: "p-null", run: () => txt(CANARY), parse: () => null, reason: "parse_empty" },
    { slug: "p-err", run: () => txt(CANARY), parse: () => { throw new SyntaxError(CANARY); }, reason: "parse_error" },
  ];
  const byHost = new Map(cases.map((c) => [`${c.slug}.example.test`, c]));
  const { fetchImpl, calls } = mockFetch((u) => {
    const c = byHost.get(u.hostname)!;
    if (u.pathname === "/robots.txt") return c.robots ? c.robots() : txt("", 404);
    if (c.robots) throw new Error(`target fetched after robots fail for ${c.slug}`);
    return c.run ? c.run() : txt("ok");
  });
  const summary = await syncOfficialDepths({
    sources: cases.map((c) => mkSrc({ slug: c.slug, url: `https://${c.slug}.example.test/snow`, ...(c.parse ? { parse: c.parse } : {}) })),
    dryRun: true, maxBodyBytes: 1000, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: (l) => logs.push(l),
  });
  for (const c of cases) assert.equal((get(summary.results, c.slug) as { reason?: string }).reason, c.reason, c.slug);
  assert.equal((get(summary.results, "r-401") as { httpStatus?: number | null }).httpStatus, 401);
  assert.equal((get(summary.results, "r-403") as { httpStatus?: number | null }).httpStatus, 403);
  assert.ok(!calls.some((c) => c.url.includes("//r-") && !c.url.endsWith("/robots.txt")));
  assert.ok(!logs.join("\n").includes(CANARY) && !JSON.stringify(summary).includes(CANARY));
});

test("skipRecentMs, fresher-row protection, DB errors, missing table, and sequential 600ms pacing", async () => {
  const existing: DepthExistingRow[] = [
    { resort_id: "00000000-0000-4000-8000-000000000001", observed_at: "2026-12-23T17:00:00Z", fetched_at: new Date(NOW_MS - SKIP_RECENT_MS + 60_000).toISOString() },
    { resort_id: "00000000-0000-4000-8000-000000000002", observed_at: "2026-12-23T17:00:00Z", fetched_at: new Date(NOW_MS - SKIP_RECENT_MS - 60_000).toISOString() },
    { resort_id: "00000000-0000-4000-8000-000000000003", observed_at: "2026-12-23T14:00:00Z", fetched_at: new Date(NOW_MS - SKIP_RECENT_MS - 60_000).toISOString() },
  ];
  const logs: string[] = [];
  const { fetchImpl } = mockFetch((u, init) => {
    if (u.hostname !== "sb.example.test") return u.pathname === "/robots.txt" ? txt("", 404) : txt("ok");
    if (init?.method !== "POST") return json(existing);
    const body = JSON.parse(String(init.body)) as { resort_id: string };
    if (body.resort_id.endsWith("0003")) return json([{ ...body, observed_at: "2026-12-23T17:55:00Z" }]);
    return body.resort_id.endsWith("0004") ? json({ code: "23514", message: SECRET }, 400) : json([body], 201);
  });
  const summary = await syncOfficialDepths({
    sources: [
      mkSrc({ slug: "recent", url: "https://recent.example.test/s" }),
      mkSrc({ slug: "older", url: "https://older.example.test/s", parse: () => ({ minIn: 20, maxIn: 25, observedAt: "2026-12-23T15:00:00Z", label: "Base" }) }),
      mkSrc({ slug: "race", url: "https://race.example.test/s", parse: () => ({ minIn: 20, maxIn: 25, observedAt: "2026-12-23T16:00:00Z", label: "Base" }) }),
      mkSrc({ slug: "dbfail", url: "https://dbfail.example.test/s", parse: () => ({ minIn: 20, maxIn: 25, observedAt: "2026-12-23T17:00:00Z", label: "Base" }) }),
    ],
    activeResorts: mkResorts(["recent", "older", "race", "dbfail"]), supabase: { url: "https://sb.example.test", serviceKey: SECRET },
    now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: (l) => logs.push(l),
  });
  assert.equal(get(summary.results, "recent").status, "skipped_recent");
  assert.equal((get(summary.results, "older") as { reason?: string }).reason, "stale");
  assert.equal((get(summary.results, "race") as { reason?: string }).reason, "stale");
  assert.equal((get(summary.results, "dbfail") as { reason?: string }).reason, "db_error");
  assert.ok(!logs.join("\n").includes(SECRET) && !JSON.stringify(summary).includes(SECRET));
  await assert.rejects(() => syncOfficialDepths({
    sources: [mkSrc()], activeResorts: mkResorts(["alta"]), supabase: { url: "https://sb.example.test", serviceKey: SECRET },
    fetchImpl: mockFetch(() => json({ code: "PGRST205" }, 404)).fetchImpl, log: () => {},
  }), MissingDepthTableError);

  assert.equal(DEFAULT_DOMAIN_DELAY_MS, 600);
  let t = NOW_MS;
  const sleeps: number[] = [];
  const byOrigin = new Map<string, number[]>();
  const paced = mockFetch((u) => {
    byOrigin.set(u.origin, [...(byOrigin.get(u.origin) ?? []), t]);
    return u.pathname === "/robots.txt" ? txt("User-agent: *\nAllow: /\n") : txt("ok");
  });
  await syncOfficialDepths({
    sources: [mkSrc({ slug: "a1", url: "https://same.example.test/a1" }), mkSrc({ slug: "a2", url: "https://same.example.test/a2" }), mkSrc({ slug: "b1", url: "https://other.example.test/b1" })],
    dryRun: true, now: () => new Date(t), sleep: async (ms) => { sleeps.push(ms); t += ms; }, fetchImpl: paced.fetchImpl, log: () => {},
  });
  assert.equal(paced.calls.filter((c) => c.url === "https://same.example.test/robots.txt").length, 1);
  assert.deepEqual(byOrigin.get("https://same.example.test"), [NOW_MS, NOW_MS + 600, NOW_MS + 1200]);
  assert.deepEqual(byOrigin.get("https://other.example.test"), [NOW_MS + 1200, NOW_MS + 1800]);
  assert.deepEqual(sleeps, [600, 600, 600]);
});

const BACHELOR_URL = "https://www.mtbachelor.com/the-mountain/mountain-report/";
const BACHELOR_FEED = "https://api.mtbachelor.com/api/v1/dor/drupal/snow-reports?sort=date&direction=desc";
const streamErr = (err: unknown) =>
  new Response(new ReadableStream({ start(c) { c.error(err); } }), { status: 200 });

test("mt-bachelor follows only the vetted 301 robots redirect to canonical www.mtbachelor.com", async () => {
  // Allowed by canonical www.mtbachelor.com/robots.txt (both exact raw Location forms).
  for (const location of ["https://www.mtbachelor.com", "https://www.mtbachelor.com/"]) {
    const { fetchImpl, calls } = mockFetch((u, init) => {
      if (u.href === "https://api.mtbachelor.com/robots.txt") {
        assert.equal(init?.redirect, "manual");
        return new Response(null, { status: 301, headers: { location } });
      }
      assert.equal(init?.redirect, "error", u.href);
      if (u.href === "https://www.mtbachelor.com/robots.txt") return txt("User-agent: *\nDisallow: /admin/\nAllow: /\n");
      if (u.href === BACHELOR_FEED) return txt("ok");
      throw new Error(`unexpected fetch ${u.href}`);
    });
    const summary = await syncOfficialDepths({
      sources: [mkSrc({ slug: "mt-bachelor", url: BACHELOR_URL, feedUrl: BACHELOR_FEED })],
      dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
    });
    assert.equal(get(summary.results, "mt-bachelor").status, "dry_run_ok", location);
    assert.deepEqual(calls.map((c) => c.url), [
      "https://api.mtbachelor.com/robots.txt",
      "https://www.mtbachelor.com/robots.txt",
      BACHELOR_FEED,
    ]);
    for (const c of calls) {
      const h = new Headers(c.init?.headers);
      assert.ok(!h.has("authorization") && !h.has("apikey") && !h.has("cookie"));
    }
  }

  // Disallowed by canonical www.mtbachelor.com/robots.txt (including query-aware rule).
  for (const robotsBody of [
    "User-agent: *\nDisallow: /api/\n",
    "User-agent: PeakCam\nDisallow: /api/v1/dor/drupal/snow-reports?sort=date\n",
  ]) {
    const { fetchImpl, calls } = mockFetch((u, init) => {
      if (u.href === "https://api.mtbachelor.com/robots.txt") {
        return new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/" } });
      }
      assert.equal(init?.redirect, "error");
      if (u.href === "https://www.mtbachelor.com/robots.txt") return txt(robotsBody);
      throw new Error(`API fetched despite canonical disallow: ${u.href}`);
    });
    const summary = await syncOfficialDepths({
      sources: [mkSrc({ slug: "mt-bachelor", url: BACHELOR_URL, feedUrl: BACHELOR_FEED })],
      dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
    });
    const r = get(summary.results, "mt-bachelor") as { status: string; reason?: string; httpStatus?: number | null; detail?: string };
    assert.equal(r.status, "failed");
    assert.equal(r.reason, "robots");
    assert.equal(r.httpStatus, 200);
    assert.match(r.detail ?? "", /www\.mtbachelor\.com/);
    assert.ok(!calls.some((c) => c.url === BACHELOR_FEED));
  }

  // Canonical 401 / 403 / 503 / redirect fails closed.
  for (const canonicalRes of [
    () => txt("auth", 401),
    () => txt("forbidden", 403),
    () => txt("err", 503),
    () => new Response(null, { status: 301, headers: { location: "https://evil.example/" } }),
    () => Promise.reject(Object.assign(new TypeError("fail"), { cause: new Error("redirect refused") })),
  ]) {
    const { fetchImpl, calls } = mockFetch((u) => {
      if (u.href === "https://api.mtbachelor.com/robots.txt") {
        return new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/" } });
      }
      if (u.href === "https://www.mtbachelor.com/robots.txt") return canonicalRes();
      throw new Error(`API fetched despite canonical failure: ${u.href}`);
    });
    const summary = await syncOfficialDepths({
      sources: [mkSrc({ slug: "mt-bachelor", url: BACHELOR_URL, feedUrl: BACHELOR_FEED })],
      dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
    });
    assert.equal((get(summary.results, "mt-bachelor") as { reason?: string }).reason, "robots");
    assert.ok(!calls.some((c) => c.url === BACHELOR_FEED));
  }

  // Wrong Location, wrong status, missing Location, or direct 200 disallow must NOT consult www.
  const badApiRobots: Array<[string, Response]> = [
    ["wrong-host", new Response(null, { status: 301, headers: { location: `https://evil.example/${CANARY}` } })],
    ["wrong-path", new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/other" } })],
    ["double-slash", new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com//" } })],
    ["query", new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com?a=1" } })],
    ["robots-path", new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/robots.txt" } })],
    ["http-scheme", new Response(null, { status: 301, headers: { location: "http://www.mtbachelor.com/" } })],
    ["missing-loc", new Response(null, { status: 301 })],
    ["status-302", new Response(null, { status: 302, headers: { location: "https://www.mtbachelor.com/" } })],
    ["status-308", new Response(null, { status: 308, headers: { location: "https://www.mtbachelor.com/" } })],
    ["direct-disallow", txt("User-agent: *\nDisallow: /api/\n", 200)],
  ];
  for (const [label, res] of badApiRobots) {
    const logs: string[] = [];
    const { fetchImpl, calls } = mockFetch((u) => {
      if (u.href === "https://api.mtbachelor.com/robots.txt") return res;
      throw new Error(`${label} unexpectedly fetched ${u.href}`);
    });
    const summary = await syncOfficialDepths({
      sources: [mkSrc({ slug: "mt-bachelor", url: BACHELOR_URL, feedUrl: BACHELOR_FEED })],
      dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: (l) => logs.push(l),
    });
    const r = get(summary.results, "mt-bachelor") as { reason?: string };
    assert.equal(r.reason, "robots", label);
    assert.equal(calls.length, 1, label);
    assert.ok(!logs.join("\n").includes(CANARY) && !JSON.stringify(summary).includes(CANARY), label);
  }

  // API endpoint itself still refuses redirects even when robots redirect was vetted.
  {
    const { fetchImpl } = mockFetch((u, init) => {
      if (u.href === "https://api.mtbachelor.com/robots.txt") {
        return new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/" } });
      }
      assert.equal(init?.redirect, "error");
      if (u.href === "https://www.mtbachelor.com/robots.txt") return txt("User-agent: *\nAllow: /\n");
      return new Response(null, { status: 301, headers: { location: "https://www.mtbachelor.com/" } });
    });
    const summary = await syncOfficialDepths({
      sources: [mkSrc({ slug: "mt-bachelor", url: BACHELOR_URL, feedUrl: BACHELOR_FEED })],
      dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
    });
    assert.equal((get(summary.results, "mt-bachelor") as { reason?: string }).reason, "redirect");
  }
});

test("read errors are not mislabelled as too_large and summary separates stale, no-report, blocked, and undated", async () => {
  const logs: string[] = [];
  const cases: { slug: string; robots?: () => Response; run?: () => Response; parse?: DepthSource["parse"]; reason: string; detailRe: RegExp }[] = [
    { slug: "body-net", run: () => streamErr(new TypeError(CANARY)), reason: "network", detailRe: /read failed/i },
    { slug: "body-to", run: () => streamErr(Object.assign(new Error(CANARY), { name: "TimeoutError" })), reason: "timeout", detailRe: /timed out/i },
    { slug: "body-big", run: () => txt("x".repeat(1500)), reason: "too_large", detailRe: /exceeded 1000/i },
    { slug: "r-read-net", robots: () => streamErr(new TypeError(CANARY)), reason: "network", detailRe: /read failed/i },
    { slug: "r-read-to", robots: () => streamErr(Object.assign(new Error(CANARY), { name: "TimeoutError" })), reason: "timeout", detailRe: /timed out/i },
    { slug: "r-read-big", robots: () => txt("x".repeat(205_000)), reason: "robots", detailRe: /size limit/i },
    { slug: "stale-one", run: () => txt("ok"), parse: () => ({ minIn: 20, maxIn: 24, observedAt: "2026-12-22T05:59:59Z", label: "Base" }), reason: "stale", detailRe: /stale|36h/i },
    { slug: "no-report", run: () => txt("ok"), parse: () => null, reason: "parse_empty", detailRe: /no depth/i },
    { slug: "forbid", run: () => txt(CANARY, 403), reason: "blocked", detailRe: /403/ },
    { slug: "undated", run: () => txt("ok"), parse: () => ({ minIn: 20, maxIn: 24, observedAt: "2026-12-23", label: "Base" }), reason: "invalid_data", detailRe: /timestamp/i },
  ];
  const byHost = new Map(cases.map((c) => [`${c.slug}.example.test`, c]));
  const { fetchImpl } = mockFetch((u) => {
    const c = byHost.get(u.hostname)!;
    if (u.pathname === "/robots.txt") return c.robots ? c.robots() : txt("", 404);
    return c.run ? c.run() : txt("ok");
  });
  const summary = await syncOfficialDepths({
    sources: cases.map((c) => mkSrc({ slug: c.slug, url: `https://${c.slug}.example.test/snow`, ...(c.parse ? { parse: c.parse } : {}) })),
    dryRun: true, maxBodyBytes: 1000, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: (l) => logs.push(l),
  });
  for (const c of cases) {
    const r = get(summary.results, c.slug) as { reason?: string; detail?: string };
    assert.equal(r.reason, c.reason, c.slug);
    assert.match(r.detail ?? "", c.detailRe, c.slug);
  }
  assert.deepEqual(summary.failuresByReason, {
    network: 2, timeout: 2, too_large: 1, robots: 1, stale: 1, parse_empty: 1, blocked: 1, invalid_data: 1,
  });
  const formatted = formatDepthSummary(summary, true);
  assert.match(formatted, /stale 1/);
  assert.match(formatted, /parse_empty 1/);
  assert.match(formatted, /blocked 1/);
  assert.match(formatted, /invalid_data 1/);
  assert.ok(!logs.join("\n").includes(CANARY) && !JSON.stringify(summary).includes(CANARY));
});

test("additional DOR API robot redirects are pinned per host and respect disallow", async () => {
  for (const domain of ["rideboreal.com", "snowbird.com", "coppercolorado.com", "eldora.com"]) {
    const url = "https://www." + domain + "/";
    const feedUrl = "https://api." + domain + "/api/v1/dor/drupal/snow-reports?sort=date&direction=desc";
    for (const mode of ["allow", "disallow", "wrong-host", "wrong-path"]) {
      const location = mode === "wrong-host" ? "https://www.mtbachelor.com/" : mode === "wrong-path" ? url + "other" : url;
      const { fetchImpl, calls } = mockFetch((u, init) => {
        if (u.href === "https://api." + domain + "/robots.txt") {
          assert.equal(init?.redirect, "manual");
          return new Response(null, { status: 301, headers: { location } });
        }
        assert.equal(init?.redirect, "error");
        if (u.href === url + "robots.txt") return txt("User-agent: *\nDisallow: " + (mode === "disallow" ? "/api" : "/admin") + "\n");
        if (u.href === feedUrl) return txt("ok");
        throw new Error("unexpected redirect");
      });
      const summary = await syncOfficialDepths({
        sources: [mkSrc({ slug: "test-dor", url, feedUrl })],
        dryRun: true, now: () => new Date(NOW_MS), sleep: async () => {}, fetchImpl, log: () => {},
      });
      assert.equal(get(summary.results, "test-dor").status, mode === "allow" ? "dry_run_ok" : "failed", mode);
      assert.equal(calls.some(c => c.url === feedUrl), mode === "allow");
      if (mode.startsWith("wrong")) assert.equal(calls.length, 1);
    }
  }
});
