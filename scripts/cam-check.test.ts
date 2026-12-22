import { readFileSync } from "node:fs";
import { test } from "node:test";
import assert from "node:assert/strict";
import { dbFacts, evaluate, modelMetrics, overallStatus, parseMini, toMarkdown, type Facts } from "./cam-check";

const MINI_OUT = `@@NOW 1760565000
@@GIT 0837a84
@@LAUNCHCTL
-\t0\tcom.peakcam.cam-stills
2503\t0\tcom.peakcam.agents
-\t-9\tcom.peakcam.cam-health-check
@@EXIT com.peakcam.cam-stills
@@EXIT com.peakcam.cam-health-check OS_REASON_CODESIGNING
@@STILLS_MTIME ${1760565000 - 3600}
@@STILLS_LAST
[cam-stills] 2026-10-15T21:09:46.240Z 28 click-to-play cams without a provider still
  ✗ wachusett/Summit: [in#0] Error opening input: Server returned 404 Not Found
  ✓ wachusett/NASTAR: 1280x720 via hls
  ✗ big-sky/Ramcharger: camstreamer not fronted by youtube (200)
[cam-stills] done: 25 stored, 0 blank, 3 failed
@@HEALTH_MTIME ${1760565000 - 40 * 3600}
@@HEALTH_LAST
[cam-health] Done. 345/374 cams healthy.
[cam-health] 0 disabled this run, 1 recovered, 1 failing TLS
@@END
`;

function facts(over: Partial<Facts> = {}): Facts {
  return {
    ts: "2026-10-15T22:00:00.000Z",
    baseline: 140,
    db: { ok: true, resorts: 148, camsActive: 413, autoDisabled: 60, failing3plus: 2, stills: 25, newestStillAt: "2026-10-15T21:09:00Z", newestStillAgeH: 0.9, stillsOlder48h: 0, coverage: 140, noPreview: ["loon"], capturedFronted: ["las-lenas"], sampleStillUrls: ["https://x/cam-stills/a.jpg"] },
    mini: parseMini(MINI_OUT),
    site: { ok: true, home: { status: 200, ms: 190 }, resortPage: { slug: "las-lenas", status: 200, stillRefs: 3 }, stills: [{ url: "https://x/cam-stills/a.jpg", status: 200 }] },
    ...over,
  };
}

test("parseMini reads launchd rows, exit reasons, log ages and the last capture run", () => {
  const m = parseMini(MINI_OUT);
  assert.equal(m.ok, true);
  assert.equal(m.git, "0837a84");
  assert.equal(m.jobs.length, 3);
  const health = m.jobs.find((j) => j.label === "com.peakcam.cam-health-check")!;
  assert.equal(health.status, -9);
  assert.equal(health.lastExitReason, "OS_REASON_CODESIGNING");
  const agents = m.jobs.find((j) => j.label === "com.peakcam.agents")!;
  assert.equal(agents.pid, 2503);
  assert.equal(m.stillsLogAgeH, 1);
  assert.equal(m.healthLogAgeH, 40);
  assert.equal(m.stillsLastRunAt, "2026-10-15T21:09:46.240Z");
  assert.deepEqual(m.stillsLastRun, { stored: 25, blank: 0, failed: 3 });
  assert.equal(m.stillsFailed.length, 2);
  assert.ok(m.stillsFailed[0].startsWith("wachusett/Summit"));
  assert.equal(m.healthLast.length, 2);
});

test("a healthy pipeline with a stale daily health check is WARN, not CRITICAL", () => {
  const alerts = evaluate(facts());
  const codes = alerts.map((a) => a.code);
  assert.ok(codes.includes("health_check_stale"), codes.join(","));
  assert.ok(codes.includes("job_exit"));
  assert.ok(codes.includes("capture_failures"));
  assert.equal(overallStatus(alerts), "WARN");
});

test("stale stills, a missing job or a dead site are CRITICAL", () => {
  const stale = facts({ db: { ...facts().db, newestStillAgeH: 7 } });
  assert.equal(overallStatus(evaluate(stale)), "CRITICAL");
  const missing = facts({ mini: { ...facts().mini, jobs: facts().mini.jobs.filter((j) => j.label !== "com.peakcam.cam-stills") } });
  assert.ok(evaluate(missing).some((a) => a.code === "job_missing" && a.severity === "critical"));
  const down = facts({ site: { ...facts().site, home: { status: 503, ms: 10 } } });
  assert.ok(evaluate(down).some((a) => a.code === "site_down"));
});

test("coverage below the baseline warns and names the resorts without a preview", () => {
  const f = facts({ db: { ...facts().db, coverage: 137, noPreview: ["loon", "mt-baldy", "ski-bowl"] } });
  const drop = evaluate(f).find((a) => a.code === "coverage_drop")!;
  assert.equal(drop.severity, "warn");
  assert.match(drop.message, /137 of 148/);
  assert.match(drop.message, /mt-baldy/);
});

test("a clean run has only info alerts and renders OK markdown", () => {
  const m = parseMini(MINI_OUT.replace("-\t-9\tcom.peakcam.cam-health-check", "-\t0\tcom.peakcam.cam-health-check").replace(`@@HEALTH_MTIME ${1760565000 - 40 * 3600}`, `@@HEALTH_MTIME ${1760565000 - 3600}`));
  const f = facts({ mini: m });
  const alerts = evaluate(f);
  assert.equal(overallStatus(alerts), "OK");
  const md = toMarkdown(f, alerts);
  assert.match(md, /^# PeakCam camera-preview check/);
  assert.match(md, /Status: OK/);
  assert.match(md, /cards with a preview: 140 of 148/);
});

test("an unreachable mini is a warning and an unreachable database is critical", () => {
  const noMini = facts({ mini: { ...facts().mini, ok: false, error: "ssh mini: timeout" } });
  assert.equal(overallStatus(evaluate(noMini)), "WARN");
  const noDb = facts({ db: { ...facts().db, ok: false, error: "cams 500" } });
  assert.equal(overallStatus(evaluate(noDb)), "CRITICAL");
});

test("parseMini reads archive-enabled stills summary and archived-only runs are not capture_all_failed", () => {
  const archiveOnly = MINI_OUT.replace(
    "[cam-stills] done: 25 stored, 0 blank, 3 failed",
    "[cam-stills] done: 0 latest stored, 240 archived (12 keepers), 0 blank, 3 failed, 10 archive frames pruned (10 selected of 120 candidates, 3 d lookback)",
  );
  const m = parseMini(archiveOnly);
  assert.deepEqual(m.stillsLastRun, { stored: 0, archived: 240, keepers: 12, blank: 0, failed: 3 });
  const alerts = evaluate(facts({ mini: m }));
  assert.equal(alerts.some((a) => a.code === "capture_all_failed"), false);
});

test("inactive auto-disabled cameras count toward outages but never toward active stills", async (t) => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { ...env, NEXT_PUBLIC_SUPABASE_URL: "https://db.test", NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture", SUPABASE_SERVICE_ROLE_KEY: "privileged" };
  t.mock.method(globalThis, "fetch", async (input: string, options: RequestInit) => {
    const headers = new Headers(options.headers);
    assert.equal(headers.get("apikey"), "fixture");
    assert.equal(headers.get("Authorization"), "Bearer fixture");
    const url = new URL(input);
    if (url.pathname.endsWith("/resorts")) return Response.json([]);
    assert.equal(url.pathname, "/rest/v1/cams");
    assert.equal(url.searchParams.get("or"), "(is_active.eq.true,auto_disabled.eq.true)");
    return Response.json([
      { is_active: true, auto_disabled: false, consecutive_failures: 3 },
      { is_active: false, auto_disabled: true, still_url: "old.jpg", still_captured_at: "2026-01-01T00:00:00Z" },
    ]);
  });
  const facts = await dbFacts();
  assert.equal(facts.ok, true, facts.error);
  assert.equal(facts.camsActive, 1);
  assert.equal(facts.autoDisabled, 1);
  assert.equal(facts.stills, 0);
  assert.equal(facts.failing3plus, 1);
});

test("monitor refuses to use the service role when no anonymous key is configured", async (t) => {
  const env = process.env;
  t.after(() => { process.env = env; });
  process.env = { NODE_ENV: "test", NEXT_PUBLIC_SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "privileged" };
  const request = t.mock.method(globalThis, "fetch", async () => Response.json([]));
  assert.equal((await dbFacts()).ok, false);
  assert.equal(request.mock.callCount(), 0);
});

test("model metrics contain no camera logs, errors, labels, URLs or arbitrary values", () => {
  const f = facts();
  f.mini.stillsFailed = ["untrusted log"];
  f.mini.healthLast = ["untrusted status"];
  f.site.stills = [{ url: "untrusted url", status: 500 }];
  f.db.error = "untrusted error";
  f.db.ok = false;
  f.db.coverage = "untrusted count" as unknown as number;
  const metrics = modelMetrics(f);
  assert.doesNotMatch(JSON.stringify(metrics), /untrusted/);
  assert.equal(metrics.coverage, null);
  assert.equal(metrics.failedStillChecks, 1);
  assert.ok(metrics.alerts.some(a => a.code === "still_url"));
});

test("camera diagnosis runs without shell, web or write tools in an empty workspace", () => {
  const script = readFileSync("scripts/cam-check.sh", "utf8");
  assert.match(script, /--workspace "\$workspace" --disable-write --disable-web-tools --disable-shell --no-foreign-personal-context/);
});
