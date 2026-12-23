import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildAboutParagraphs,
  buildResortFaq,
  buildResortMetaDescription,
  buildResortSchemaDescription,
  pctOfNormalStatus,
  ratingBasisLine,
  reportRatingBasis,
} from "./resort-copy";
import type { ResortWithData, SnowReport, Cam } from "./types";

const WINTER = new Date("2026-01-15T12:00:00Z");
const SUMMER = new Date("2026-07-15T12:00:00Z");

function makeResort(overrides: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "r1",
    name: "Testline Peak",
    slug: "testline-peak",
    state: "CO",
    country: "US",
    region: "Rockies",
    lat: 39.6,
    lng: -106.4,
    website_url: null,
    cam_page_url: null,
    cond_rating: "good",
    snotel_station_id: "1234:CO:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: makeSnow(),
    cams: [makeCam("c1"), makeCam("c2")],
    ...overrides,
  } as ResortWithData;
}

function makeSnow(overrides: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s1",
    resort_id: "r1",
    base_depth: 62,
    new_snow_24h: 7,
    new_snow_48h: 11,
    trails_open: 120,
    trails_total: 150,
    lifts_open: 20,
    lifts_total: 24,
    conditions: "powder,fresh||Deep refills overnight with wind-sheltered stashes holding.",
    source: "snotel",
    updated_at: "2026-01-15T06:00:00Z",
    swe_in: 14.2,
    pct_of_normal: 112,
    trend_7d: "rising",
    outlook: "more_snow",
    auto_cond_rating: "great",
    snowing_now: false,
    ...overrides,
  } as SnowReport;
}

function makeCam(id: string, is_active = true): Cam {
  return {
    id,
    resort_id: "r1",
    name: `Cam ${id}`,
    elevation: null,
    embed_type: "youtube",
    embed_url: null,
    youtube_id: "abc",
    is_active,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: null,
    created_at: "2026-01-01T00:00:00Z",
  } as Cam;
}

test("about paragraphs carry the live numbers", () => {
  const [p1, p2] = buildAboutParagraphs(makeResort(), WINTER);
  assert.match(p1, /Testline Peak is a ski resort in the Rockies, Colorado\./);
  assert.match(p1, /2 webcams/);
  assert.match(p1, /NRCS station/);
  assert.match(p2, /62 inches/);
  assert.match(p2, /112% of this station's 1991–2020 median/);
  assert.match(p2, /7 inches of new snow/);
  assert.match(p2, /Resort-reported: 120 of 150 trails open/);
});

test("region phrasing: 'the' for ranges, dedupe when region names the state", () => {
  const vail = makeResort({ region: "Colorado Rockies", state: "CO" });
  assert.match(buildAboutParagraphs(vail, WINTER)[0], /in the Colorado Rockies\./);
  const pc = makeResort({ region: "Wasatch Range", state: "UT" });
  assert.match(buildAboutParagraphs(pc, WINTER)[0], /in the Wasatch Range, Utah\./);
  const heavenly = makeResort({ region: "Lake Tahoe", state: "CA" });
  assert.match(buildAboutParagraphs(heavenly, WINTER)[0], /in Lake Tahoe, California\./);
});

test("no-station resorts get model wording, never SNOTEL claims", () => {
  const resort = makeResort({ snotel_station_id: null, state: "Chile", country: "CL", region: "Central Andes" });
  const [p1] = buildAboutParagraphs(resort, WINTER);
  assert.match(p1, /is a ski resort in the Central Andes, Chile\./);
  assert.doesNotMatch(p1, /Chile, Chile/);
  assert.match(p1, /weather-model estimates/);
  assert.doesNotMatch(p1, /NRCS/);
  const faq = buildResortFaq(resort, WINTER);
  const provenance = faq[faq.length - 1];
  assert.match(provenance.answer, /Open-Meteo/);
  assert.doesNotMatch(provenance.answer, /NRCS station assigned/);
});

test("1-inch values do not read '1 inches'", () => {
  const resort = makeResort({ snow_report: makeSnow({ base_depth: 1, new_snow_24h: 1 }) });
  const all = buildAboutParagraphs(resort, WINTER).join(" ");
  assert.doesNotMatch(all, /1 inches/);
  assert.match(all, /1 inch/);
});

test("extreme percent-of-normal is suppressed", () => {
  const resort = makeResort({ snow_report: makeSnow({ pct_of_normal: 400 }) });
  const all = buildAboutParagraphs(resort, WINTER).join(" ");
  assert.doesNotMatch(all, /400%/);
});

test("tag-only conditions string never becomes a FAQ answer", () => {
  const resort = makeResort({ snow_report: makeSnow({ conditions: "powder,fresh" }) });
  const faq = buildResortFaq(resort, WINTER);
  assert.equal(faq.find((f) => f.question.includes("conditions")), undefined);
});

test("missing data drops sentences instead of padding", () => {
  const resort = makeResort({
    cams: [],
    snow_report: makeSnow({
      base_depth: null,
      new_snow_24h: null,
      trend_7d: null,
      trails_open: null,
      trails_total: null,
    }),
  });
  const paragraphs = buildAboutParagraphs(resort, WINTER);
  const all = paragraphs.join(" ");
  assert.doesNotMatch(all, /webcam/);
  assert.doesNotMatch(all, /base depth/);
  assert.doesNotMatch(all, /trails/);
});

test("off-season replaces snow claims with the off-season note", () => {
  const paragraphs = buildAboutParagraphs(makeResort(), SUMMER);
  assert.match(paragraphs.join(" "), /off-season/);
  assert.doesNotMatch(paragraphs.join(" "), /base depth is/);
  assert.doesNotMatch(paragraphs.join(" "), /no skiable snow/);
});

test("faq: winter with full data yields the five core questions", () => {
  const faq = buildResortFaq(makeResort(), WINTER);
  const questions = faq.map((f) => f.question);
  assert.equal(faq.length, 5);
  assert.match(questions[0], /How much snow/);
  assert.match(faq[0].answer, /62 inches/);
  assert.match(faq[0].answer, /NRCS station/);
  assert.match(questions[1], /live webcams/);
  assert.match(faq[1].answer, /2 webcams/);
  assert.match(faq[1].answer, /live video/);
  assert.match(questions[2], /conditions/);
  assert.equal(faq[2].answer, "Deep refills overnight with wind-sheltered stashes holding.");
  assert.match(questions[3], /lifts/);
  assert.match(faq[3].answer, /Resort-reported: 20 of 24 lifts and 120 of 150 trails are open/);
  assert.match(questions[4], /snow data come from/);
});

test("faq: inactive cams are not counted", () => {
  const resort = makeResort({ cams: [makeCam("c1"), makeCam("c2", false)] });
  const faq = buildResortFaq(resort, WINTER);
  const camAnswer = faq.find((f) => f.question.includes("webcams"))!.answer;
  assert.match(camAnswer, /1 webcam\b/);
});

test("faq: off-season answers honestly about no skiable snow", () => {
  const faq = buildResortFaq(makeResort(), SUMMER);
  assert.match(faq[0].answer, /off-season/);
  // A late-season base >= 20" is surfaced honestly instead of denied.
  assert.match(faq[0].answer, /62 inch/);
});

test("faq answers are self-contained (name the resort, no dangling pronoun openers)", () => {
  const faq = buildResortFaq(makeResort(), WINTER);
  for (const f of faq) {
    assert.doesNotMatch(f.answer, /^(It|They|This|That)\b/);
  }
});

test("meta description: off-season swaps dead numbers for the coming season", () => {
  const desc = buildResortMetaDescription(makeResort(), SUMMER);
  assert.equal(
    desc,
    "Testline Peak live webcams and snow report. Rockies, Colorado. Opens 2026–27 — first snow and forecasts on PeakCam.",
  );
  assert.doesNotMatch(desc, /62″|base,/);
  // No cams: no webcam claim.
  const noCams = buildResortMetaDescription(makeResort({ cams: [] }), SUMMER);
  assert.match(noCams, /^Testline Peak snow report and ski conditions\. Rockies, Colorado\. Opens/);
  assert.doesNotMatch(noCams, /webcam|\(0/);
});

test("meta description: off-season copy fits a 160-char SERP snippet for the longest catalogue name", () => {
  // The longest name in data/resorts.csv with its real region/state; WINTER is
  // the Andes off-season, so this exercises the off-season branch.
  const osorno = makeResort({
    name: "Volcán Osorno (Centro de Ski y Montaña Volcán Osorno)",
    lat: -41.1278,
    state: "Chile",
    country: "CL",
    region: "Lake District",
    snotel_station_id: null,
  });
  for (const resort of [osorno, makeResort({ ...osorno, cams: [] })]) {
    const desc = buildResortMetaDescription(resort, WINTER);
    assert.match(desc, /^Volcán Osorno \(Centro de Ski y Montaña Volcán Osorno\) /);
    assert.match(desc, /Lake District, Chile\. Opens 2026 — first snow and forecasts on PeakCam\.$/);
    assert.ok(desc.length <= 160, `${desc.length} chars: ${desc}`);
  }
  // Longest northern name + place combination in the catalogue (two-year season label).
  const fortyNine = makeResort({ name: "49 Degrees North Mountain Resort", state: "WA", region: "Selkirk Mountains" });
  const northern = buildResortMetaDescription(fortyNine, SUMMER);
  assert.match(northern, /Selkirk Mountains, Washington\. Opens 2026–27 —/);
  assert.ok(northern.length <= 160, `${northern.length} chars: ${northern}`);
});

test("meta description: off-season omits a missing region and dedupes region/state", () => {
  const noRegion = makeResort({ region: null as unknown as string });
  assert.match(buildResortMetaDescription(noRegion, SUMMER), /snow report\. Colorado\. Opens/);
  const vail = makeResort({ region: "Colorado Rockies" });
  assert.match(buildResortMetaDescription(vail, SUMMER), /snow report\. Colorado Rockies\. Opens/);
});

test("meta description: southern-hemisphere off-season names a single-year season", () => {
  const andes = makeResort({ lat: -33.3, state: "Chile", country: "CL", region: "Central Andes", snotel_station_id: null });
  assert.match(buildResortMetaDescription(andes, WINTER), /Central Andes, Chile\. Opens 2026 — first snow/);
  assert.match(
    buildResortMetaDescription(andes, new Date("2026-11-15T12:00:00Z")),
    /Opens 2027 —/,
  );
});

test("meta description: in season leads with the numbers, one period, full state name", () => {
  const resort = makeResort({
    snow_report: makeSnow({ conditions: "bluebird||Expect clear bluebird skies today.." }),
  });
  const desc = buildResortMetaDescription(resort, WINTER);
  assert.equal(
    desc,
    "Testline Peak live cams — 62″ SNOTEL depth, Expect clear bluebird skies today. 2 webcams available. Real-time snow report for Colorado.",
  );
  assert.doesNotMatch(desc, /\.\./);
  assert.doesNotMatch(desc, /\bCO\b/);
});

test("meta description: in season drops a missing base and tag-only conditions; singular cam", () => {
  const resort = makeResort({
    cams: [makeCam("c1")],
    snow_report: makeSnow({ base_depth: null, conditions: "powder,fresh" }),
  });
  assert.equal(
    buildResortMetaDescription(resort, WINTER),
    "Testline Peak live cams and snow report. 1 webcam available. Real-time snow report for Colorado.",
  );
});

test("meta description: no snow report falls back without a state code", () => {
  assert.equal(
    buildResortMetaDescription(makeResort({ snow_report: null }), WINTER),
    "Live webcams and real-time snow conditions at Testline Peak, Colorado. Check base depth, trail status, and powder reports.",
  );
});

test("meta description: Andes rows in season name the country once", () => {
  const andes = makeResort({ lat: -33.3, state: "Chile", country: "CL", region: "Central Andes" });
  const desc = buildResortMetaDescription(andes, SUMMER);
  assert.match(desc, /Real-time snow report for Chile\.$/);
  assert.doesNotMatch(desc, /Chile, Chile/);
});

test("schema description uses the narrative half of conditions with one period", () => {
  const resort = makeResort({
    snow_report: makeSnow({ conditions: "bluebird||Expect clear bluebird skies today.." }),
  });
  assert.equal(
    buildResortSchemaDescription(resort),
    "Testline Peak — 62″ snow depth (SNOTEL station), Expect clear bluebird skies today. 2 webcams available.",
  );
  const tagOnly = buildResortSchemaDescription(
    makeResort({ snow_report: makeSnow({ conditions: "powder,fresh" }) }),
  );
  assert.doesNotMatch(tagOnly, /\|\||powder,fresh/);
  assert.equal(tagOnly, "Testline Peak — 62″ snow depth (SNOTEL station). 2 webcams available.");
  assert.equal(
    buildResortSchemaDescription(makeResort({ snow_report: null })),
    "Live webcams and snow conditions at Testline Peak, Colorado.",
  );
});

test("schema description labels weather-model and station snow depth by source", () => {
  const model = makeResort({
    snotel_station_id: null,
    snow_report: makeSnow({ source: "open_meteo", conditions: "powder,fresh" }),
  });
  assert.equal(buildResortSchemaDescription(model), "Testline Peak — 62″ snow depth (model estimate). 2 webcams available.");
  assert.doesNotMatch(buildResortSchemaDescription(makeResort()), /model estimate/);
});

test("a model row is never called measured, sensor history or snow that fell", () => {
  const model = makeResort({
    snotel_station_id: null,
    state: "BC",
    country: "CA",
    region: "Coast Mountains",
    snow_report: makeSnow({ source: "open_meteo", base_depth: 68, new_snow_24h: 10, trend_7d: "rising", pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }),
  });
  const [p1, p2] = buildAboutParagraphs(model, WINTER);
  assert.match(p1, /Snow figures on this page are weather-model estimates, not ground-sensor readings\.$/);
  assert.equal(
    p2,
    "The weather model estimates snow depth at 68 inches. It estimates 10 inches of new snow in the last 24 hours. Model estimates show the snowpack has been building over the past week.",
  );
  assert.doesNotMatch(p2, /measured|sensor|fell/i);

  // No base depth: the new-snow sentence names its subject itself.
  const noBase = makeResort({ ...model, snow_report: makeSnow({ ...model.snow_report!, base_depth: null }) });
  assert.match(buildAboutParagraphs(noBase, WINTER)[1], /^The weather model estimates 10 inches of new snow in the last 24 hours\./);

  const now = buildResortFaq(model, WINTER).find((f) => /have right now\?$/.test(f.question))!;
  assert.equal(
    now.answer,
    "A weather model estimates Testline Peak's snow depth at 68 inches. It estimates 10 inches of new snow in the last 24 hours. The figures are weather-model estimates, updated every six hours.",
  );
  assert.doesNotMatch(now.answer, /measured|sensor|fell/i);

  // Off-season, a late base from the model is an estimate, not a reading.
  const late = buildResortFaq(model, SUMMER).find((f) => /have right now\?$/.test(f.question))!;
  assert.match(late.answer, /The latest model estimate still shows 68 inches of snow depth —/);
});

test("a station row keeps the measured wording, and a row from neither source claims neither", () => {
  const [, station] = buildAboutParagraphs(makeResort({ snow_report: makeSnow({ trails_open: null, trails_total: null, pct_of_normal: null }) }), WINTER);
  assert.equal(
    station,
    "The measured snow depth at the assigned NRCS station is 62 inches. 7 inches of new snow fell in the last 24 hours. Sensor history shows the snowpack has been building over the past week.",
  );
  const stationNow = buildResortFaq(makeResort(), WINTER).find((f) => /have right now\?$/.test(f.question))!;
  assert.match(stationNow.answer, /^The assigned NRCS station for Testline Peak shows a measured snow depth of 62 inches\. 7 inches fell in the last 24 hours\./);

  const manual = makeResort({ snotel_station_id: null, snow_report: makeSnow({ source: "manual", trails_open: null, trails_total: null, pct_of_normal: null }) });
  const [, other] = buildAboutParagraphs(manual, WINTER);
  assert.equal(
    other,
    "The reported base depth is 62 inches. 7 inches of new snow is reported in the last 24 hours. Recent reports show the snowpack has been building over the past week.",
  );
  assert.doesNotMatch(other, /measured|sensor|fell|model/i);
  const manualNow = buildResortFaq(manual, WINTER).find((f) => /have right now\?$/.test(f.question))!;
  assert.match(manualNow.answer, /^Testline Peak has a reported base depth of 62 inches\. 7 inches of new snow is reported in the last 24 hours\./);
});

// ── FAQ "right now": the provenance sentence follows the report, not the resort ──

test("the right-now answer ends on the provenance of the report it quotes", () => {
  const rightNow = (r: ResortWithData) => buildResortFaq(r, WINTER).find((f) => /have right now\?$/.test(f.question))!.answer;
  const bare = { trails_open: null, trails_total: null, pct_of_normal: null, swe_in: null };

  // Station resort, station report: measured station depth.
  assert.equal(
    rightNow(makeResort({ snow_report: makeSnow(bare) })),
    "The assigned NRCS station for Testline Peak shows a measured snow depth of 62 inches. 7 inches fell in the last 24 hours. The reading comes from the assigned NRCS station and updates every six hours.",
  );
  assert.equal(
    rightNow(makeResort()),
    "The assigned NRCS station for Testline Peak shows a measured snow depth of 62 inches. 7 inches fell in the last 24 hours. Snow water equivalent is 112% of this station's 1991–2020 median for today's date. The reading comes from the assigned NRCS station and updates every six hours.",
  );

  // A hand-entered, resort-published or pipeline row is neither a model estimate nor a station reading.
  for (const source of ["manual", "resort", "pipeline"] as const) {
    const answer = rightNow(makeResort({ snotel_station_id: null, snow_report: makeSnow({ ...bare, source }) }));
    assert.equal(
      answer,
      "Testline Peak has a reported base depth of 62 inches. 7 inches of new snow is reported in the last 24 hours. Reports update every six hours.",
      source,
    );
    assert.doesNotMatch(answer, /model|sensor|measured|station|fell/i, source);
    // The same row at a resort that has a station assigned still did not come from it.
    assert.equal(rightNow(makeResort({ snow_report: makeSnow({ ...bare, source }) })), answer, `${source} at a station resort`);
  }

  // A station resort whose latest report fell back to the weather model: every sentence says model.
  const fallback = rightNow(makeResort({ snow_report: makeSnow({ ...bare, source: "open_meteo" }) }));
  assert.equal(
    fallback,
    "A weather model estimates Testline Peak's snow depth at 62 inches. It estimates 7 inches of new snow in the last 24 hours. The figures are weather-model estimates, updated every six hours.",
  );
  assert.doesNotMatch(fallback, /NRCS|station|reading|measured|sensor|fell/i);
});

// ── Rating basis (audit #6) ──────────────────────────────────

test("reportRatingBasis reads the stored percent of normal, even one the page withholds", () => {
  // A model report: nothing to check a 36 in base against.
  const model = makeSnow({ source: "open_meteo", base_depth: 36, new_snow_24h: 0, new_snow_48h: 0, swe_in: null, pct_of_normal: null });
  assert.equal(reportRatingBasis(model, "fair"), "base_no_normal");
  // SWE 1.5 in: the 60% is withheld from display, but it is what vetoed the Fair.
  const withheld = makeSnow({ base_depth: 22, new_snow_24h: 0, new_snow_48h: 0, swe_in: 1.5, pct_of_normal: 60 });
  assert.equal(reportRatingBasis(withheld, "poor"), "base_below_normal_line");
  assert.equal(reportRatingBasis(makeSnow(), "great"), "new_snow");
  assert.equal(reportRatingBasis(makeSnow(), "fair"), "adjusted");
  assert.equal(reportRatingBasis(null, "fair"), null);
  assert.equal(reportRatingBasis(makeSnow(), null), null);
});

test("ratingBasisLine speaks only for a Fair with no percent of normal or a Poor on a deep base", () => {
  const quiet = { new_snow_24h: 0, new_snow_48h: 0 };
  const noNormal = makeResort({ cond_rating: "fair", snotel_station_id: null, snow_report: makeSnow({ ...quiet, source: "open_meteo", base_depth: 36, swe_in: null, pct_of_normal: null }) });
  assert.equal(ratingBasisLine(noNormal), "Conditions rating: Fair on base depth alone, with no percent of normal to check it against.");
  const vetoed = makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 30, pct_of_normal: 52 }) });
  assert.equal(ratingBasisLine(vetoed), "Conditions rating: Poor despite the base, because the station is under 70% of normal.");
  // Every other basis prints nothing: the tiles already say why.
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "great" })), null); // new_snow
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "fair", snow_report: makeSnow({ ...quiet, base_depth: 30, pct_of_normal: 95 }) })), null); // base_above_normal_line
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 8 }) })), null); // thin_base
  // The line follows the rating the page shows; if that is not what the numbers give, it stays silent.
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "good", snotel_station_id: null, snow_report: makeSnow({ ...quiet, source: "open_meteo", base_depth: 36, swe_in: null, pct_of_normal: null }) })), null); // adjusted
  assert.equal(ratingBasisLine(makeResort({ snow_report: null })), null);
});

// review r2-1: the line read the stored percentage and said "because the station is under 70% of normal"
// directly under a tile that withholds that percentage ("— Under 2 in. of SWE"), and on a row with no station.
test("ratingBasisLine never contradicts the percent-of-normal tile above it", () => {
  const quiet = { new_snow_24h: 0, new_snow_48h: 0 };
  const WITHHELD = "Conditions rating: Poor despite the base. The station's percent of normal is withheld above, but the rating still checks it, and it is under 70%.";
  // 22 in base on 1.5 in of SWE at a stored 60%: the tile reads "— Under 2 in. of SWE".
  const lowSwe = makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 22, swe_in: 1.5, pct_of_normal: 60 }) });
  assert.equal(pctOfNormalStatus(lowSwe.snow_report, true).status, "withheld_low_swe");
  assert.equal(ratingBasisLine(lowSwe), WITHHELD);
  // A stored 7% on 3 in of SWE: the tile reads "— Outside 10–300%".
  const outOfBand = makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 22, swe_in: 3, pct_of_normal: 7 }) });
  assert.equal(pctOfNormalStatus(outOfBand.snow_report, true).status, "withheld_out_of_band");
  assert.equal(ratingBasisLine(outOfBand), WITHHELD);
  // A published percentage keeps the plain sentence: the tile shows the number it names.
  const published = makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 22, swe_in: 3, pct_of_normal: 60 }) });
  assert.equal(ratingBasisLine(published), "Conditions rating: Poor despite the base, because the station is under 70% of normal.");
  // No station behind the row (a stray percentage on a model row, or a SNOTEL-labelled row on a resort with no
  // station id): the strip has no percent-of-normal tile and there is no station to speak of. Silent.
  const strayModel = makeResort({ cond_rating: "poor", snotel_station_id: null, snow_report: makeSnow({ ...quiet, source: "open_meteo", base_depth: 22, swe_in: null, pct_of_normal: 60 }) });
  assert.equal(pctOfNormalStatus(strayModel.snow_report, false).status, "no_station");
  assert.equal(ratingBasisLine(strayModel), null);
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "poor", snotel_station_id: null, snow_report: makeSnow({ ...quiet, base_depth: 22, swe_in: 3, pct_of_normal: 60 }) })), null);
  // A stored percentage beside a missing SWE reading (the tile reads "— No SWE reading") is not shown either.
  const noSwe = makeResort({ cond_rating: "poor", snow_report: makeSnow({ ...quiet, base_depth: 22, swe_in: null, pct_of_normal: 60 }) });
  assert.equal(pctOfNormalStatus(noSwe.snow_report, true).status, "no_swe");
  assert.equal(ratingBasisLine(noSwe), WITHHELD.replace("is withheld above", "is not shown above"));
  // The Fair-with-nothing-to-check line is untouched, with or without a station.
  assert.equal(ratingBasisLine(makeResort({ cond_rating: "fair", snow_report: makeSnow({ ...quiet, base_depth: 36, swe_in: 6, pct_of_normal: null }) })), "Conditions rating: Fair on base depth alone, with no percent of normal to check it against.");
});

// ── Task 1b: model zero, station/model vs resort base, provenance ──

test("raw model 0 is never presented as a base regardless of station id or season, and leaves no dangling pronoun", () => {
  const cases = [
    { label: "no station", snotel_station_id: null },
    { label: "station fallback", snotel_station_id: "1234:CO:SNTL" },
  ];
  for (const { label, snotel_station_id } of cases) {
    const modelZero = makeResort({
      snotel_station_id,
      snow_report: makeSnow({
        source: "open_meteo",
        base_depth: 0,
        new_snow_24h: 4,
        swe_in: null,
        pct_of_normal: null,
        trend_7d: null,
        trails_open: null,
        trails_total: null,
      }),
    });
    for (const now of [WINTER, SUMMER]) {
      assert.doesNotMatch(buildResortMetaDescription(modelZero, now), /0″|0 inch/, `${label} meta`);
      assert.doesNotMatch(buildResortSchemaDescription(modelZero), /0″|0 inch/, `${label} schema`);
      const faq = buildResortFaq(modelZero, now);
      const q1 = faq.find((f) => /have right now\?$/.test(f.question));
      if (q1) assert.doesNotMatch(q1.answer, /0 inch|0″/, `${label} faq`);
      const about = buildAboutParagraphs(modelZero, now);
      assert.doesNotMatch(about.join(" "), /0 inch|0″/, `${label} about`);
      if (now === WINTER) {
        assert.equal(q1, undefined, `${label} in-season faq drops model-zero Q1`);
        assert.match(about[1], /^The weather model estimates 4 inches of new snow/, `${label} no dangling 'It'`);
      }
    }
    if (snotel_station_id) {
      const [p1] = buildAboutParagraphs(modelZero, WINTER);
      assert.match(p1, /weather-model estimate, not a station reading/, `${label} p1 notes model fallback`);
      const q5 = buildResortFaq(modelZero, WINTER).find((f) => /snow data come from\?$/.test(f.question))!;
      assert.match(q5.answer, /weather-model estimate \(Open-Meteo\), not a station reading/, `${label} q5 notes model fallback`);
    }
  }
});

test("station 0 is kept and station depth / model estimates use concise positive source attribution", () => {
  const stationZero = makeResort({
    snow_report: makeSnow({ base_depth: 0, new_snow_24h: 0, pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }),
  });
  assert.match(buildResortMetaDescription(stationZero, WINTER), /0″ SNOTEL depth/);
  assert.match(buildResortSchemaDescription(stationZero), /0″ snow depth \(SNOTEL station\)/);
  assert.match(buildAboutParagraphs(stationZero, WINTER)[1], /The measured snow depth at the assigned NRCS station is 0 inches\./);
  assert.match(buildResortFaq(stationZero, WINTER)[0].answer, /assigned NRCS station for Testline Peak shows a measured snow depth of 0 inches\./);

  const modelPos = makeResort({
    snotel_station_id: null,
    snow_report: makeSnow({ source: "open_meteo", base_depth: 68, new_snow_24h: 0, pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }),
  });
  assert.match(buildResortMetaDescription(modelPos, WINTER), /68″ est\. snow depth/);
  assert.match(buildResortSchemaDescription(modelPos), /68″ snow depth \(model estimate\)/);
  assert.match(buildAboutParagraphs(modelPos, WINTER)[1], /The weather model estimates snow depth at 68 inches\./);
  assert.match(buildResortFaq(modelPos, WINTER)[0].answer, /A weather model estimates Testline Peak's snow depth at 68 inches\./);
  assert.match(buildResortFaq(modelPos, SUMMER)[0].answer, /68 inches of snow depth —/);
  for (const text of [
    buildResortSchemaDescription(stationZero),
    buildAboutParagraphs(stationZero, WINTER)[1],
    buildResortFaq(stationZero, WINTER)[0].answer,
    buildResortSchemaDescription(modelPos),
    buildAboutParagraphs(modelPos, WINTER)[1],
    buildResortFaq(modelPos, WINTER)[0].answer,
    buildResortFaq(modelPos, SUMMER)[0].answer,
  ]) {
    assert.doesNotMatch(text, /not resort base|not a resort-reported base/);
  }

  const modelNeg = makeResort({
    snotel_station_id: null,
    snow_report: makeSnow({ source: "open_meteo", base_depth: -2, new_snow_24h: 0, pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }),
  });
  assert.doesNotMatch(buildResortMetaDescription(modelNeg, WINTER), /-2″|-2 inch/);
  assert.doesNotMatch(buildResortSchemaDescription(modelNeg), /-2″|-2 inch/);
  assert.doesNotMatch(buildAboutParagraphs(modelNeg, WINTER).join(" "), /-2 inch|-2″/);
  assert.equal(buildResortFaq(modelNeg, WINTER).find((f) => /have right now\?$/.test(f.question)), undefined);
});

test("observed_date is preserved for station reports and ignored for model or orphan snotel rows", () => {
  const dated = makeResort({ snow_report: makeSnow({ observed_date: "2026-01-14", trails_open: null, trails_total: null }) });
  assert.match(buildAboutParagraphs(dated, WINTER)[1], /The station reading is for Jan 14\./);
  assert.match(buildResortFaq(dated, WINTER)[0].answer, /The reading is for Jan 14\./);

  const orphan = makeResort({ snotel_station_id: null, snow_report: makeSnow({ observed_date: "2026-01-14", pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }) });
  assert.doesNotMatch(buildAboutParagraphs(orphan, WINTER)[1], /Jan 14|measured|sensor|fell|NRCS/i);
  assert.doesNotMatch(buildResortFaq(orphan, WINTER)[0].answer, /Jan 14|measured|sensor|fell|NRCS/i);
  assert.doesNotMatch(buildResortSchemaDescription(orphan), /SNOTEL station/);
  assert.doesNotMatch(buildResortMetaDescription(orphan, WINTER), /SNOTEL/);

  const modelDated = makeResort({ snotel_station_id: null, snow_report: makeSnow({ source: "open_meteo", observed_date: "2026-01-14", pct_of_normal: null, swe_in: null, trails_open: null, trails_total: null }) });
  assert.doesNotMatch(buildAboutParagraphs(modelDated, WINTER)[1], /Jan 14/);
  assert.doesNotMatch(buildResortFaq(modelDated, WINTER)[0].answer, /Jan 14/);
});
