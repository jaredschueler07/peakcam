import { test } from "node:test";
import assert from "node:assert/strict";
import {
  conditionsStatusSentence,
  formatMountainTime,
  homeSentence,
  inches,
  isModelEstimate,
  latestUpdatedAt,
  pctOfNormalSentence,
  rankPctOfNormal,
  resortSentence,
  snowLeaders,
  sourceLabel,
  upcomingOpenings,
  type QuotableResort,
  type StatusSentenceInput,
} from "./quotable";
import type { ResortOpening } from "./openings";
import type { SnowReport } from "./types";

// 2026-10-18 12:00 UTC = 6:00 a.m. MDT.
const NOW = new Date("2026-10-18T12:00:00Z");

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
    snowing_now: false,
    ...overrides,
  };
}

function makeResort(
  name: string,
  snow: Partial<SnowReport> | null,
  overrides: Partial<QuotableResort> = {},
): QuotableResort {
  const slug = name.toLowerCase().replace(/\s+/g, "-");
  const station = snow?.source === "open_meteo" || snow?.source === "pipeline" ? null : "415:CO:SNTL";
  return {
    id: `id-${slug}`,
    name,
    slug,
    snotel_station_id: station,
    snow_report: snow ? makeSnow({ resort_id: `id-${slug}`, ...snow }) : null,
    ...overrides,
  };
}

function makeOpening(resort_id: string, projected: string | null, confirmed: string | null = null): ResortOpening {
  return {
    id: `o-${resort_id}`,
    resort_id,
    season: "2026-27",
    projected_open: projected,
    confirmed_open: confirmed,
    closing_date: null,
    source_url: null,
    notes: null,
    updated_at: "2026-10-01T00:00:00Z",
  };
}

// ── Formatting ───────────────────────────────────────────────

test("formatMountainTime renders Mountain time with the zone named, independent of the machine zone", () => {
  assert.equal(formatMountainTime("2026-10-18T12:00:00Z"), "6:00 a.m. MT Oct 18");
  // 11:31 p.m. UTC is still the 18th in Denver (5:31 p.m. MDT).
  assert.equal(formatMountainTime("2026-10-18T23:31:07Z"), "5:31 p.m. MT Oct 18");
  // After the November fall-back the offset is -7 (MST); label stays "MT".
  assert.equal(formatMountainTime("2026-12-01T07:05:00Z"), "12:05 a.m. MT Dec 1");
  assert.equal(formatMountainTime("not a date"), "");
});

test("inches and sourceLabel", () => {
  assert.equal(inches(8), "8 in.");
  assert.equal(inches(0), "0 in.");
  assert.equal(inches(0.25), "0.3 in.");
  assert.equal(sourceLabel("snotel"), "SNOTEL");
  assert.equal(sourceLabel("open_meteo"), "model estimate");
  // audit #5: only Open-Meteo is a "model estimate". The pipeline blend has its own
  // label (the one lib/score.ts already uses) and an unrecognised source says so.
  assert.equal(sourceLabel("pipeline"), "PeakCam blend");
  assert.equal(sourceLabel("manual"), "resort-reported");
  assert.equal(sourceLabel(null), "source unknown");
  assert.equal(sourceLabel(undefined), "source unknown");
  assert.equal(sourceLabel("something-new" as Parameters<typeof sourceLabel>[0]), "source unknown");
  assert.equal(sourceLabel("resort"), "resort-reported");
});

test("isModelEstimate is true for an Open-Meteo row and nothing else", () => {
  assert.equal(isModelEstimate("open_meteo"), true);
  for (const source of ["snotel", "manual", "resort", "pipeline", null, undefined] as const) {
    assert.equal(isModelEstimate(source), false, String(source));
  }
});

test("latestUpdatedAt picks the newest report and ignores nulls and junk", () => {
  assert.equal(
    latestUpdatedAt([
      { updated_at: "2026-10-18T10:29:06Z" },
      null,
      { updated_at: "2026-10-18T16:31:40Z" },
      { updated_at: "garbage" },
      { updated_at: "2026-10-17T16:31:40Z" },
    ]),
    "2026-10-18T16:31:40.000Z",
  );
  assert.equal(latestUpdatedAt([null, undefined]), null);
});

// ── Home: in season ──────────────────────────────────────────

test("home sentence in season: dated by the newest report, SNOTEL leader first, every number labelled", () => {
  const resorts = [
    makeResort("Lagunillas", { source: "open_meteo", new_snow_24h: 8, updated_at: "2026-10-18T13:28:42Z" }),
    makeResort("Breckenridge", { new_snow_24h: 1, updated_at: "2026-10-18T16:31:40Z" }),
    makeResort("Keystone", { new_snow_24h: 0, updated_at: "2026-10-18T16:34:20Z" }),
    makeResort("Portillo", { source: "open_meteo", new_snow_24h: 5, updated_at: "2026-10-18T13:29:01Z" }),
  ];
  const q = homeSentence(resorts, [], NOW);
  assert.equal(
    q.text,
    "As of 10:34 a.m. MT Oct 18, the most new snow in the last 24 h is 1 in. at Breckenridge (SNOTEL) and 8 in. at Lagunillas (model estimate).",
  );
  // The stamp is the newest report overall (Keystone's), not the render clock (6:00 a.m.).
  assert.equal(q.asOf, "2026-10-18T16:34:20.000Z");
  assert.equal(q.href, "/resorts/breckenridge");
  const links = q.segments.filter((s) => s.href).map((s) => [s.text, s.href]);
  assert.deepEqual(links, [
    ["Breckenridge", "/resorts/breckenridge"],
    ["Lagunillas", "/resorts/lagunillas"],
  ]);
  assert.equal(q.segments.map((s) => s.text).join(""), q.text);
});

test("snowLeaders: a larger modelled number never outranks a measured one; one source alone yields its top two", () => {
  const measuredAndModel = snowLeaders([
    makeResort("Model A", { source: "open_meteo", new_snow_24h: 12 }),
    makeResort("Station B", { new_snow_24h: 2 }),
    makeResort("Station C", { new_snow_24h: 4 }),
  ]);
  assert.deepEqual(measuredAndModel.map((r) => r.name), ["Station C", "Model A"]);

  const onlyStations = snowLeaders([
    makeResort("Station B", { new_snow_24h: 2 }),
    makeResort("Station C", { new_snow_24h: 4 }),
    makeResort("Station D", { new_snow_24h: 3 }),
  ]);
  assert.deepEqual(onlyStations.map((r) => r.name), ["Station C", "Station D"]);

  const onlyModels = snowLeaders([
    makeResort("Model A", { source: "open_meteo", new_snow_24h: 1 }),
    makeResort("Model B", { source: "pipeline", new_snow_24h: 1 }),
    makeResort("Model C", { source: "open_meteo", new_snow_24h: 7 }),
  ]);
  // Ties break alphabetically so the sentence is stable between syncs.
  assert.deepEqual(onlyModels.map((r) => r.name), ["Model C", "Model A"]);
});

test("home sentence with a single resort reporting snow names one resort, no dangling 'and'", () => {
  const q = homeSentence([makeResort("Ski Cooper", { new_snow_24h: 1 }), makeResort("Vail", { new_snow_24h: 0 })], [], NOW);
  assert.equal(q.text, "As of 6:00 a.m. MT Oct 18, the most new snow in the last 24 h is 1 in. at Ski Cooper (SNOTEL).");
});

// ── Home: off season ─────────────────────────────────────────

test("home sentence off season: honest zero count and the next three openings, linking /opening-dates", () => {
  const resorts = [
    makeResort("Arapahoe Basin", { new_snow_24h: 0, updated_at: "2026-10-18T16:31:40Z" }),
    makeResort("Keystone", { new_snow_24h: 0, updated_at: "2026-10-18T10:29:06Z" }),
    makeResort("Vail", { new_snow_24h: null }),
    makeResort("Loveland", { new_snow_24h: 0 }),
    makeResort("Copper", null),
  ];
  const openings = [
    makeOpening("id-keystone", "2026-10-31"),
    makeOpening("id-arapahoe-basin", null, "2026-10-24"),
    makeOpening("id-vail", "2026-11-13"),
    makeOpening("id-loveland", "2026-11-06"),
    // Already past: must not be listed as upcoming.
    makeOpening("id-copper", "2026-10-10"),
    // Unknown resort id: skipped, never named.
    makeOpening("id-ghost", "2026-10-20"),
  ];
  const q = homeSentence(resorts, openings, NOW);
  assert.equal(
    q.text,
    "As of 10:31 a.m. MT Oct 18, 0 of 4 resorts report new snow in the last 24 h. First openings: Arapahoe Basin (Oct 24), Keystone (Oct 31), Loveland (Nov 6).",
  );
  assert.equal(q.href, "/opening-dates");
  assert.equal(q.asOf, "2026-10-18T16:31:40.000Z");
});

test("upcomingOpenings counts today as upcoming on the US Pacific day, not the UTC one", () => {
  // 03:00 UTC on Oct 19 is still 8 p.m. Oct 18 in the Pacific zone.
  const lateEvening = new Date("2026-10-19T03:00:00Z");
  const resorts = [makeResort("Keystone", null)];
  const rows = upcomingOpenings([makeOpening("id-keystone", "2026-10-18")], resorts, lateEvening);
  assert.deepEqual(rows.map((r) => r.date), ["2026-10-18"]);
  assert.deepEqual(upcomingOpenings([makeOpening("id-keystone", "2026-10-18")], resorts, new Date("2026-10-19T12:00:00Z")), []);
});

test("home sentence with no reports at all carries no date and no count beyond zero", () => {
  const q = homeSentence([makeResort("Copper", null)], [], NOW);
  assert.equal(q.asOf, null);
  assert.equal(q.text, "0 of 0 resorts report new snow in the last 24 h.");
});

// ── Resort: SNOTEL ───────────────────────────────────────────

test("resort sentence for a SNOTEL resort with station details", () => {
  const q = resortSentence(makeResort("Breckenridge", { updated_at: "2026-10-18T12:00:00Z" }), NOW, {
    station: { name: "Hoosier Pass", elevationFt: 11400 },
  });
  assert.equal(
    q.text,
    "As of 6:00 a.m. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading (Hoosier Pass, 11,400 ft) shows 1 in. of new snow in 24 h, 3 in. in 48 h, snow depth 12 in., snowpack 85% of normal.",
  );
  assert.equal(q.asOf, "2026-10-18T12:00:00.000Z");
  assert.equal(q.href, undefined);
});

// audit #4: "As of" is when PeakCam last read the station. The reading is the
// station's once-a-day value and is named by its own day when the report
// carries one (snow_report.observed_date, lib/provenance.ts).
test("resort sentence names the reading by its own day and never credits the sync time to the sensor", () => {
  const observedNow = new Date("2026-12-09T00:16:00Z");
  const daily = { updated_at: observedNow.toISOString(), observed_date: "2026-12-07", observed_time_zone: "America/Denver" };
  const known = resortSentence(makeResort("Snowbird", { ...daily, new_snow_24h: 0, new_snow_48h: 0, base_depth: 34, swe_in: 8, pct_of_normal: 107 }), observedNow, {
    station: { name: "Snowbird", elevationFt: 9170 },
  });
  assert.equal(
    known.text,
    "As of 5:16 p.m. MT Dec 8, the Snowbird SNOTEL station's latest daily reading (Dec 7; Snowbird, 9,170 ft) shows 0 in. of new snow in 24 h, 0 in. in 48 h, snow depth 34 in., snowpack 107% of normal.",
  );
  assert.equal(known.asOf, "2026-12-09T00:16:00.000Z", "the data clock is still the report's updated_at");

  // Day known, station not in the table: the day alone.
  const noStation = resortSentence(makeResort("Snowbird", daily), observedNow);
  assert.match(noStation.text, /^As of 5:16 p\.m\. MT Dec 8, the Snowbird SNOTEL station's latest daily reading \(Dec 7\) shows 1 in\. of new snow in 24 h/);

  // Day unknown: the station alone, as before.
  const unknownDay = resortSentence(makeResort("Snowbird", { updated_at: "2026-12-09T00:16:00Z" }), NOW, { station: { name: "Snowbird", elevationFt: 9170 } });
  assert.match(unknownDay.text, /latest daily reading \(Snowbird, 9,170 ft\) shows /);

  for (const q of [known, noStation, unknownDay]) assert.doesNotMatch(q.text, /station (\([^)]*\) )?(reports|measures)|Measured/);

  // A model row never gets a reading day, even if one is on the report.
  const model = resortSentence(makeResort("Apex", { source: "open_meteo", observed_date: "2026-12-07" }), NOW);
  assert.doesNotMatch(model.text, /Dec 7|daily reading/);
  // Nor does a SNOTEL-labelled report on a resort with no station.
  const orphan = resortSentence(makeResort("Orphan", { observed_date: "2026-12-07" }, { snotel_station_id: null }), NOW);
  assert.doesNotMatch(orphan.text, /Dec 7/);
});

test("a recent sync never turns a stale snow observation into current powder", () => {
  const now = new Date("2026-12-30T01:00:00Z");
  const daily = makeResort("Loup Loup", {
    updated_at: now.toISOString(), observed_date: "2026-12-26", observed_time_zone: "America/Los_Angeles", base_depth: 15, new_snow_24h: 5,
  });
  const q = resortSentence(daily, now, { station: { name: "Muckamuck", elevationFt: 4450 } });
  assert.equal(q.text, "The last daily reading from Muckamuck was for Dec 26. Current station measurements are unavailable for Loup Loup.");
  const model = makeResort("Apex", { updated_at: now.toISOString(), source: "open_meteo", model_valid_at: "2026-12-26T04:00:00Z" });
  assert.equal(resortSentence(model, now).text, "Current weather model estimates are unavailable for Apex.");
});

test("resort sentence omits the station parenthetical when the station is unknown", () => {
  const q = resortSentence(makeResort("Breckenridge", {}), NOW);
  assert.match(q.text, /^As of 6:00 a\.m\. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading shows 1 in\. of new snow in 24 h/);
  assert.doesNotMatch(q.text, /latest daily reading \(/);
});

test("resort sentence drops null fields instead of printing them", () => {
  const q = resortSentence(makeResort("Breckenridge", { new_snow_48h: null, base_depth: null, pct_of_normal: null }), NOW);
  assert.equal(q.text, "As of 6:00 a.m. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading shows 1 in. of new snow in 24 h.");

  const only48 = resortSentence(makeResort("Breckenridge", { new_snow_24h: null, base_depth: null, pct_of_normal: null }), NOW);
  assert.equal(only48.text, "As of 6:00 a.m. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading shows 3 in. of new snow in 48 h.");

  const empty = resortSentence(
    makeResort("Breckenridge", { new_snow_24h: null, new_snow_48h: null, base_depth: null, pct_of_normal: null }),
    NOW,
  );
  assert.equal(empty.text, "As of 6:00 a.m. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading has no values.");
});

test("resort sentence suppresses percent-of-normal below 2 in. SWE, outside 10–300, and for model rows", () => {
  const lowSwe = resortSentence(makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 29 }), NOW);
  assert.doesNotMatch(lowSwe.text, /of normal/);
  const tooHigh = resortSentence(makeResort("Ski Cooper", { swe_in: 5, pct_of_normal: 900 }), NOW);
  assert.doesNotMatch(tooHigh.text, /of normal/);
  const tooLow = resortSentence(makeResort("Ski Cooper", { swe_in: 5, pct_of_normal: 9 }), NOW);
  assert.doesNotMatch(tooLow.text, /of normal/);
  const edge = resortSentence(makeResort("Ski Cooper", { swe_in: 2, pct_of_normal: 300 }), NOW);
  assert.match(edge.text, /snowpack 300% of normal/);
  const model = resortSentence(makeResort("Whistler", { source: "open_meteo", swe_in: 10, pct_of_normal: 120 }), NOW);
  assert.doesNotMatch(model.text, /of normal/);
});

// ── Resort: model / no report ────────────────────────────────

test("resort sentence for a model resort says so and never claims a station", () => {
  const q = resortSentence(
    makeResort("Lagunillas", {
      source: "open_meteo",
      new_snow_24h: 2,
      new_snow_48h: 2,
      base_depth: 76,
      updated_at: "2026-10-18T13:28:42Z",
    }),
    NOW,
  );
  assert.equal(
    q.text,
    "As of 7:28 a.m. MT Oct 18, a weather-model estimate for Lagunillas puts 2 in. of new snow in 24 h, 2 in. in 48 h, snow depth 76 in.",
  );
  assert.doesNotMatch(q.text, /SNOTEL/);
});

// review r4-2: with no report yet the sentence names an opening date only while it is ahead, and "ahead" was
// judged on US Pacific's day. A resort that is handed over with its location is judged on its own day, the
// one its status chip uses; the catalogue sentences, which carry no location, keep US Pacific.
test("resort sentence with no report: an opening is ahead or passed on the resort's own calendar day", () => {
  const VERMONT = { state: "VT", country: "US", lat: 43.6, lng: -72.8 };
  const ALASKA = { state: "AK", country: "US", lat: 60.97, lng: -149.1 };
  // 01:00 EST on Dec 10 (22:00 PST on Dec 9): a projection for Dec 9 has passed in Vermont.
  const lateEvening = new Date("2026-12-10T06:00:00Z");
  const projected = { opening: makeOpening("id-killington", "2026-12-09") };
  assert.equal(resortSentence(makeResort("Killington", null, VERMONT), lateEvening, projected).text, "No snow report yet this season for Killington.");
  assert.equal(resortSentence(makeResort("Killington", null), lateEvening, projected).text, "No snow report yet this season for Killington; projected opening Dec 9.", "no location: US Pacific, as before");
  // 23:30 AKST on Nov 27 (00:30 PST on Nov 28): an opening confirmed for Nov 27 is still today in Alaska.
  const lastHour = new Date("2026-11-28T08:30:00Z");
  const confirmed = { opening: makeOpening("id-alyeska", null, "2026-11-27") };
  assert.equal(resortSentence(makeResort("Alyeska", null, ALASKA), lastHour, confirmed).text, "No snow report yet this season for Alyeska; opening Nov 27.");
  assert.equal(resortSentence(makeResort("Alyeska", null), lastHour, confirmed).text, "No snow report yet this season for Alyeska.", "no location: US Pacific, as before");
});

// review fix-2: that guard asked for a state AND a country AND a longitude, so a resort handed over with only
// its state or only its country was judged on US Pacific's day, and `typeof NaN === "number"` let a row with
// no usable location through to the longitude fallback (America/New_York). Any one of the three places the
// resort now, and NaN is not a longitude.
test("resort sentence with no report: a state, a country or a finite longitude is enough for the resort's own day; NaN is no location", () => {
  // 01:00 EST and 03:00 in Santiago on Dec 10, 22:00 PST on Dec 9: a projection for Dec 9 has passed in
  // Vermont and in Chile, and is still ahead on US Pacific's day.
  const now = new Date("2026-12-10T06:00:00Z");
  const projected = { opening: makeOpening("id-test", "2026-12-09") };
  const sentence = (location: Partial<QuotableResort>) => resortSentence(makeResort("Test", null, location), now, projected).text;
  const PASSED = "No snow report yet this season for Test.";
  const AHEAD = "No snow report yet this season for Test; projected opening Dec 9.";
  // The reviewer's three cases.
  assert.equal(sentence({ state: "VT", lng: -72.8 }), PASSED, "a state without a country");
  assert.equal(sentence({ country: "CL", lng: -70.13 }), PASSED, "a country without a state");
  assert.equal(sentence({ state: "", country: "", lng: NaN }), AHEAD, "blank codes and a NaN longitude: no location, US Pacific");
  // Any one of the three alone is enough.
  assert.equal(sentence({ state: "VT" }), PASSED, "a state alone");
  assert.equal(sentence({ country: "CL" }), PASSED, "a country alone");
  assert.equal(sentence({ lng: -72.8 }), PASSED, "a finite longitude alone (eastern US)");
  assert.equal(sentence({ state: "VT", lng: NaN }), PASSED, "the state still places it when the longitude is NaN");
  // Nothing usable: US Pacific, as for the catalogue sentences.
  for (const none of [{}, { lng: NaN }, { lat: 44, lng: Infinity }, { state: " ", country: "" }]) {
    assert.equal(sentence(none), AHEAD, `no location ${JSON.stringify(none)}`);
  }
  // A code the tables do not know, with no longitude to place it, is US Pacific too: never the eastern default.
  assert.equal(sentence({ state: "ZZ" }), AHEAD);
  assert.equal(sentence({ state: "ZZ", country: "ZZ", lng: NaN }), AHEAD);
});

// review r1-7: the last branch of resortSentence() was "everything that is not SNOTEL or resort-reported is a
// weather-model estimate". sourceLabel() already names a pipeline row "PeakCam blend" and anything else
// "source unknown"; the sentence has to agree with it.
test("resort sentence: a pipeline blend and an unrecognised source are named for what they are, never as a model", () => {
  const numbers = { new_snow_24h: 2, new_snow_48h: 2, base_depth: 76, updated_at: "2026-10-18T13:28:42Z" };
  const blend = resortSentence(makeResort("Lagunillas", { ...numbers, source: "pipeline" }), NOW);
  assert.equal(blend.text, "As of 7:28 a.m. MT Oct 18, the PeakCam blend for Lagunillas puts 2 in. of new snow in 24 h, 2 in. in 48 h, snow depth 76 in.");
  const unknown = resortSentence(makeResort("Lagunillas", { ...numbers, source: "mystery" as SnowReport["source"] }), NOW);
  assert.equal(unknown.text, "As of 7:28 a.m. MT Oct 18, the latest report for Lagunillas has 2 in. of new snow in 24 h, 2 in. in 48 h, base 76 in. (source unknown).");
  const empty = { new_snow_24h: null, new_snow_48h: null, base_depth: null, pct_of_normal: null, updated_at: "2026-10-18T13:28:42Z" };
  assert.equal(resortSentence(makeResort("Lagunillas", { ...empty, source: "pipeline" }), NOW).text, "As of 7:28 a.m. MT Oct 18, the PeakCam blend for Lagunillas has no readings in its latest run.");
  assert.equal(resortSentence(makeResort("Lagunillas", { ...empty, source: "mystery" as SnowReport["source"] }), NOW).text, "As of 7:28 a.m. MT Oct 18, the latest report for Lagunillas has no readings (source unknown).");
  for (const q of [blend, unknown]) assert.doesNotMatch(q.text, /weather-model|model estimate|SNOTEL|measured/);
  // The words are sourceLabel()'s own, and the Open-Meteo sentence is the only one that says "weather-model".
  assert.ok(blend.text.includes(sourceLabel("pipeline")) && unknown.text.includes(sourceLabel("mystery" as SnowReport["source"])));
  assert.match(resortSentence(makeResort("Lagunillas", { ...numbers, source: "open_meteo" }), NOW).text, /^As of 7:28 a\.m\. MT Oct 18, a weather-model estimate for Lagunillas puts /);
  assert.equal(resortSentence(makeResort("Lagunillas", { ...empty, source: "open_meteo" }), NOW).text, "As of 7:28 a.m. MT Oct 18, the weather-model estimate for Lagunillas has no readings in its latest run.");
});

test("resort sentence with no report names the opening date when one is ahead", () => {
  const projected = resortSentence(makeResort("Breckenridge", null), NOW, {
    opening: makeOpening("id-breckenridge", "2026-11-07"),
  });
  assert.equal(projected.text, "No snow report yet this season for Breckenridge; projected opening Nov 7.");
  assert.equal(projected.href, "/opening-dates");
  assert.equal(projected.asOf, null);

  const confirmed = resortSentence(makeResort("Mammoth", null), NOW, {
    opening: makeOpening("id-mammoth", null, "2026-11-13"),
  });
  assert.equal(confirmed.text, "No snow report yet this season for Mammoth; opening Nov 13.");

  const past = resortSentence(makeResort("Copper", null), NOW, { opening: makeOpening("id-copper", "2026-10-01") });
  assert.equal(past.text, "No snow report yet this season for Copper.");
  const none = resortSentence(makeResort("Copper", null), NOW);
  assert.equal(none.text, "No snow report yet this season for Copper.");
});

// audit #10: these readers looked at confirmed_open / projected_open themselves, so a resort whose lift feed had
// already opened the season (resort_openings.feed_open) was still named as an upcoming opening.
test("a resort the lift feed has already opened is not an upcoming opening, on the home sentence or its own", () => {
  const resorts = [makeResort("Aspen Mountain", null), makeResort("Vail", null), makeResort("Keystone", null), makeResort("Copper", null)];
  const early = { ...makeOpening("id-aspen-mountain", "2026-10-24"), feed_open: "2026-10-17" }; // projected ahead, lifts already ran
  const beforeConfirmed = { ...makeOpening("id-vail", null, "2026-10-23"), feed_open: "2026-10-16" }; // confirmed ahead, lifts already ran
  const sameDay = { ...makeOpening("id-keystone", null, "2026-10-18"), feed_open: "2026-10-18" }; // opens today as announced
  const plain = makeOpening("id-copper", "2026-10-30");
  // NOW is Oct 18 on the Pacific day.
  assert.deepEqual(upcomingOpenings([early, beforeConfirmed, sameDay, plain], resorts, NOW).map((o) => [o.slug, o.date, o.confirmed]), [
    ["keystone", "2026-10-18", true],
    ["copper", "2026-10-30", false],
  ]);
  // Without the feed day both are listed, as before.
  assert.deepEqual(upcomingOpenings([makeOpening("id-aspen-mountain", "2026-10-24"), makeOpening("id-vail", null, "2026-10-23")], resorts, NOW).map((o) => o.slug), ["vail", "aspen-mountain"]);

  assert.equal(resortSentence(makeResort("Aspen Mountain", null), NOW, { opening: early }).text, "No snow report yet this season for Aspen Mountain.");
  assert.equal(resortSentence(makeResort("Vail", null), NOW, { opening: beforeConfirmed }).text, "No snow report yet this season for Vail.");
  assert.equal(resortSentence(makeResort("Keystone", null), NOW, { opening: sameDay }).text, "No snow report yet this season for Keystone; opening Oct 18.");
});

// ── Percent of normal (Sprint 9) ─────────────────────────────

test("rankPctOfNormal keeps only publishable station rows, deepest first", () => {
  const ranked = rankPctOfNormal([
    makeResort("Breckenridge", { swe_in: 6, pct_of_normal: 140 }),
    makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 900 }),
    makeResort("Vail", { swe_in: 3, pct_of_normal: 35 }),
    makeResort("Whistler", { source: "open_meteo", swe_in: 20, pct_of_normal: 200 }),
    makeResort("Keystone", { swe_in: 4, pct_of_normal: null }),
    makeResort("Aspen", null),
  ]);
  assert.deepEqual(ranked.map((r) => [r.name, r.pct]), [
    ["Breckenridge", 140],
    ["Vail", 35],
  ]);
});

test("pctOfNormalSentence: dated leaderboard sentence, and an honest line when nothing is publishable", () => {
  const q = pctOfNormalSentence(
    [
      makeResort("Breckenridge", { swe_in: 6, pct_of_normal: 140, updated_at: "2026-10-18T16:31:40Z" }),
      makeResort("Vail", { swe_in: 3, pct_of_normal: 35 }),
      makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 900 }),
      makeResort("Whistler", { source: "open_meteo", swe_in: 20, pct_of_normal: 200, updated_at: "2026-10-18T20:00:00Z" }),
    ],
    NOW,
  );
  assert.equal(
    q.text,
    "As of 10:31 a.m. MT Oct 18, 2 of 3 SNOTEL-fed resorts have enough snow to measure against normal; the deepest relative to its 1991–2020 median is Breckenridge at 140%, the thinnest Vail at 35%.",
  );
  assert.equal(q.href, "/resorts/breckenridge");

  const none = pctOfNormalSentence([makeResort("Ski Cooper", { swe_in: 0.2, pct_of_normal: 900 })], NOW);
  assert.equal(
    none.text,
    "As of 6:00 a.m. MT Oct 18, none of the 1 SNOTEL-fed resorts has the 2 in. of snow water equivalent needed to compare its snowpack with the 1991–2020 median.",
  );
});

// ── Task 1b: model zero, station/model vs resort base, provenance ──

test("resortSentence omits raw model 0 regardless of station id while keeping station 0", () => {
  for (const snotel_station_id of [null, "415:CO:SNTL"]) {
    const withNewSnow = resortSentence(
      makeResort("Killington", { source: "open_meteo", base_depth: 0, new_snow_24h: 2, new_snow_48h: null, pct_of_normal: null, swe_in: null }, { snotel_station_id }),
      NOW,
    );
    assert.equal(
      withNewSnow.text,
      "As of 6:00 a.m. MT Oct 18, a weather-model estimate for Killington puts 2 in. of new snow in 24 h.",
    );
    const noValues = resortSentence(
      makeResort("Killington", { source: "open_meteo", base_depth: 0, new_snow_24h: null, new_snow_48h: null, pct_of_normal: null, swe_in: null }, { snotel_station_id }),
      NOW,
    );
    assert.equal(
      noValues.text,
      "As of 6:00 a.m. MT Oct 18, the weather-model estimate for Killington has no readings in its latest run.",
    );
  }

  const stationZero = resortSentence(
    makeResort("Breckenridge", { source: "snotel", base_depth: 0, new_snow_24h: 0, new_snow_48h: null, pct_of_normal: null, swe_in: null, observed_date: "2026-10-17" }),
    NOW,
    { station: { name: "Hoosier Pass", elevationFt: 11400 } },
  );
  assert.equal(
    stationZero.text,
    "As of 6:00 a.m. MT Oct 18, the Breckenridge SNOTEL station's latest daily reading (Oct 17; Hoosier Pass, 11,400 ft) shows 0 in. of new snow in 24 h, snow depth 0 in.",
  );
  const modelNeg = resortSentence(
    makeResort("Killington", { source: "open_meteo", base_depth: -2, new_snow_24h: 2, new_snow_48h: null, pct_of_normal: null, swe_in: null }, { snotel_station_id: null }),
    NOW,
  );
  assert.equal(
    modelNeg.text,
    "As of 6:00 a.m. MT Oct 18, a weather-model estimate for Killington puts 2 in. of new snow in 24 h.",
  );
});

test("resortSentence distinguishes station depth, model estimates, and orphan snotel rows by source", () => {
  const orphan = resortSentence(
    makeResort("Orphan", { source: "snotel", base_depth: 24, new_snow_24h: null, new_snow_48h: null, pct_of_normal: null, swe_in: null, observed_date: "2026-10-17" }, { snotel_station_id: null }),
    NOW,
  );
  assert.equal(
    orphan.text,
    "As of 6:00 a.m. MT Oct 18, the latest report for Orphan has snow depth 24 in. (SNOTEL).",
  );
  assert.doesNotMatch(orphan.text, /station's latest daily reading|Oct 17|\.\.|not resort base/);

  const manual = resortSentence(
    makeResort("Manual Peak", { source: "manual", base_depth: 36, new_snow_24h: null, new_snow_48h: null, pct_of_normal: null, swe_in: null }, { snotel_station_id: null }),
    NOW,
  );
  assert.equal(
    manual.text,
    "As of 6:00 a.m. MT Oct 18, Manual Peak reports base 36 in. (resort-reported).",
  );
});

test("conditionsStatusSentence omits raw model 0 and falls through to operator base while keeping station 0", () => {
  const baseInput = (source: string, value: number, operatorIn: number | null): StatusSentenceInput => ({
    status: { value: "OPEN", source: "operator", observedAt: "2026-12-20T18:00:00Z", freshness: { tier: "live", ageHours: 1 } },
    liftsOpen: { value: 5 },
    liftsTotal: { value: 10, source: "operator" },
    baseDepthIn: { value, source, freshness: { tier: "estimated", ageHours: 2 } },
    operatorBaseDepthIn: { value: operatorIn },
    newSnow24hIn: { value: null, source: "none" },
    seasonOpening: { value: null, source: "none" },
    seasonClosing: { value: null },
    depthDisagreement: null,
  });
  const modelZero = conditionsStatusSentence("Whistler", baseInput("model", 0, 24), "2026-12-20");
  assert.doesNotMatch(modelZero.text, /model estimate|0 in\./);
  assert.match(modelZero.text, /base 24 in\. \(operator-reported\)/);

  const modelNeg = conditionsStatusSentence("Whistler", baseInput("model", -2, 24), "2026-12-20");
  assert.doesNotMatch(modelNeg.text, /model estimate|-2 in\./);
  assert.match(modelNeg.text, /base 24 in\. \(operator-reported\)/);

  const modelZeroNoOp = conditionsStatusSentence("Whistler", baseInput("model", 0, null), "2026-12-20");
  assert.doesNotMatch(modelZeroNoOp.text, /model estimate|0 in\.|base/);

  const stationZero = conditionsStatusSentence("Alta", baseInput("snotel", 0, null), "2026-12-20");
  assert.match(stationZero.text, /station depth 0 in\. \(SNOTEL, checked 2 h ago\)/);
  assert.doesNotMatch(stationZero.text, /\bbase 0 in\./);

  const stationPositive = conditionsStatusSentence("Big Sky", {
    ...baseInput("snotel", 75, 46),
    depthDisagreement: { measuredIn: 75, operatorIn: 46 },
  }, "2026-12-20");
  assert.match(stationPositive.text, /station depth 75 in\. \(SNOTEL, checked 2 h ago\), the operator reports 46 in\./);
  assert.doesNotMatch(stationPositive.text, /\bbase 75 in\./);

  const otherStation = conditionsStatusSentence("Whistler", baseInput("station:nws", 42, null), "2026-12-20");
  assert.match(otherStation.text, /station depth 42 in\. \(NWS station, checked 2 h ago\)/);
  assert.doesNotMatch(otherStation.text, /\bbase 42 in\./);

  const modelPositive = conditionsStatusSentence("Portillo", baseInput("model", 20, null), "2026-12-20");
  assert.match(modelPositive.text, /modeled depth 20 in\. \(model estimate, checked 2 h ago\)/);
  assert.doesNotMatch(modelPositive.text, /\bbase 20 in\./);

  const derivedDepth = conditionsStatusSentence("Orphan", baseInput("derived", 30, null), "2026-12-20");
  assert.match(derivedDepth.text, /snow depth 30 in\. \(derived, checked 2 h ago\)/);
  assert.doesNotMatch(derivedDepth.text, /\bbase 30 in\./);

  const official = conditionsStatusSentence("Alta", baseInput("operator", 46, null), "2026-12-20");
  assert.match(official.text, /base 46 in\. \(operator-reported, checked 2 h ago\)/);
});
