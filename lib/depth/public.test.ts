import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  formatOfficialDepth,
  freshOfficialDepth,
  publicSnowReport,
  visibleBaseDepth,
  type OfficialDepth,
} from "./public";
import type { SnowReport } from "@/lib/types";

const NOW = new Date("2026-12-23T18:00:00.000Z");

function validDepth(overrides: Partial<OfficialDepth> = {}): OfficialDepth {
  return {
    minIn: 12,
    maxIn: 24,
    observedAt: "2026-12-23T16:00:00.000Z",
    label: "Reported base depth",
    url: "https://www.example-resort.com/snow-report",
    ...overrides,
  };
}

test("freshOfficialDepth accepts valid fresh depths including exact window boundaries and offsets", () => {
  const exact = freshOfficialDepth({ official_depth: validDepth() }, NOW);
  assert.deepEqual(exact, validDepth());

  // Equal bounds at range extremes and Postgres timestamptz offset formatting.
  assert.deepEqual(
    freshOfficialDepth(
      { official_depth: validDepth({ minIn: 0, maxIn: 0, observedAt: "2026-12-23T16:00:00+00:00" }) },
      NOW,
    ),
    validDepth({ minIn: 0, maxIn: 0, observedAt: "2026-12-23T16:00:00+00:00" }),
  );
  assert.deepEqual(
    freshOfficialDepth(
      { official_depth: validDepth({ minIn: 600, maxIn: 600, observedAt: "2026-12-23T09:00:00.123456-07:00" }) },
      NOW,
    ),
    validDepth({ minIn: 600, maxIn: 600, observedAt: "2026-12-23T09:00:00.123456-07:00" }),
  );

  // Exact 36h age and +15m future boundaries are allowed.
  const at36h = new Date(NOW.getTime() - 36 * 60 * 60 * 1000).toISOString();
  const at15m = new Date(NOW.getTime() + 15 * 60 * 1000).toISOString();
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ observedAt: at36h }) }, NOW)?.observedAt, at36h);
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ observedAt: at15m }) }, NOW)?.observedAt, at15m);

  // Safe HTTPS URL with port, query, fragment, and punycode host.
  const complexUrl = "https://xn--bcher-kva.example:8443/report?a=1&b=2#base";
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ url: complexUrl }) }, NOW)?.url, complexUrl);
});

test("freshOfficialDepth rejects missing reports, invalid now, stale rows, and far-future timestamps", () => {
  assert.equal(freshOfficialDepth(null, NOW), null);
  assert.equal(freshOfficialDepth(undefined, NOW), null);
  assert.equal(freshOfficialDepth({}, NOW), null);
  assert.equal(freshOfficialDepth({ official_depth: null }, NOW), null);
  assert.equal(freshOfficialDepth({ official_depth: validDepth() }, new Date("invalid")), null);

  const tooOld = new Date(NOW.getTime() - 36 * 60 * 60 * 1000 - 1).toISOString();
  const tooAhead = new Date(NOW.getTime() + 15 * 60 * 1000 + 1).toISOString();
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ observedAt: tooOld }) }, NOW), null);
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ observedAt: tooAhead }) }, NOW), null);
});

test("freshOfficialDepth rejects invalid integers, ranges, timestamps, labels, and unsafe URLs", () => {
  for (const [minIn, maxIn] of [
    [-1, 10],
    [10, 601],
    [25, 24],
    [12.5, 24],
    [12, Number.NaN],
    [12, Number.POSITIVE_INFINITY],
    [Number.NEGATIVE_INFINITY, 10],
  ]) {
    assert.equal(freshOfficialDepth({ official_depth: validDepth({ minIn, maxIn }) }, NOW), null, `${minIn}..${maxIn}`);
  }
  assert.equal(
    freshOfficialDepth({ official_depth: validDepth({ minIn: "12" as unknown as number }) }, NOW),
    null,
  );

  for (const observedAt of [
    "",
    "not-a-date",
    "2026-12-23",
    "2026-12-23T16:00:00", // missing timezone
    "2026-02-30T16:00:00Z", // invalid calendar date
    "2026-12-23T25:00:00Z",
    "2026-12-23T16:00:00+25:00",
    "2026-12-23 16:00:00Z",
  ]) {
    assert.equal(freshOfficialDepth({ official_depth: validDepth({ observedAt }) }, NOW), null, observedAt);
  }

  for (const label of ["", "   ", "a".repeat(81), ` ${"a".repeat(80)}`, "Line\nbreak", "Tab\there", "Null\0byte"]) {
    assert.equal(freshOfficialDepth({ official_depth: validDepth({ label }) }, NOW), null, JSON.stringify(label));
  }
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ label: "  Base depth  " }) }, NOW)?.label, "Base depth");
  assert.equal(freshOfficialDepth({ official_depth: validDepth({ label: "a".repeat(80) }) }, NOW)?.label.length, 80);

  for (const url of [
    "",
    "http://www.example-resort.com/snow",
    "javascript:alert(1)",
    "data:text/html,hi",
    "https://user:pass@www.example-resort.com/snow",
    "https://user@www.example-resort.com/snow",
    "https://localhost/snow",
    "https://sub.localhost/snow",
    "https://resort.local/snow",
    "https://resort.internal/snow",
    "https://resort.home.arpa/snow",
    "https://intranet/snow",
    "https://127.0.0.1/snow",
    "https://127.1/snow",
    "https://8.8.8.8/snow",
    "https://[::1]/snow",
    "https://www.example-resort.com/has space",
    "https://www.example-resort.com/has\nnewline",
    `https://www.example-resort.com/${"a".repeat(2048)}`,
  ]) {
    assert.equal(freshOfficialDepth({ official_depth: validDepth({ url }) }, NOW), null, url);
  }

  // Extra properties from untrusted JSONB are stripped.
  const withExtra = { ...validDepth(), extra: "untrusted" } as OfficialDepth;
  const cleaned = freshOfficialDepth({ official_depth: withExtra }, NOW);
  assert.deepEqual(cleaned, validDepth());
  assert.equal("extra" in (cleaned ?? {}), false);
});

test("formatOfficialDepth formats inch ranges with en dash and double prime", () => {
  assert.equal(formatOfficialDepth(validDepth({ minIn: 12, maxIn: 24 })), "12–24″");
  assert.equal(formatOfficialDepth(validDepth({ minIn: 24, maxIn: 24 })), "24″");
  assert.equal(formatOfficialDepth(validDepth({ minIn: 0, maxIn: 6 })), "0–6″");
  assert.equal(formatOfficialDepth(validDepth({ minIn: 0, maxIn: 0 })), "0″");
});

test("publicSnowReport nulls open_meteo <= 0 on a copy and preserves station zero and unchanged references", () => {
  const depth = validDepth();
  const modelZero = { source: "open_meteo", base_depth: 0, official_depth: depth };
  const cleanedZero = publicSnowReport(modelZero);
  assert.notEqual(cleanedZero, modelZero);
  assert.equal(cleanedZero.base_depth, null);
  assert.equal(cleanedZero.official_depth, depth);
  assert.equal(modelZero.base_depth, 0);

  const modelNeg = { source: "open_meteo", base_depth: -4 };
  const cleanedNeg = publicSnowReport(modelNeg);
  assert.notEqual(cleanedNeg, modelNeg);
  assert.equal(cleanedNeg.base_depth, null);

  const modelPositive = { source: "open_meteo", base_depth: 18 };
  assert.equal(publicSnowReport(modelPositive), modelPositive);

  const modelNull = { source: "open_meteo", base_depth: null };
  assert.equal(publicSnowReport(modelNull), modelNull);

  for (const source of ["snotel", "manual", "resort", "pipeline"] as const) {
    const row = { source, base_depth: 0 };
    assert.equal(publicSnowReport(row), row);
  }

  // Type compatibility check with SnowReport.
  const report: SnowReport = {
    id: "sr1",
    resort_id: "r1",
    base_depth: 0,
    new_snow_24h: 0,
    new_snow_48h: 0,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "open_meteo",
    updated_at: "2026-12-23T18:00:00Z",
    swe_in: null,
    pct_of_normal: null,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: null,
    snowing_now: false,
    official_depth: depth,
  };
  assert.equal(publicSnowReport(report).base_depth, null);

  const modelContractZero = { source: "model", base_depth: 0 };
  assert.equal(publicSnowReport(modelContractZero).base_depth, null);

  const stationNaN = { source: "snotel", base_depth: Number.NaN };
  const cleanedNaN = publicSnowReport(stationNaN);
  assert.notEqual(cleanedNaN, stationNaN);
  assert.equal(cleanedNaN.base_depth, null);
});

test("visibleBaseDepth nulls nonpositive model depths and invalid values while keeping station zero", () => {
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: 0 }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: -0 }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: -4 }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: 18 }), 18);
  assert.equal(visibleBaseDepth({ source: "model", base_depth: 0 }), null);
  assert.equal(visibleBaseDepth({ source: "model", base_depth: -2 }), null);
  assert.equal(visibleBaseDepth({ source: "model", base_depth: 18 }), 18);

  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: 0 }), 0);
  assert.equal(Object.is(visibleBaseDepth({ source: "snotel", base_depth: -0 }), 0), true);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: 36 }), 36);
  assert.equal(visibleBaseDepth({ source: "manual", base_depth: 0 }), 0);
  assert.equal(visibleBaseDepth({ source: "resort", base_depth: 12 }), 12);
  assert.equal(visibleBaseDepth({ source: "pipeline", base_depth: 20 }), 20);
  assert.equal(visibleBaseDepth({ source: null, base_depth: 0 }), 0);
  assert.equal(visibleBaseDepth({ base_depth: 15 }), 15);

  assert.equal(visibleBaseDepth(null), null);
  assert.equal(visibleBaseDepth(undefined), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: null }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: undefined }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: Number.NaN }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: Number.POSITIVE_INFINITY }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: Number.NEGATIVE_INFINITY }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: "24" as unknown as number }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: "" as unknown as number }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: true as unknown as number }), null);
});

test("migration 045 defines public.resort_depths and additive official_depth and model_valid_at", () => {
  const sql = readFileSync(join(process.cwd(), "supabase/migrations/045_resort_depths.sql"), "utf8");
  // Strip SQL line comments outside single-quoted literals so prose comments don't trigger DDL/DML guards.
  const sqlNoComments = sql.replace(/'(?:''|[^'])*'|--[^\n]*/g, (m) => (m.startsWith("'") ? m : ""));
  const lower = sqlNoComments.toLowerCase();

  // Additive only: only adds nullable snow_reports.model_valid_at timestamptz; no operator_status mutations or destructive DDL.
  assert.doesNotMatch(lower, /\b(insert\s+into|update|delete\s+from)\s+(?:public\.)?(snow_reports|operator_status)\b/);
  assert.doesNotMatch(lower, /\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?operator_status\b/);
  assert.doesNotMatch(lower, /\b(drop\s+table|truncate|drop\s+view|drop\s+column|alter\s+column|rename\s+column)\b/);
  assert.doesNotMatch(lower, /\bcreate\s+(?:unique\s+)?index\b[^;]*\b(?:public\.)?(snow_reports|operator_status)\b/);
  const snowReportAlters = [
    ...lower.matchAll(/\balter\s+table\s+(?:only\s+)?(?:if\s+exists\s+)?(?:public\.)?snow_reports\b[^;]*/g),
  ].map((m) => m[0].replace(/\s+/g, " ").trim());
  assert.deepEqual(snowReportAlters, [
    "alter table public.snow_reports add column if not exists model_valid_at timestamptz",
  ]);

  // Table contract.
  assert.match(lower, /create\s+table\s+if\s+not\s+exists\s+public\.resort_depths\b/);
  assert.match(lower, /resort_id\s+uuid\s+primary\s+key\s+references\s+public\.resorts\s*\(\s*id\s*\)\s+on\s+delete\s+cascade/);
  for (const col of [
    /min_in\s+integer\s+not\s+null/,
    /max_in\s+integer\s+not\s+null/,
    /observed_at\s+timestamptz\s+not\s+null/,
    /fetched_at\s+timestamptz\s+not\s+null/,
    /label\s+text\s+not\s+null/,
    /source_url\s+text\s+not\s+null/,
  ]) {
    assert.match(lower, col);
  }
  assert.match(lower, /min_in\s+between\s+0\s+and\s+600/);
  assert.match(lower, /max_in\s+between\s+0\s+and\s+600/);
  assert.match(lower, /max_in\s*>=\s*min_in/);
  assert.match(lower, /char_length\(\s*label\s*\)\s+between\s+1\s+and\s+80/);
  assert.match(lower, /\^https:\/\//);
  assert.match(lower, /isfinite\(\s*observed_at\s*\)\s+and\s+isfinite\(\s*fetched_at\s*\)/);
  assert.match(lower, /observed_at\s*<=\s*fetched_at\s*\+\s*interval\s+'15 minutes'/);

  // Late retry guard trigger.
  assert.match(lower, /before\s+update\s+on\s+public\.resort_depths/);
  assert.match(lower, /new\.observed_at\s*<\s*old\.observed_at/);
  assert.match(lower, /return\s+old;/);

  // RLS & minimal grants.
  assert.match(lower, /alter\s+table\s+public\.resort_depths\s+enable\s+row\s+level\s+security/);
  assert.match(lower, /for\s+select\s+to\s+anon,\s*authenticated\s+using\s*\(\s*true\s*\)/);
  assert.doesNotMatch(lower, /for\s+(insert|update|delete|all)\b[^;]*\b(anon|authenticated|public)\b/);
  assert.match(lower, /revoke\s+all\s+on\s+table\s+public\.resort_depths\s+from\s+public,\s*anon,\s*authenticated/);
  assert.match(lower, /grant\s+select\s+on\s+table\s+public\.resort_depths\s+to\s+anon,\s*authenticated/);
  assert.match(lower, /grant\s+select,\s*insert,\s*update,\s*delete\s+on\s+table\s+public\.resort_depths\s+to\s+service_role/);

  // View contract: matches migration 029 columns in exact order, appends official_depth then l.model_valid_at.
  assert.match(lower, /create\s+or\s+replace\s+view\s+public\.latest_snow_reports\s+with\s*\(\s*security_invoker\s*=\s*true\s*\)\s+as/);
  assert.match(lower, /left\s+join\s+public\.resort_depths\s+d\s+on\s+d\.resort_id\s*=\s*r\.id/);
  assert.match(lower, /r\.id\s+as\s+resort_id/);
  assert.match(lower, /interval\s+'36 hours'/);
  assert.match(lower, /interval\s+'15 minutes'/);
  for (const key of ["'minIn'", "'maxIn'", "'observedAt'", "'label'", "'url'"]) {
    assert.ok(sqlNoComments.includes(key), `missing jsonb key ${key}`);
  }
  const viewMatch = sqlNoComments.match(
    /create\s+or\s+replace\s+view\s+public\.latest_snow_reports\s+with\s*\(\s*security_invoker\s*=\s*true\s*\)\s+as\s+select\s+([\s\S]+?)\s+from\s+public\.resorts\s+r/i,
  );
  assert.ok(viewMatch, "latest_snow_reports select list not found");
  const expectedPrefix = [
    "l.id",
    "r.id as resort_id",
    "l.base_depth",
    "l.new_snow_24h",
    "l.new_snow_48h",
    "l.trails_open",
    "l.trails_total",
    "l.lifts_open",
    "l.lifts_total",
    "l.conditions",
    "l.source",
    "l.updated_at",
    "l.swe_in",
    "l.pct_of_normal",
    "l.trend_7d",
    "l.outlook",
    "l.auto_cond_rating",
    "l.snowing_now",
    "l.confidence",
    "l.source_count",
    "l.sources_used",
  ];
  const selectText = viewMatch[1].replace(/\s+/g, " ").trim();
  const normalizedPrefix = expectedPrefix.join(", ") + ", ";
  assert.ok(selectText.startsWith(normalizedPrefix), `view columns drifted: ${selectText.slice(0, 120)}`);
  const tail = selectText.slice(normalizedPrefix.length);
  assert.match(tail, /^case\b[\s\S]+\bend as official_depth, l\.model_valid_at$/i);
  assert.equal(tail.match(/\bas\b/gi)?.length, 1, `unexpected extra alias in view tail: ${tail}`);
});
