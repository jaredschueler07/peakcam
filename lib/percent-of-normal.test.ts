import { test } from "node:test";
import assert from "node:assert/strict";
import { buildPctOfNormalPage, countStationFed, PCT_OF_NORMAL_RULE, phaseCopy } from "./percent-of-normal";
import {
  PCT_OF_NORMAL_MAX,
  PCT_OF_NORMAL_MIN,
  PCT_OF_NORMAL_MIN_SWE_IN,
  PCT_OF_NORMAL_NULL_COPY,
  PCT_OF_NORMAL_STATUSES,
  isPctOfNormalWithheld,
  pctOfNormalNullText,
  pctOfNormalStatus,
  publishablePctOfNormal,
  storedPctOfNormal,
  type PctOfNormalStatus,
} from "./resort-copy";
import type { QuotableResort } from "./quotable";
import type { SnowReport } from "./types";

// 2026-10-18 12:00 UTC = 6:00 a.m. MDT, an off-season month for the split.
const OCTOBER = new Date("2026-10-18T12:00:00Z");
const JANUARY = new Date("2027-01-15T12:00:00Z");

function makeSnow(overrides: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s1",
    resort_id: "r1",
    base_depth: 12,
    new_snow_24h: 1,
    new_snow_48h: 3,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "snotel",
    updated_at: "2026-10-18T12:00:00Z",
    swe_in: 4,
    pct_of_normal: 85,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: null,
    ...overrides,
  } as SnowReport;
}

function makeResort(name: string, snow: Partial<SnowReport> | null, station = true): QuotableResort {
  const slug = name.toLowerCase().replace(/\s+/g, "-");
  return {
    id: `id-${slug}`,
    name,
    slug,
    snotel_station_id: station ? `${slug}-stn` : null,
    snow_report: snow ? makeSnow(snow) : null,
  };
}

// Every way a row can be unpublishable, plus the rows that must survive.
const FIXTURE: QuotableResort[] = [
  makeResort("Breckenridge", { swe_in: 6, pct_of_normal: 140, updated_at: "2026-10-18T16:31:40Z" }),
  makeResort("Vail", { swe_in: 3, pct_of_normal: 35 }),
  makeResort("Alta", { swe_in: 2, pct_of_normal: 300 }), // on both edges, inclusive
  makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 900 }), // October dusting
  makeResort("Loveland", { swe_in: 1.9, pct_of_normal: 120 }), // just under the SWE floor
  makeResort("Monarch", { swe_in: 5, pct_of_normal: 9 }), // under the band
  makeResort("Wolf Creek", { swe_in: 5, pct_of_normal: 301 }), // over the band
  makeResort("Whistler", { source: "open_meteo", swe_in: 20, pct_of_normal: 200 }), // model row
  makeResort("Stowe", { swe_in: 8, pct_of_normal: 110 }, false), // snotel source but no station id
  makeResort("Keystone", { swe_in: 4, pct_of_normal: null }),
  makeResort("Aspen", null),
];

test("buildPctOfNormalPage lists exactly the rows publishablePctOfNormal accepts, deepest first", () => {
  const page = buildPctOfNormalPage(FIXTURE, OCTOBER);
  assert.deepEqual(
    page.ranked.map((r) => [r.name, r.pct, r.sweIn]),
    [
      ["Alta", 300, 2],
      ["Breckenridge", 140, 6],
      ["Vail", 35, 3],
    ],
  );

  // The page's filter is the shared rule, not a copy of it: every fixture
  // resort is on the page iff publishablePctOfNormal says it may be.
  const listed = new Set(page.ranked.map((r) => r.slug));
  for (const r of FIXTURE) {
    const allowed = publishablePctOfNormal(r.snow_report, Boolean(r.snotel_station_id)) != null;
    assert.equal(listed.has(r.slug), allowed, `${r.name} listed=${listed.has(r.slug)} allowed=${allowed}`);
  }
  for (const row of page.ranked) {
    assert.ok(row.pct >= PCT_OF_NORMAL_MIN && row.pct <= PCT_OF_NORMAL_MAX, `${row.name} ${row.pct}% outside band`);
    assert.ok(row.sweIn >= PCT_OF_NORMAL_MIN_SWE_IN, `${row.name} ${row.sweIn} in. under the SWE floor`);
  }

  assert.equal(page.phase, "season");
  // Breckenridge, Vail, Alta, Ski Cooper, Loveland, Monarch, Wolf Creek, Keystone: station + snotel source.
  assert.equal(page.stationFedCount, 8);
  assert.equal(countStationFed(FIXTURE), 8);
  // Dated by the newest station report, surfaced for WebPage.dateModified.
  assert.equal(page.asOf, "2026-10-18T16:31:40.000Z");
  assert.equal(page.sentence.asOf, page.asOf);
  assert.match(page.sentence.text, /^As of 10:31 a\.m\. MT Oct 18, 3 of 8 SNOTEL-fed resorts/);
  assert.match(page.sentence.text, /Alta at 300%, the thinnest Vail at 35%\.$/);
});

test("with nothing publishable the page is honest and season-aware", () => {
  const dusting = [
    makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 900 }),
    makeResort("Whistler", { source: "open_meteo", swe_in: 20, pct_of_normal: 200 }),
  ];

  const october = buildPctOfNormalPage(dusting, OCTOBER);
  assert.deepEqual(october.ranked, []);
  assert.equal(october.phase, "pre-season");
  assert.equal(october.stationFedCount, 1);
  assert.equal(
    october.sentence.text,
    "As of 6:00 a.m. MT Oct 18, none of the 1 SNOTEL-fed resorts has the 2 in. of snow water equivalent needed to compare its snowpack with the 1991–2020 median.",
  );
  assert.match(phaseCopy(october.phase, october.stationFedCount), /early in the water year/);

  const january = buildPctOfNormalPage(dusting, JANUARY);
  assert.equal(january.phase, "early");
  assert.match(phaseCopy(january.phase, january.stationFedCount), /under way/);

  const empty = buildPctOfNormalPage([], OCTOBER);
  assert.equal(empty.asOf, null);
  assert.equal(empty.stationFedCount, 0);
  assert.equal(empty.phase, "pre-season");
});

test("the rule copy quotes the live thresholds", () => {
  assert.match(PCT_OF_NORMAL_RULE, new RegExp(`${PCT_OF_NORMAL_MIN_SWE_IN} in\\. of SWE`));
  assert.match(PCT_OF_NORMAL_RULE, new RegExp(`between ${PCT_OF_NORMAL_MIN}% and ${PCT_OF_NORMAL_MAX}%`));
  assert.match(PCT_OF_NORMAL_RULE, /1991–2020 median/);
  assert.match(phaseCopy("season", 40), new RegExp(`below ${PCT_OF_NORMAL_MIN_SWE_IN} in\\. of SWE`));
});

// ── One status helper for every surface (audit #6b) ──────────

test("pctOfNormalStatus names each of the seven states", () => {
  const status = (snow: Partial<SnowReport> | null, hasStation = true) => pctOfNormalStatus(snow ? makeSnow(snow) : null, hasStation);
  assert.deepEqual(status({ swe_in: 4, pct_of_normal: 85 }), { status: "published", pct: 85 });
  assert.deepEqual(status(null), { status: "no_report", pct: null });
  assert.deepEqual(status({ source: "open_meteo", swe_in: null, pct_of_normal: null }, false), { status: "no_station", pct: null });
  assert.deepEqual(status({ swe_in: null, pct_of_normal: null }), { status: "no_swe", pct: null });
  assert.deepEqual(status({ swe_in: 6.5, pct_of_normal: null }), { status: "no_normal", pct: null });
  assert.deepEqual(status({ swe_in: 1.8, pct_of_normal: 41 }), { status: "withheld_low_swe", pct: null });
  assert.deepEqual(status({ swe_in: 6, pct_of_normal: 450 }), { status: "withheld_out_of_band", pct: null });
  // The band and the floor are inclusive.
  assert.equal(status({ swe_in: PCT_OF_NORMAL_MIN_SWE_IN, pct_of_normal: PCT_OF_NORMAL_MIN }).status, "published");
  assert.equal(status({ swe_in: PCT_OF_NORMAL_MIN_SWE_IN, pct_of_normal: PCT_OF_NORMAL_MAX }).status, "published");
  assert.equal(status({ swe_in: 6, pct_of_normal: PCT_OF_NORMAL_MIN - 1 }).status, "withheld_out_of_band");
  assert.equal(status({ swe_in: 6, pct_of_normal: PCT_OF_NORMAL_MAX + 1 }).status, "withheld_out_of_band");
});

test("pctOfNormalStatus checks in a fixed order, so each row has one reason", () => {
  const status = (snow: Partial<SnowReport>, hasStation = true) => pctOfNormalStatus(makeSnow(snow), hasStation).status;
  // A model row with a stray percentage is a model row.
  assert.equal(status({ source: "open_meteo", swe_in: 20, pct_of_normal: 200 }), "no_station");
  // A station-sourced row on a resort with no station id has nothing to name.
  assert.equal(status({ swe_in: 8, pct_of_normal: 110 }, false), "no_station");
  // No SWE wins over no percentage, and over a stored percentage that could not have been computed from it.
  assert.equal(status({ swe_in: null, pct_of_normal: null }), "no_swe");
  assert.equal(status({ swe_in: null, pct_of_normal: 110 }), "no_swe");
  // No percentage wins over thin SWE: there is nothing to withhold.
  assert.equal(status({ swe_in: 0.4, pct_of_normal: null }), "no_normal");
  // Thin SWE wins over the band: 900% on an October dusting is "too little SWE", not "out of band".
  assert.equal(status({ swe_in: 0.2, pct_of_normal: 900 }), "withheld_low_swe");
});

test("publishablePctOfNormal is the published branch of pctOfNormalStatus, for every fixture row", () => {
  const seen = new Set<PctOfNormalStatus>();
  for (const r of FIXTURE) {
    const hasStation = Boolean(r.snotel_station_id);
    const { status, pct } = pctOfNormalStatus(r.snow_report, hasStation);
    seen.add(status);
    assert.equal(publishablePctOfNormal(r.snow_report, hasStation), status === "published" ? pct : null, r.name);
    assert.equal(pct != null, status === "published", `${r.name}: a figure only when published`);
  }
  // The fixture covers every state but a missing SWE reading, which the table test above pins.
  assert.deepEqual([...seen].sort(), PCT_OF_NORMAL_STATUSES.filter((s) => s !== "no_swe").sort());
  // The rows that publish are the same three as before the helper existed.
  assert.deepEqual(FIXTURE.filter((r) => publishablePctOfNormal(r.snow_report, Boolean(r.snotel_station_id)) != null).map((r) => r.name), ["Breckenridge", "Vail", "Alta"]);
});

test("every unpublished state has a short label and a sentence, quoting the rule's own numbers", () => {
  assert.deepEqual(Object.keys(PCT_OF_NORMAL_NULL_COPY).sort(), PCT_OF_NORMAL_STATUSES.filter((s) => s !== "published").sort());
  for (const [status, copy] of Object.entries(PCT_OF_NORMAL_NULL_COPY)) {
    assert.ok(copy.short.length > 0 && copy.short.length <= 24, `${status} short label must fit a tile: "${copy.short}"`);
    assert.match(copy.note, /\.$/, `${status} note is a sentence`);
  }
  assert.equal(PCT_OF_NORMAL_NULL_COPY.withheld_low_swe.short, `Under ${PCT_OF_NORMAL_MIN_SWE_IN} in. of SWE`);
  assert.match(PCT_OF_NORMAL_NULL_COPY.withheld_low_swe.note, new RegExp(`under ${PCT_OF_NORMAL_MIN_SWE_IN} in\\. of snow water equivalent`));
  assert.equal(PCT_OF_NORMAL_NULL_COPY.withheld_out_of_band.short, `Outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX}%`);
  assert.match(PCT_OF_NORMAL_NULL_COPY.withheld_out_of_band.note, new RegExp(`outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX}%`));
  // review r2-4: `no_station` is every report that is not a reading from an assigned station (a model run, a
  // resort or hand-entered report, a blend, a SNOTEL-labelled row with no station id). The note used to call
  // all of them "weather-model estimates"; it now says what the check is and gives the model as the example.
  assert.equal(PCT_OF_NORMAL_NULL_COPY.no_station.note, "No percent of normal: this report is not a reading from an assigned NRCS station (a weather-model estimate, for example), so there is no station record to compare it with.");
  assert.doesNotMatch(PCT_OF_NORMAL_NULL_COPY.no_station.note, /these are weather-model estimates/);
  for (const source of ["open_meteo", "manual", "resort", "pipeline"] as const) {
    assert.equal(pctOfNormalStatus(makeSnow({ source, swe_in: 8, pct_of_normal: 110 }), true).status, "no_station", `${source} is no_station whatever it carries`);
  }
  assert.equal(pctOfNormalStatus(makeSnow({ swe_in: 8, pct_of_normal: 110 }), false).status, "no_station", "a SNOTEL-labelled row on a resort with no station id");
  assert.match(PCT_OF_NORMAL_NULL_COPY.no_swe.note, /not reporting snow water equivalent/);
  assert.match(PCT_OF_NORMAL_NULL_COPY.no_normal.note, /no usable 1991–2020 median/);
});

test("pctOfNormalNullText puts the reason after the surface's own placeholder", () => {
  assert.equal(pctOfNormalNullText("no_station", "n/a"), "n/a (no station)");
  assert.equal(pctOfNormalNullText("no_swe", "n/a"), "n/a (no SWE reading)");
  assert.equal(pctOfNormalNullText("no_normal", "—"), "— (no normal for this date)");
  assert.equal(pctOfNormalNullText("withheld_low_swe", "—"), "— (under 2 in. of SWE)");
  assert.equal(pctOfNormalNullText("withheld_out_of_band", "n/a"), "n/a (outside 10–300%)");
  // No status to read (a document from before the field existed): the bare placeholder, as before.
  assert.equal(pctOfNormalNullText(undefined, "n/a"), "n/a");
  assert.equal(pctOfNormalNullText(null, "—"), "—");
  assert.equal(pctOfNormalNullText("published", "n/a"), "n/a");
});

// ── The Snow Score sync's view of the rule (audit #6c) ───────

test("only the two withheld states count as withheld: a stored percentage exists and is held back", () => {
  assert.deepEqual(PCT_OF_NORMAL_STATUSES.filter(isPctOfNormalWithheld), ["withheld_low_swe", "withheld_out_of_band"]);
});

test("storedPctOfNormal applies the rule to a REST row and says when a stored percentage was withheld", () => {
  const row = (swe_in: number | string | null, pct_of_normal: number | string | null, source = "snotel") => ({ source, swe_in, pct_of_normal });
  assert.deepEqual(storedPctOfNormal(row(9.5, 118), true), { pct: 118, withheld: false });
  // Copper Mountain on the capture day, and an October dusting: stored, withheld.
  assert.deepEqual(storedPctOfNormal(row(1.8, 41), true), { pct: null, withheld: true });
  assert.deepEqual(storedPctOfNormal(row(6, 450), true), { pct: null, withheld: true });
  // Nothing stored, or nothing to compare with: not "withheld".
  assert.deepEqual(storedPctOfNormal(row(6, null), true), { pct: null, withheld: false });
  assert.deepEqual(storedPctOfNormal(row(null, null), true), { pct: null, withheld: false });
  assert.deepEqual(storedPctOfNormal(row(null, null, "open_meteo"), false), { pct: null, withheld: false });
  assert.deepEqual(storedPctOfNormal(row(9.5, 118, "open_meteo"), true), { pct: null, withheld: false });
  assert.deepEqual(storedPctOfNormal(row(9.5, 118), false), { pct: null, withheld: false });
  // PostgREST can return a numeric column as a string.
  assert.deepEqual(storedPctOfNormal(row("9.5", "118"), true), { pct: 118, withheld: false });
  assert.deepEqual(storedPctOfNormal(row("1.8", "41"), true), { pct: null, withheld: true });
  assert.deepEqual(storedPctOfNormal(row("n/a", "41"), true), { pct: null, withheld: false });
  // It agrees with the display rule on every fixture row.
  for (const r of FIXTURE) {
    if (!r.snow_report) continue;
    const hasStation = Boolean(r.snotel_station_id);
    assert.equal(storedPctOfNormal(r.snow_report, hasStation).pct, publishablePctOfNormal(r.snow_report, hasStation), r.name);
  }
});
