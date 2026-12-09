import { test } from "node:test";
import assert from "node:assert/strict";
import { CURRENT_SEASON, type ResortOpening } from "./openings";
import { isKnownNotOperating, powderTickerRows, POWDER_TICKER_LIMIT, type PowderTickerResort } from "./powder-ticker";
import { POWDER_DAY_IN } from "./season-stats";
import type { SnowReport, SnowReportSource } from "./types";

// 2026-12-09 19:00 UTC: noon in Colorado, 11 a.m. in British Columbia, 4 p.m.
// in Santiago. Every resort below is on Dec 9 of its own calendar.
const NOW = new Date("2026-12-09T19:00:00Z");

function snow(newSnow24h: number | null, source: SnowReportSource = "snotel"): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 40,
    new_snow_24h: newSnow24h,
    new_snow_48h: null,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source,
    updated_at: "2026-12-09T12:15:00Z",
    swe_in: null,
    pct_of_normal: null,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: null,
    snowing_now: false,
  };
}

function resort(name: string, report: SnowReport | null, over: Partial<PowderTickerResort> = {}): PowderTickerResort {
  const slug = name.toLowerCase().replace(/\s+/g, "-");
  return { id: `id-${slug}`, slug, name, state: "CO", country: "US", lat: 39.5, lng: -106, snow_report: report, ...over };
}

function opening(resortId: string, over: Partial<ResortOpening> = {}): ResortOpening {
  return {
    id: `o-${resortId}`,
    resort_id: resortId,
    season: CURRENT_SEASON,
    projected_open: null,
    confirmed_open: null,
    closing_date: null,
    source_url: null,
    notes: null,
    updated_at: "2026-12-01T00:00:00Z",
    ...over,
  };
}

// ── Threshold, source flag, order, limit ─────────────────────

test("the threshold is POWDER_DAY_IN: one inch under is out, the threshold itself is in", () => {
  const rows = powderTickerRows(
    [resort("Under", snow(POWDER_DAY_IN - 1)), resort("At", snow(POWDER_DAY_IN)), resort("Over", snow(POWDER_DAY_IN + 4))],
    [],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.name), ["Over", "At"]);
  assert.equal(POWDER_DAY_IN, 8);
});

test("a weather-model row is flagged, a station row is not", () => {
  const rows = powderTickerRows(
    [resort("Shames Mountain", snow(10, "open_meteo"), { state: "BC", country: "CA", lat: 54.49, lng: -128.96 }), resort("Alta", snow(12, "snotel"))],
    [],
    NOW,
  );
  assert.deepEqual(rows, [
    { slug: "alta", name: "Alta", snow24h: 12, modelEstimate: false },
    { slug: "shames-mountain", name: "Shames Mountain", snow24h: 10, modelEstimate: true },
  ]);
});

test("only an open_meteo row counts as a model estimate", () => {
  for (const source of ["snotel", "manual", "resort", "pipeline"] as SnowReportSource[]) {
    assert.equal(powderTickerRows([resort("X", snow(9, source))], [], NOW)[0].modelEstimate, false, source);
  }
});

test("rows are ordered by new snow, ties by name, and the name keeps its own case", () => {
  const rows = powderTickerRows(
    [resort("Brighton", snow(9)), resort("Alta", snow(9)), resort("Snowbird", snow(14)), resort("Solitude", snow(8))],
    [],
    NOW,
  );
  assert.deepEqual(rows.map((r) => `${r.name} ${r.snow24h}`), ["Snowbird 14", "Alta 9", "Brighton 9", "Solitude 8"]);
});

test("at most eight rows by default, and the limit is a parameter", () => {
  const many = Array.from({ length: 12 }, (_, i) => resort(`Resort ${String(i).padStart(2, "0")}`, snow(8 + i)));
  assert.equal(POWDER_TICKER_LIMIT, 8);
  assert.equal(powderTickerRows(many, [], NOW).length, 8);
  assert.equal(powderTickerRows(many, [], NOW)[0].snow24h, 19);
  assert.equal(powderTickerRows(many, [], NOW, 4).length, 4);
});

test("a resort with no report, or no 24 h number, is skipped", () => {
  assert.deepEqual(powderTickerRows([resort("No Report", null), resort("No Number", snow(null))], [], NOW), []);
});

// ── Season gate: the dates on file, by the status chip's own rule ────────────

test("a projected opening still ahead is left out (Shames Mountain, 2026-12-09)", () => {
  const shames = resort("Shames Mountain", snow(10, "open_meteo"), { state: "BC", country: "CA", lat: 54.49, lng: -128.96 });
  const openings = [opening(shames.id, { projected_open: "2026-12-12" })];
  assert.deepEqual(powderTickerRows([shames], openings, NOW), []);
  assert.equal(isKnownNotOperating(shames, openings[0], NOW), true);
});

test("a projected opening today still counts as ahead; the day after, it is unknown and the row shows", () => {
  const r = resort("Projected", snow(10));
  assert.deepEqual(powderTickerRows([r], [opening(r.id, { projected_open: "2026-12-09" })], NOW), []);
  assert.equal(powderTickerRows([r], [opening(r.id, { projected_open: "2026-12-08" })], NOW).length, 1);
});

test("a confirmed opening still ahead is left out", () => {
  const r = resort("Confirmed", snow(11));
  assert.deepEqual(powderTickerRows([r], [opening(r.id, { confirmed_open: "2026-12-18" })], NOW), []);
});

test("a projection that passed without confirmation is unknown, so the row stays", () => {
  const r = resort("Passed Projection", snow(9));
  const rows = powderTickerRows([r], [opening(r.id, { projected_open: "2026-11-20" })], NOW);
  assert.deepEqual(rows.map((row) => row.name), ["Passed Projection"]);
  assert.equal(isKnownNotOperating(r, opening(r.id, { projected_open: "2026-11-20" }), NOW), false);
});

test("a resort with no opening row stays: most of the catalogue has none", () => {
  const r = resort("No Dates", snow(9));
  assert.equal(powderTickerRows([r], [], NOW).length, 1);
  assert.equal(powderTickerRows([r], [opening("id-someone-else", { projected_open: "2026-12-20" })], NOW).length, 1);
  assert.equal(isKnownNotOperating(r, null, NOW), false);
});

test("a confirmed opening that has passed stays; a closing date that has passed is left out", () => {
  const open = resort("Open", snow(9));
  const closed = resort("Closed", snow(13));
  const rows = powderTickerRows(
    [open, closed],
    [opening(open.id, { confirmed_open: "2026-11-20" }), opening(closed.id, { confirmed_open: "2026-11-01", closing_date: "2026-12-06" })],
    NOW,
  );
  assert.deepEqual(rows.map((r) => r.name), ["Open"]);
});

test("a feed opening in the past opens the season even when the projected date is still ahead", () => {
  const r = resort("Early Opener", snow(10));
  const rows = powderTickerRows([r], [opening(r.id, { projected_open: "2026-12-15", feed_open: "2026-12-05" })], NOW);
  assert.deepEqual(rows.map((row) => row.name), ["Early Opener"]);
});

test("a Southern-hemisphere resort with its closing date ahead stays; once it has passed it is left out", () => {
  const andes = { state: "Chile", country: "CL", lat: -32.83, lng: -70.13 };
  const inSeason = resort("Portillo", snow(15, "open_meteo"), andes);
  const closed = resort("La Parva", snow(9, "open_meteo"), andes);
  const rows = powderTickerRows(
    [inSeason, closed],
    [opening(inSeason.id, { season: "2026", closing_date: "2026-12-20" }), opening(closed.id, { season: "2026", closing_date: "2026-10-04" })],
    NOW,
  );
  assert.deepEqual(rows, [{ slug: "portillo", name: "Portillo", snow24h: 15, modelEstimate: true }]);
});

test("the day is the resort's own: an opening tomorrow in UTC that is already today at the resort", () => {
  // 2026-12-12 03:00 UTC is still Dec 11 in British Columbia (7 p.m. PST).
  const lateEvening = new Date("2026-12-12T03:00:00Z");
  const shames = resort("Shames Mountain", snow(10, "open_meteo"), { state: "BC", country: "CA", lat: 54.49, lng: -128.96 });
  assert.equal(isKnownNotOperating(shames, opening(shames.id, { confirmed_open: "2026-12-12" }), lateEvening), true);
  assert.equal(isKnownNotOperating(shames, opening(shames.id, { confirmed_open: "2026-12-11" }), lateEvening), false);
});
