// /dashboard shows the Snow Score as a resort widget's one verdict, and the
// captioned conditions rating when the resort has no usable score.
//
// The dashboard is client-only, so its hook reads the score itself: one more
// browser read beside the resorts, snow reports and cams, which must never
// take the other three down with it.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { DashboardWidget } from "../components/dashboard/DashboardWidget";
import { dashboardScoresSince, resolveWidgets } from "../hooks/useDashboard";
import type { HeadlineScoreInput } from "../lib/headline-rating";
import type { ResolvedWidget, Resort, SnowReport, WidgetConfig } from "../lib/types";
import { renderWithRouter } from "./helpers/render-with-router";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "test-key";

const IN_SEASON = Date.parse("2026-12-09T18:00:00Z");
const WIDGET: WidgetConfig = { id: "alta", type: "resort", x: 0, y: 0, w: 4, h: 3 };
const RESORT = { id: "alta", slug: "alta", name: "Alta", state: "UT", region: "Wasatch", lat: 40.59, lng: -111.64, cond_rating: "fair", snotel_station_id: "766:UT:SNTL", is_active: true } as unknown as Resort;
const SNOW = { resort_id: "alta", base_depth: 40, new_snow_24h: 3, new_snow_48h: 5, source: "snotel" } as unknown as SnowReport;

// ── The widget ───────────────────────────────────────────────

const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();

function widget(t: TestContext, { score, cond = "fair", now = IN_SEASON }: { score?: HeadlineScoreInput; cond?: string | null; now?: number }): string {
  t.mock.timers.reset();
  t.mock.timers.enable({ apis: ["Date"], now });
  const resolved = { kind: "resort", resort: { ...RESORT, cond_rating: cond }, snow: SNOW, cams: [], ...(score ? { score } : {}) } as unknown as ResolvedWidget;
  return renderWithRouter(createElement(DashboardWidget, { widget: WIDGET, resolved }));
}
const scored = (score: number, rating: string): HeadlineScoreInput => ({ date: "2026-12-09", score, rating });

test("a scored resort's widget shows the Snow Score, named, and no second rating", (t) => {
  const html = widget(t, { score: scored(81, "great") });
  assert.match(html, /data-rating-system="score"/);
  assert.match(html, /role="img" aria-label="Snow Score: 81 Great"/);
  assert.match(text(html), /81 Great Snow Score/);
  // The lower conditions rating is on the resort page, one tap away.
  assert.doesNotMatch(text(html), /Conditions|Fair/);
});

test("a storm morning says what today's snow report rates when it is above the score", (t) => {
  const html = widget(t, { score: scored(61, "good"), cond: "great" });
  assert.match(html, /aria-label="Snow Score: 61 Good"/);
  assert.match(text(html), /Conditions today: Great/);
});

test("a resort with no usable score keeps the captioned conditions rating", (t) => {
  // No row, and a row whose rating word is missing.
  for (const score of [undefined, scored(61, "")]) {
    const html = widget(t, { score });
    assert.match(html, /data-rating-system="conditions"/);
    assert.match(html, /role="img" aria-label="Conditions: Fair"/);
    assert.match(text(html), /Fair Conditions/);
    assert.doesNotMatch(text(html), /Snow Score|Conditions today/);
  }
  // Neither system has a word: no chip at all.
  assert.doesNotMatch(widget(t, { cond: null }), /data-rating-system/);
});

test("off-season wins over a score and over a storm line", (t) => {
  const html = widget(t, { score: scored(61, "good"), cond: "great", now: Date.parse("2026-07-15T18:00:00Z") });
  assert.match(text(html), /Off-season/);
  assert.doesNotMatch(html, /data-rating-system|conditions-today/);
  assert.doesNotMatch(text(html), /Snow Score|Conditions today|61/);
});

// ── The read ─────────────────────────────────────────────────

type Result = { data: unknown[] | null; error: { message: string } | null };
type Call = [method: string, ...args: unknown[]];

/** A browser client that answers each table with a fixed result and records what each query asked for. */
function fakeClient(tables: Partial<Record<string, Result>>) {
  const calls: Record<string, Call[]> = {};
  const from = (table: string) => {
    const asked: Call[] = (calls[table] ??= []);
    const query: object = new Proxy({}, {
      get: (_target, method: string) =>
        method === "then"
          ? (resolve: (result: Result) => void) => resolve(tables[table] ?? { data: [], error: null })
          : (...args: unknown[]) => {
              asked.push([method, ...args]);
              return query;
            },
    });
    return query;
  };
  return { client: { from } as unknown as Parameters<typeof resolveWidgets>[0], calls };
}

const ok = (...data: unknown[]): Result => ({ data, error: null });
const BASE = { resorts: ok(RESORT), latest_snow_reports: ok(SNOW) };
const row = (date: string, score: number, rating: string | null) => ({ resort_id: "alta", date, score, rating });

async function resolveAlta(tables: Partial<Record<string, Result>>) {
  const { client, calls } = fakeClient({ ...BASE, ...tables });
  const resolved = (await resolveWidgets(client, [WIDGET])).get("alta");
  assert.equal(resolved?.kind, "resort");
  return { resolved: resolved as Extract<ResolvedWidget, { kind: "resort" }>, calls };
}

test("the hook reads one light row per resort, newest first, inside the site's window", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: IN_SEASON });
  const { resolved, calls } = await resolveAlta({ resort_scores: ok(row("2026-12-09", 81, "great"), row("2026-12-08", 44, "fair")) });
  assert.deepEqual(resolved.score, { date: "2026-12-09", score: 81, rating: "great" });
  assert.deepEqual(calls.resort_scores, [
    ["select", "resort_id, date, score, rating"],
    ["in", "resort_id", ["alta"]],
    ["gte", "date", "2026-12-06"],
    ["order", "date", { ascending: false }],
  ]);
});

test("the dashboard's window is the one every server page uses", async () => {
  const { SCORE_CURRENT_MAX_AGE_DAYS } = await import("../lib/supabase");
  const now = new Date(IN_SEASON);
  assert.equal(dashboardScoresSince(now), new Date(now.getTime() - SCORE_CURRENT_MAX_AGE_DAYS * 86_400_000).toISOString().slice(0, 10));
});

test("a failed score read costs the score and nothing else", async (t) => {
  const warned = t.mock.method(console, "warn", () => {});
  const { resolved } = await resolveAlta({ resort_scores: { data: null, error: { message: "permission denied" } } });
  assert.equal(resolved.score, undefined);
  assert.equal(resolved.resort.name, "Alta");
  assert.equal(resolved.snow?.base_depth, 40);
  assert.deepEqual(warned.mock.calls.map((call) => call.arguments), [["[PeakCam] Could not fetch dashboard scores:", "permission denied"]]);
});

test("a score with no snow report behind it is not a verdict", async (t) => {
  const scores = { resort_scores: ok(row("2026-12-09", 12, "poor")) };
  assert.equal((await resolveAlta({ ...scores, latest_snow_reports: ok() })).resolved.score, undefined);
  // A failed snow read proves nothing about the report: the score stays.
  t.mock.method(console, "warn", () => {});
  const failed = { data: null, error: { message: "timeout" } };
  assert.equal((await resolveAlta({ ...scores, latest_snow_reports: failed })).resolved.score?.score, 12);
});

test("a newest row with no rating word does not bring back an older day's score", async () => {
  const { resolved } = await resolveAlta({ resort_scores: ok(row("2026-12-09", 61, null), row("2026-12-08", 81, "great")) });
  assert.deepEqual(resolved.score, { date: "2026-12-09", score: 61, rating: "" });
});
