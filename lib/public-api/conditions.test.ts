import { test } from "node:test";
import assert from "node:assert/strict";
import type { Cam, OperatorStatusRow, ResortStationJoined, ResortWithData, SnowReport } from "@/lib/types";
import type { ResortOpening } from "@/lib/openings";
import { ResortConditionsSchema } from "./schema";
import { buildResortConditions, operatorReportFromRow, serializeConditions } from "./conditions";
import { serializeResort } from "./serialize";
import { buildJsonSchemas, schemaUrl } from "./json-schemas";
import { buildOpenApiDocument } from "./openapi";
import { conditionsStatusSentence } from "@/lib/quotable";
import { projectionPassed, projectionPassedNote, statusChipDisplay } from "@/lib/conditions-contract";

// P6: the conditions envelope for every kind of resort in the catalogue —
// SNOTEL-fed and open, model-fed and off season, pre-season with a
// confirmed date, projected only, no report at all — must validate against
// its own schema, and no resort may read OPEN without an operator feed or a
// confirmed opening-date source. No env, no network.

const NOW = new Date("2026-12-20T18:00:00Z"); // 11:00 Mountain, 10:00 Pacific
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function report(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "sr", resort_id: "r", base_depth: 42, new_snow_24h: 6, new_snow_48h: 11, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: "Powder Day,Bluebird||Cold and clear behind the front.", source: "snotel", updated_at: hoursAgo(5), swe_in: 9.5, pct_of_normal: 118, trend_7d: "rising", outlook: "more_snow", auto_cond_rating: "great", snowing_now: false,
    ...over,
  };
}

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1", resort_id: "r", name: "Summit", elevation: null, embed_type: "image", embed_url: "https://cams.example.com/a.jpg", youtube_id: null,
    is_active: true, consecutive_failures: 0, auto_disabled: false, last_checked_at: hoursAgo(1), created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function resort(slug: string, name: string, over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: `id-${slug}`, name, slug, state: "CO", country: "US", region: "Colorado Rockies", lat: 39.5, lng: -106.1, website_url: null, cam_page_url: null, cond_rating: "good",
    snotel_station_id: "842:CO:SNTL", x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: "2026-01-01T00:00:00Z", snow_report: report(), cams: [cam()],
    lifts_total: 11, runs_total: 119,
    ...over,
  };
}

function opening(resortId: string, over: Partial<ResortOpening> = {}): ResortOpening {
  return { id: `o-${resortId}`, resort_id: resortId, season: "2026-27", projected_open: null, confirmed_open: null, closing_date: null, source_url: "https://example.com/opening", notes: null, updated_at: "2026-10-01T00:00:00Z", ...over };
}

function operatorRow(resortId: string, over: Partial<OperatorStatusRow> = {}): OperatorStatusRow {
  return {
    resort_id: resortId, id: `os-${resortId}`, source: "liftie", source_id: "alta", observed_at: hoursAgo(1), fetched_at: hoursAgo(1),
    lifts_open: 7, lifts_hold: 1, lifts_scheduled: 0, lifts_closed: 3, lifts_total: 11, trails_open: null, trails_total: null, base_depth_in: null, surface: null, opening_date: null,
    source_url: "https://www.alta.com/lift-terrain-status", verified: false,
    ...over,
  };
}

const STATIONS: ResortStationJoined[] = [
  { role: "summit", distance_km: 2.3, rank: 1, station: { id: "st-amb", source: "nws", source_id: "AMB", name: "ALTA - MT BALDY", lat: 40.57, lng: -111.64, elevation_ft: 11066, kind: "nws_obs" }, latest: { station_id: "st-amb", observed_at: hoursAgo(1), snow_depth_in: null, swe_in: null, new_snow_in: null, temp_f: 12.2, wind_mph: 31, source_payload: null } },
  { role: "base", distance_km: 0.3, rank: 2, station: { id: "st-atwater", source: "snotel", source_id: "1308:UT:SNTL", name: "Atwater", lat: 40.59, lng: -111.64, elevation_ft: 8750, kind: "snotel" }, latest: { station_id: "st-atwater", observed_at: hoursAgo(18), snow_depth_in: 61, swe_in: 14.2, new_snow_in: 11, temp_f: 18, wind_mph: null, source_payload: null } },
];

// The fixture catalogue: one resort per situation the contract must handle.
const ALTA = resort("alta", "Alta Ski Area", { state: "UT", lat: 40.59, lng: -111.64, snotel_station_id: "766:UT:SNTL", snow_report: report({ base_depth: 60, swe_in: 14 }) });
const BRECK = resort("breckenridge", "Breckenridge"); // confirmed date passed, no operator feed
const VAIL = resort("vail", "Vail Mountain"); // confirmed date ahead
const KEYSTONE = resort("keystone", "Keystone Resort", { snow_report: report({ updated_at: hoursAgo(72) }) }); // projected date passed, stale report
const PORTILLO = resort("ski-portillo", "Ski Portillo", { state: "Chile", country: "CL", lat: -32.84, lng: -70.13, snotel_station_id: null, lifts_total: 14, runs_total: 35, snow_report: report({ source: "open_meteo", base_depth: 20, new_snow_24h: 3, swe_in: null, pct_of_normal: null, auto_cond_rating: "fair", conditions: "Standard Conditions||Quiet." }) });
const BIG_SKY = resort("big-sky", "Big Sky", { state: "MT", lat: 45.28, lng: -111.4, snow_report: null, cams: [], lifts_total: null, runs_total: null }); // nothing at all
const LOVELAND = resort("loveland", "Loveland Ski Area", { snow_report: report({ auto_cond_rating: "poor", conditions: "Icy||Firm." }) }); // open per operator, poor rating

const OPENINGS: Record<string, ResortOpening> = {
  "id-alta": opening("id-alta", { projected_open: "2026-11-20" }),
  "id-breckenridge": opening("id-breckenridge", { confirmed_open: "2026-11-07" }),
  "id-vail": opening("id-vail", { confirmed_open: "2026-12-26" }),
  "id-keystone": opening("id-keystone", { projected_open: "2026-11-15" }),
  "id-ski-portillo": opening("id-ski-portillo", { season: "2026", closing_date: "2026-10-05" }),
  "id-loveland": opening("id-loveland", { confirmed_open: "2026-10-30" }),
};

const OPERATORS: Record<string, OperatorStatusRow> = {
  "id-alta": operatorRow("id-alta"),
  "id-loveland": operatorRow("id-loveland", { source_id: "loveland", lifts_open: 4, lifts_total: 9, lifts_closed: 5, lifts_hold: 0 }),
  // Stale feed from two days ago: must not decide the status.
  "id-keystone": operatorRow("id-keystone", { source_id: "keystone", observed_at: hoursAgo(50), lifts_open: 5 }),
};

const CATALOGUE = [ALTA, BRECK, VAIL, KEYSTONE, PORTILLO, BIG_SKY, LOVELAND];

function envelopeFor(r: ResortWithData) {
  return serializeConditions(r, {
    now: NOW,
    opening: OPENINGS[r.id] ?? null,
    operator: OPERATORS[r.id] ?? null,
    observationStations: r.slug === "alta" ? STATIONS : [],
    forecast: r.slug === "alta" ? { runs: [{ id: "run-1", point: "summit", model: "gfs_seamless", issuedAt: hoursAgo(2), horizonDays: 14, daily: [{ date: "2026-12-20", snowfallCm: 4, tempMaxC: -5, tempMinC: -12, precipProb: 80, windGustKmh: 40, weatherCode: 73 }, { date: "2026-12-21", snowfallCm: 8.5, tempMaxC: -6, tempMinC: -14, precipProb: 90, windGustKmh: 50, weatherCode: 75 }] }] } : null,
  });
}

test("every fixture resort's envelope validates against ResortConditions, carries the schema URL and a tier per field", () => {
  for (const r of CATALOGUE) {
    const doc = envelopeFor(r);
    assert.doesNotThrow(() => ResortConditionsSchema.parse(doc), `${r.slug} validates`);
    assert.equal(doc.schemaVersion, "1.0.0");
    assert.equal(doc.schemaUrl, "https://www.peakcam.io/.well-known/schemas/resort-conditions-v1.json");
    assert.equal(doc.schemaUrl, schemaUrl("ResortConditions"));
    assert.equal(doc.meta.resolvedAt, NOW.toISOString());
    assert.equal(Object.keys(doc.meta.freshness).length, 18, `${r.slug} has a tier per field`);
    assert.ok(doc.sentence.length > 20, `${r.slug} has a sentence`);
    assert.equal(doc.canonicalUrl, `https://www.peakcam.io/resorts/${r.slug}`);
  }
  assert.ok("resort-conditions-v1" in buildJsonSchemas());
  const api = buildOpenApiDocument() as { paths: Record<string, unknown> };
  assert.ok("/resorts/{slug}/conditions" in api.paths);
});

test("no resort reads OPEN without an operator feed or a confirmed opening-date source, and each situation lands on its status", () => {
  const by = Object.fromEntries(CATALOGUE.map((r) => [r.slug, envelopeFor(r).data]));
  for (const [slug, data] of Object.entries(by)) {
    if (data.status.value === "OPEN") assert.equal(data.status.source, "operator", `${slug} is OPEN on ${data.status.source}`);
  }
  assert.equal(by.alta.status.value, "OPEN"); // fresh Liftie feed; the projection alone would not do it
  assert.equal(by.breckenridge.status.value, "OPEN"); // confirmed date passed
  assert.equal(by.vail.status.value, "PRE_SEASON");
  assert.equal(by.keystone.status.value, "UNKNOWN"); // projection passed, feed stale
  assert.match(by.keystone.reasons[0], /operator feed is stale/);
  assert.equal(by["ski-portillo"].status.value, "OFF_SEASON");
  assert.equal(by["big-sky"].status.value, "UNKNOWN");
  assert.equal(by.loveland.status.value, "OPEN");
  assert.equal(by.loveland.recommendableToday, false);
  assert.ok(by.loveland.reasons.includes("PeakCam conditions rating is poor"));
});

test("Alta: operator lifts, station temperature and wind, the blended 48-hour forecast and the measured base all carry their sources and tiers", () => {
  const doc = envelopeFor(ALTA);
  const d = doc.data;
  assert.equal(d.liftsOpen.value, 7);
  assert.equal(d.liftsOpen.source, "operator");
  assert.equal(d.liftsOpen.freshness.tier, "live");
  assert.equal(d.liftsOpen.observedAt, hoursAgo(1));
  assert.equal(d.liftsTotal.value, 11);
  assert.equal(d.liftsTotal.source, "operator");
  assert.equal(d.runsTotal.value, 119);
  assert.equal(d.runsTotal.source, "profile");
  assert.equal(d.baseDepthIn.value, 60);
  assert.equal(d.baseDepthIn.source, "snotel");
  assert.equal(d.baseDepthIn.freshness.tier, "recent");
  assert.equal(d.baseDepthIn.freshness.ageHours, 5);
  assert.equal(d.percentOfNormal.value, 118);
  assert.equal(d.tempF.value, 12.2);
  assert.equal(d.tempF.source, "station:nws");
  assert.equal(d.windMph.value, 31);
  assert.equal(d.forecastNext48hCm.value, 12.5);
  assert.equal(d.forecastNext48hCm.source, "model");
  assert.equal(d.forecastNext48hCm.freshness.tier, "estimated");
  assert.equal(d.snowQuality.value, "powder");
  assert.equal(d.seasonOpening.value, "2026-11-20");
  assert.equal(d.seasonOpening.source, "profile");
  assert.equal(d.recommendableToday, true);
  assert.deepEqual(doc.meta.sources, ["snotel", "station:nws", "operator", "derived", "model", "profile"]);
  assert.equal(doc.meta.freshness.liftsOpen, "live");
  assert.equal(doc.meta.freshness.runsOpen, "unknown");
  assert.equal(doc.meta.timeZone, "America/Denver");
  assert.equal(doc.meta.localDate, "2026-12-20");
  assert.equal(doc.meta.newestObservationAt, hoursAgo(1));
  assert.equal(doc.measuredNow.length, 2);
  // One sentence, two clocks: the operator feed's own age ("1 h old") and the time since PeakCam last read the station ("checked 5 h ago").
  assert.match(doc.sentence, /^As of 10:00 a\.m\. MT Dec 20, Alta Ski Area is open: 7 of 11 lifts open \(operator feed, 1 h old\); station depth 60 in\. \(SNOTEL, checked 5 h ago\), 6 in\. of new snow in 24 h \(SNOTEL\)\.$/);
  assert.ok(d.reasons.includes("base 60 in (snotel, recent, checked 5 h ago)"), d.reasons.join(" | "));
});

test("Portillo: model-estimated fields, the resort's own day in Santiago, and the off-season sentence", () => {
  const doc = envelopeFor(PORTILLO);
  assert.equal(doc.meta.timeZone, "America/Santiago");
  assert.equal(doc.data.baseDepthIn.source, "model");
  assert.equal(doc.data.baseDepthIn.freshness.tier, "estimated");
  assert.equal(doc.data.liftsTotal.source, "profile");
  assert.equal(doc.data.liftsOpen.source, "none");
  assert.equal(doc.data.percentOfNormal.source, "none");
  assert.equal(doc.data.snowQuality.source, "none");
  assert.deepEqual(doc.meta.sources, ["operator", "model", "profile"]);
  assert.match(doc.sentence, /^As of Dec 20, Ski Portillo is closed for the season: closed Oct 5; modeled depth 20 in\. \(model estimate, checked 5 h ago\), 3 in\. of new snow in 24 h \(model estimate\)\.$/);
  assert.equal(doc.meta.freshness.status, "recent");
});

// audit #4c (option A): the snow-report fields keep the sync's write time as
// their observedAt, and their tier / confidence / verdict keep measuring
// "time since last checked". meta.snowReport says which reading they rest on.
test("meta.snowReport names the reading the snow fields rest on; tiers, confidence and the verdict are unchanged", () => {
  const altaWithDay = { ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, observed_date: "2026-12-19" }) };
  const doc = envelopeFor(altaWithDay);
  assert.deepEqual(doc.meta.snowReport, { source: "snotel", sourceKind: "station", fetchedAt: hoursAgo(5), observedAt: "2026-12-19T23:59:59.000Z", officialDepth: null });
  // The field itself is untouched: observedAt is still PeakCam's last read, the tier still its age.
  assert.equal(doc.data.baseDepthIn.observedAt, hoursAgo(5));
  assert.equal(doc.data.baseDepthIn.observedAt, doc.meta.snowReport!.fetchedAt);
  assert.deepEqual(doc.data.baseDepthIn.freshness, { tier: "recent", ageHours: 5 });
  assert.equal(doc.data.baseDepthIn.confidence, 0.9);
  assert.deepEqual(doc.data, envelopeFor(ALTA).data, "knowing the reading day changes no field, tier, confidence, reason or verdict");

  // A reading four days old that the sync re-read five hours ago still reads `recent` (today's behaviour, kept on purpose).
  const quiet = envelopeFor({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, observed_date: "2026-12-16" }) });
  assert.equal(quiet.meta.snowReport!.observedAt, "2026-12-16T23:59:59.000Z");
  assert.equal(quiet.data.baseDepthIn.freshness.tier, "recent");
  assert.equal(quiet.data.recommendableToday, true);
  assert.doesNotMatch(quiet.sentence, /station depth 60|of new snow in 24 h|60 in\./i);

  // Day not known: the block is there, the day is null. Model estimate: null by definition. No report: no block.
  assert.deepEqual(envelopeFor(ALTA).meta.snowReport, { source: "snotel", sourceKind: "station", fetchedAt: hoursAgo(5), observedAt: null, officialDepth: null });
  // The feed word and the contract word differ (open_meteo vs model); sourceKind joins them.
  assert.deepEqual(envelopeFor(PORTILLO).meta.snowReport, { source: "open_meteo", sourceKind: "model", fetchedAt: hoursAgo(5), observedAt: null, officialDepth: null });
  assert.equal(envelopeFor(PORTILLO).data.baseDepthIn.source, "model");
  assert.equal(envelopeFor(BIG_SKY).meta.snowReport, null);

  for (const d of [doc, quiet, envelopeFor(PORTILLO), envelopeFor(BIG_SKY)]) assert.doesNotThrow(() => ResortConditionsSchema.parse(d));
  // A body cached at the edge before this field existed still validates: the block is optional.
  const { snowReport: _dropped, ...oldMeta } = doc.meta;
  void _dropped;
  assert.doesNotThrow(() => ResortConditionsSchema.parse({ ...doc, meta: oldMeta }));
});

test("the published conditions schema documents the block, keeps it out of `required` and keeps its version const", () => {
  const schema = buildJsonSchemas()["resort-conditions-v1"] as { properties: { schemaVersion: { const?: string }; meta: { required?: string[]; properties: Record<string, unknown> } } };
  assert.equal(schema.properties.schemaVersion.const, "1.0.0");
  assert.ok("snowReport" in schema.properties.meta.properties);
  assert.ok(!schema.properties.meta.required?.includes("snowReport"));
  const field = buildJsonSchemas()["condition-number-field"] as { properties: { observedAt: { description?: string } } };
  assert.match(field.properties.observedAt.description ?? "", /when PeakCam last read the source \(`meta\.snowReport\.fetchedAt`\), not the sensor's reading time/);
  const freshness = buildJsonSchemas()["condition-freshness"] as { properties: { ageHours: { description?: string } } };
  assert.match(freshness.properties.ageHours.description ?? "", /time since PeakCam last read the source/);
});

test("Big Sky with nothing on file is UNKNOWN everywhere and still validates", () => {
  const doc = envelopeFor(BIG_SKY);
  assert.equal(doc.data.status.value, "UNKNOWN");
  assert.equal(doc.meta.newestObservationAt, null);
  assert.deepEqual(doc.meta.sources, []);
  assert.equal(doc.sentence, "As of Dec 20, Big Sky has no confirmed operating status.");
  assert.doesNotThrow(() => ResortConditionsSchema.parse(doc));
});

test("operatorReportFromRow normalises numeric strings and nulls; buildResortConditions exposes a depth disagreement when the operator's base is far off", () => {
  const row = operatorRow("id-alta", { lifts_open: "6" as unknown as number, base_depth_in: "95.0" as unknown as number });
  const rep = operatorReportFromRow(row)!;
  assert.equal(rep.liftsOpen, 6);
  assert.equal(rep.baseDepthIn, 95);
  assert.equal(operatorReportFromRow(null), null);
  const { contract } = buildResortConditions(ALTA, { now: NOW, opening: OPENINGS["id-alta"], operator: row, observationStations: [] });
  assert.equal(contract.baseDepthIn.value, 60);
  assert.equal(contract.operatorBaseDepthIn.value, 95);
  assert.ok(contract.depthDisagreement);
  assert.equal(contract.depthDisagreement!.differencePct, 37);
  const s = conditionsStatusSentence(ALTA.name, contract, "2026-12-20");
  assert.match(s.text, /station depth 60 in\. \(SNOTEL, checked 5 h ago\), the operator reports 95 in\./);
});

// audit #10: a projection that has passed never opens a resort, and the status stays UNKNOWN; the sentence and the
// chip now say what is on file instead of a bare "no confirmed operating status" / "Status unknown".
test("a passed projection keeps status UNKNOWN and is named in the sentence, the chip label and the note beside it", () => {
  const keystone = envelopeFor(KEYSTONE); // projected 2026-11-15, nothing confirmed, feed stale
  assert.equal(keystone.data.status.value, "UNKNOWN");
  assert.equal(keystone.data.status.source, "none");
  assert.equal(
    keystone.sentence,
    "As of Dec 20, Keystone Resort has no confirmed operating status: it was projected to open Nov 15 and that has not been confirmed; station depth 42 in. (SNOTEL, checked 72 h ago), 6 in. of new snow in 24 h (SNOTEL).",
  );
  assert.equal(projectionPassed(keystone.data, keystone.meta.localDate), true);
  assert.equal(projectionPassedNote(keystone.data, keystone.meta.localDate), "Projected Nov 15 · not confirmed");
  assert.deepEqual(statusChipDisplay("UNKNOWN", null, projectionPassed(keystone.data, keystone.meta.localDate)), { label: "Opening unconfirmed", variant: "status" });

  // Every other situation keeps its wording: nothing on file, a confirmed date ahead, a feed that opened a passed projection.
  for (const r of [BIG_SKY, VAIL, ALTA, BRECK, PORTILLO]) {
    const doc = envelopeFor(r);
    assert.equal(projectionPassed(doc.data, doc.meta.localDate), false, r.slug);
    assert.equal(projectionPassedNote(doc.data, doc.meta.localDate), null, r.slug);
    assert.doesNotMatch(doc.sentence, /has not been confirmed/, r.slug);
  }
  // A projection still ahead is pre-season, not unconfirmed; one dated today has not passed.
  const ahead = serializeConditions(KEYSTONE, { now: NOW, opening: opening("id-keystone", { projected_open: "2026-12-28" }), observationStations: [] });
  assert.equal(ahead.data.status.value, "PRE_SEASON");
  assert.equal(projectionPassed(ahead.data, ahead.meta.localDate), false);
  const today = serializeConditions(KEYSTONE, { now: NOW, opening: opening("id-keystone", { projected_open: "2026-12-20" }), observationStations: [] });
  assert.equal(projectionPassed(today.data, today.meta.localDate), false);
});

test("pre-season and closed-today sentences name the date or the lift count", () => {
  const vail = envelopeFor(VAIL);
  // Dated by the resort's own day, not by the opening row's update time.
  assert.equal(vail.sentence, "As of Dec 20, Vail Mountain has not opened for the season: confirmed opening Dec 26; station depth 42 in. (SNOTEL, checked 5 h ago), 6 in. of new snow in 24 h (SNOTEL).");
  assert.equal(vail.data.status.observedAt, null);
  assert.equal(vail.data.status.freshness.tier, "recent");
  const closed = serializeConditions(LOVELAND, { now: NOW, opening: OPENINGS["id-loveland"], operator: operatorRow("id-loveland", { lifts_open: 0, lifts_scheduled: 0, lifts_hold: 0, lifts_closed: 9, lifts_total: 9 }), observationStations: [] });
  assert.equal(closed.data.status.value, "CLOSED_TODAY");
  assert.match(closed.sentence, /Loveland Ski Area is closed today: 0 of 9 lifts open \(operator feed, 1 h old\)/);
});

// ── The feed over the resort's local day (lib/operator-day.ts) ──

test("sentences over the lift day: scheduled, after the last chair, and the carried count before the first reading", () => {
  // NOW is 11:00 Mountain on Dec 20. Loveland's opening row is confirmed and passed.
  const recent = (rows: [string, number, number][]) => rows.map(([observed_at, lifts_open, lifts_scheduled]) => ({ observed_at, lifts_open, lifts_scheduled, lifts_total: 9 }));

  // 07:30 Mountain, newest reading lists 3 scheduled and none open.
  const morning = new Date("2026-12-20T14:30:00Z");
  const scheduled = serializeConditions(LOVELAND, { now: morning, opening: OPENINGS["id-loveland"], observationStations: [], operator: operatorRow("id-loveland", { observed_at: "2026-12-20T14:05:00Z", lifts_open: 0, lifts_scheduled: 3, lifts_closed: 6, lifts_total: 9 }) });
  assert.equal(scheduled.data.status.value, "OPEN");
  assert.equal(scheduled.data.liftDay?.state, "scheduled");
  assert.match(scheduled.sentence, /Loveland Ski Area is open: 3 lifts set to run today per the operator's feed, none confirmed turning yet \(feed/);
  assert.doesNotMatch(scheduled.sentence, /0 of 9 lifts open/);

  // Same hour, a feed that flags its plan as open (2 of 9 "open" at 07:05): the plan, never "2 of 9 lifts open".
  const flagged = serializeConditions(LOVELAND, { now: morning, opening: OPENINGS["id-loveland"], observationStations: [], operator: operatorRow("id-loveland", { observed_at: "2026-12-20T14:05:00Z", lifts_open: 2, lifts_scheduled: 0, lifts_closed: 7, lifts_total: 9, recent: recent([["2026-12-20T14:05:00Z", 2, 0], ["2026-12-20T13:35:00Z", 2, 0]]) }) });
  assert.equal(flagged.data.status.value, "OPEN");
  assert.deepEqual([flagged.data.liftDay?.state, flagged.data.liftDay?.liftsScheduled, flagged.data.liftDay?.liftsOpen], ["scheduled", 2, 0]);
  assert.equal(flagged.data.liftsOpen.value, 2); // the field stays what the feed's newest reading says
  assert.match(flagged.sentence, /Loveland Ski Area is open: 2 lifts set to run today per the operator's feed, none confirmed turning yet/);
  assert.doesNotMatch(flagged.sentence, /lifts open/);
  assert.doesNotMatch(flagged.data.reasons.join(" "), /lifts open/);

  // 17:00 Mountain: lifts ran until 15:35, the newest reading shows none.
  const evening = new Date("2026-12-21T00:00:00Z");
  const ranRows = recent([["2026-12-20T23:05:00Z", 0, 0], ["2026-12-20T22:35:00Z", 4, 0], ["2026-12-20T17:05:00Z", 3, 0]]);
  const ran = serializeConditions(LOVELAND, { now: evening, opening: OPENINGS["id-loveland"], observationStations: [], operator: operatorRow("id-loveland", { observed_at: "2026-12-20T23:05:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_closed: 9, lifts_total: 9, recent: ranRows }) });
  assert.equal(ran.data.status.value, "OPEN");
  assert.equal(ran.data.liftsOpen.value, 0); // the field stays the newest reading
  assert.deepEqual([ran.data.liftDay?.state, ran.data.liftDay?.liftsOpen, ran.data.liftDay?.current], ["operated", 4, false]);
  assert.match(ran.sentence, /Loveland Ski Area is open: lifts ran today, 4 of 9 open at 3:35 p\.m\. MT Dec 20 \(operator feed\)/);
  assert.doesNotMatch(ran.sentence, /scheduled to open today|0 of 9/);

  // 05:30 Mountain next morning, before the day's first reading: carried, dated yesterday, never "today".
  const night = new Date("2026-12-21T12:30:00Z");
  const carried = serializeConditions(LOVELAND, { now: night, opening: OPENINGS["id-loveland"], observationStations: [], operator: operatorRow("id-loveland", { observed_at: "2026-12-20T23:05:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_closed: 9, lifts_total: 9, recent: ranRows }) });
  assert.equal(carried.data.status.value, "OPEN");
  assert.equal(carried.data.liftDay?.carried, true);
  assert.match(carried.sentence, /4 of 9 lifts were open at 3:35 p\.m\. MT Dec 20, the operator feed's last open reading; no reading yet this morning/);
  assert.doesNotMatch(carried.sentence, /today/);

  // 06:40 Mountain on a feed with no scheduled state: not "closed today"; the confirmed date speaks.
  const early = serializeConditions(LOVELAND, { now: new Date("2026-12-20T13:40:00Z"), opening: OPENINGS["id-loveland"], observationStations: [], operator: operatorRow("id-loveland", { observed_at: "2026-12-20T13:35:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_closed: 9, lifts_total: 9 }) });
  assert.equal(early.data.status.value, "OPEN");
  assert.equal(early.data.liftDay, null);
  assert.match(early.sentence, /is open: confirmed opening/);
});

// ── audit #10: the resort document's season and the contract's status are one derivation ──

test("season.operatingStatus on the resort document is data.status.value on the conditions document, and season.status is open exactly when that is OPEN or CLOSED_TODAY", () => {
  // The same fixture catalogue plus the two shapes it lacks: an open season closed for the day, and a feed with no date on file.
  const closedToday = resort("china-peak", "China Peak", { state: "CA", lng: -119.2 });
  const feedOnly = resort("sunday-river", "Sunday River", { state: "ME", lng: -70.9 });
  const openings: Record<string, ResortOpening> = { ...OPENINGS, "id-china-peak": opening("id-china-peak", { confirmed_open: "2026-11-21" }) };
  const operators: Record<string, OperatorStatusRow> = {
    ...OPERATORS,
    "id-china-peak": operatorRow("id-china-peak", { source_id: "china-peak", lifts_open: 0, lifts_hold: 0, lifts_scheduled: 0, lifts_closed: 7, lifts_total: 7 }),
    "id-sunday-river": operatorRow("id-sunday-river", { source_id: "sunday-river", lifts_open: 9, lifts_total: 15, lifts_closed: 6, lifts_hold: 0 }),
  };
  const seen: Record<string, string[]> = {};
  for (const r of [...CATALOGUE, closedToday, feedOnly]) {
    // 20:00 UTC is 12:00 Pacific, inside every resort's core hours, so China Peak's 0-of-7 reading counts as closed.
    const options = { now: new Date("2026-12-20T20:00:00Z"), opening: openings[r.id] ?? null, operator: operators[r.id] ? { ...operators[r.id], observed_at: "2026-12-20T19:30:00Z" } : null };
    const season = serializeResort(r, options).season;
    const status = serializeConditions(r, options).data.status.value;
    assert.equal(season.operatingStatus, status, `${r.slug}: one status on both documents`);
    assert.equal(season.status === "open", status === "OPEN" || status === "CLOSED_TODAY", `${r.slug}: season ${season.status} vs ${status}`);
    seen[r.slug] = [season.status, String(status), String(season.statusBasis)];
  }
  assert.deepEqual(seen, {
    alta: ["open", "OPEN", "operator_feed"], // the 24-resort mismatch of the audit: a feed, lifts open, only a passed projection on file
    breckenridge: ["open", "OPEN", "confirmed_date"],
    vail: ["closed", "PRE_SEASON", "confirmed_date"],
    keystone: ["open", "OPEN", "operator_feed"], // its feed is fresh in this test (it is stale in the fixture catalogue)
    "ski-portillo": ["closed", "OFF_SEASON", "closing_date"],
    "big-sky": ["unknown", "UNKNOWN", "none"],
    loveland: ["open", "OPEN", "confirmed_date"],
    "china-peak": ["open", "CLOSED_TODAY", "confirmed_date"],
    "sunday-river": ["open", "OPEN", "operator_feed"],
  });
});

test("serializeConditions suppresses modeled zero across closed/off-season/unknown and preserves station zero", () => {
  const closedModel = serializeConditions(
    resort("model-closed", "Model Closed", {
      snotel_station_id: null,
      snow_report: report({ source: "open_meteo", base_depth: 0, swe_in: null, pct_of_normal: null }),
    }),
    { now: NOW, opening: opening("id-model-closed", { season: "2026", closing_date: "2026-10-05" }), observationStations: [] },
  );
  ResortConditionsSchema.parse(closedModel);
  assert.equal(closedModel.data.status.value, "OFF_SEASON");
  assert.equal(closedModel.data.baseDepthIn.value, null);
  assert.equal(closedModel.data.baseDepthIn.source, "none");
  assert.equal(Object.keys(closedModel.meta.freshness).length, 18);
  assert.equal(closedModel.schemaVersion, "1.0.0");

  const unknownModel = serializeConditions(
    resort("model-unknown", "Model Unknown", {
      snotel_station_id: null,
      snow_report: report({ source: "open_meteo", base_depth: 0, swe_in: null, pct_of_normal: null }),
    }),
    { now: NOW, opening: null, operator: null, observationStations: [] },
  );
  assert.equal(unknownModel.data.status.value, "UNKNOWN");
  assert.equal(unknownModel.data.baseDepthIn.value, null);
  assert.equal(unknownModel.data.baseDepthIn.source, "none");

  const stationZero = serializeConditions(
    resort("station-zero", "Station Zero", {
      snow_report: report({ source: "snotel", base_depth: 0, swe_in: 0, pct_of_normal: null }),
    }),
    { now: NOW, opening: null, operator: null, observationStations: [] },
  );
  ResortConditionsSchema.parse(stationZero);
  assert.equal(stationZero.data.baseDepthIn.value, 0);
  assert.equal(stationZero.data.baseDepthIn.source, "snotel");
});

test("serializeConditions exposes snow.officialDepth in meta.snowReport and uses exact point only for operatorBaseDepthIn", () => {
  const officialAt = hoursAgo(4);
  const range = { minIn: 30, maxIn: 52, observedAt: officialAt, label: "Mid-mountain base", url: "https://www.alta.com/snow-report" };
  const exact = { minIn: 95, maxIn: 95, observedAt: officialAt, label: "Base stake", url: "https://www.alta.com/snow-report" };
  const stale = { ...exact, observedAt: hoursAgo(40) };

  const withRange = serializeConditions({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, official_depth: range }) }, { now: NOW, opening: OPENINGS["id-alta"], operator: OPERATORS["id-alta"], observationStations: STATIONS });
  ResortConditionsSchema.parse(withRange);
  assert.deepEqual(withRange.meta.snowReport?.officialDepth, range);
  assert.equal(withRange.meta.snowReport?.observedAt, null);
  assert.equal(withRange.data.operatorBaseDepthIn.value, null);
  assert.equal(withRange.data.operatorBaseDepthIn.source, "none");
  assert.equal(withRange.data.depthDisagreement, null);
  assert.equal(withRange.data.status.observedAt, hoursAgo(1));
  assert.equal(withRange.data.liftsOpen.observedAt, hoursAgo(1));

  const withExact = serializeConditions({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, official_depth: exact }) }, { now: NOW, opening: OPENINGS["id-alta"], operator: OPERATORS["id-alta"], observationStations: STATIONS });
  ResortConditionsSchema.parse(withExact);
  assert.deepEqual(withExact.meta.snowReport?.officialDepth, exact);
  assert.equal(withExact.data.operatorBaseDepthIn.value, 95);
  assert.equal(withExact.data.operatorBaseDepthIn.source, "operator");
  assert.equal(withExact.data.operatorBaseDepthIn.observedAt, officialAt);
  assert.equal(withExact.data.operatorBaseDepthIn.freshness.tier, "recent");
  assert.equal(withExact.data.liftsOpen.observedAt, hoursAgo(1));
  assert.equal(withExact.data.status.observedAt, hoursAgo(1));
  assert.equal(withExact.data.status.value, "OPEN");
  assert.equal(withExact.data.depthDisagreement?.differencePct, 37);
  assert.match(withExact.data.depthDisagreement!.note, /different locations/i);
  assert.doesNotMatch(withExact.data.depthDisagreement!.note, /measured value leads|deepest stake/i);
  assert.doesNotMatch(withExact.data.reasons.join(" "), /measured value leads/i);
  assert.equal(Object.keys(withExact.meta.freshness).length, 18);

  const feedWins = serializeConditions({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, official_depth: exact }) }, { now: NOW, opening: OPENINGS["id-alta"], operator: operatorRow("id-alta", { base_depth_in: 62 }), observationStations: [] });
  assert.equal(feedWins.data.operatorBaseDepthIn.value, 62);
  assert.equal(feedWins.data.operatorBaseDepthIn.observedAt, hoursAgo(1));
  assert.deepEqual(feedWins.meta.snowReport?.officialDepth, exact);
  assert.equal(feedWins.data.depthDisagreement, null);

  const noOp = serializeConditions({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, official_depth: exact }) }, { now: NOW, opening: OPENINGS["id-alta"], operator: null, observationStations: [] });
  assert.equal(noOp.data.status.value, "UNKNOWN");
  assert.equal(noOp.data.liftsOpen.value, null);
  assert.equal(noOp.data.operatorBaseDepthIn.value, 95);
  assert.equal(noOp.data.operatorBaseDepthIn.observedAt, officialAt);
  assert.equal(noOp.data.depthDisagreement?.differencePct, 37);

  const withStale = serializeConditions({ ...ALTA, snow_report: report({ base_depth: 60, swe_in: 14, official_depth: stale }) }, { now: NOW, opening: OPENINGS["id-alta"], operator: OPERATORS["id-alta"], observationStations: [] });
  assert.equal(withStale.meta.snowReport?.officialDepth, null);
  assert.equal(withStale.data.operatorBaseDepthIn.value, null);
  assert.equal(withStale.data.depthDisagreement, null);
  assert.equal(envelopeFor(BIG_SKY).meta.snowReport, null);

  const modelZero = serializeConditions(resort("mz", "Model Zero", { snotel_station_id: null, snow_report: report({ source: "open_meteo", base_depth: 0, swe_in: null, pct_of_normal: null, official_depth: exact }) }), { now: NOW, opening: null, operator: null, observationStations: [] });
  assert.equal(modelZero.data.baseDepthIn.value, null);
  assert.equal(modelZero.data.operatorBaseDepthIn.value, 95);
  assert.equal(modelZero.data.depthDisagreement, null);
  assert.deepEqual(modelZero.meta.snowReport?.officialDepth, exact);
  assert.doesNotMatch(modelZero.data.reasons.join(" "), /valley-level/i);

  const { officialDepth: _drop, ...preSnowReport } = withExact.meta.snowReport!;
  void _drop;
  assert.doesNotThrow(() => ResortConditionsSchema.parse({ ...withExact, meta: { ...withExact.meta, snowReport: preSnowReport } }));
  const schema = buildJsonSchemas()["resort-conditions-v1"] as { properties: { schemaVersion: { const?: string }; meta: { properties: { snowReport: { anyOf?: Array<{ required?: string[]; properties?: Record<string, unknown> }> } } } } };
  assert.equal(schema.properties.schemaVersion.const, "1.0.0");
  const srObj = schema.properties.meta.properties.snowReport.anyOf?.find((b) => b.properties && "officialDepth" in b.properties);
  assert.ok(srObj, "meta.snowReport.officialDepth is documented");
  assert.ok(!srObj!.required?.includes("officialDepth"), "meta.snowReport.officialDepth stays optional");
});

test("meta.snowReport.modelValidAt is emitted only for open_meteo with a valid timezone timestamp and docs hedge location disagreement", () => {
  const validLocal = "2026-12-20T05:00:00-07:00";
  const validUtc = "2026-12-20T12:00:00.000Z";
  const modelDoc = envelopeFor({
    ...PORTILLO,
    snow_report: report({ source: "open_meteo", swe_in: null, pct_of_normal: null, model_valid_at: validLocal }),
  });
  ResortConditionsSchema.parse(modelDoc);
  assert.equal(modelDoc.meta.snowReport?.modelValidAt, validUtc);
  assert.equal(modelDoc.meta.snowReport?.observedAt, null);
  assert.equal(modelDoc.meta.snowReport?.fetchedAt, hoursAgo(5));
  assert.equal(modelDoc.data.baseDepthIn.observedAt, hoursAgo(5));

  const badDoc = envelopeFor({
    ...PORTILLO,
    snow_report: report({ source: "open_meteo", swe_in: null, pct_of_normal: null, model_valid_at: "not-a-date" }),
  });
  const stationDoc = envelopeFor({
    ...ALTA,
    snow_report: report({ observed_date: "2026-12-19", model_valid_at: validLocal }),
  });
  assert.equal("modelValidAt" in badDoc.meta.snowReport!, false);
  assert.equal("modelValidAt" in stationDoc.meta.snowReport!, false);
  assert.equal(stationDoc.meta.snowReport?.observedAt, "2026-12-19T23:59:59.000Z");

  const schema = buildJsonSchemas()["resort-conditions-v1"] as { properties: { meta: { properties: { snowReport: { anyOf?: Array<{ required?: string[]; properties?: Record<string, { description?: string }> }> } } } } };
  const srObj = schema.properties.meta.properties.snowReport.anyOf?.find((b) => b.properties && "modelValidAt" in b.properties);
  assert.ok(srObj, "meta.snowReport.modelValidAt is documented");
  assert.ok(!srObj!.required?.includes("modelValidAt"), "meta.snowReport.modelValidAt stays optional");

  const openapi = buildOpenApiDocument() as {
    paths: Record<string, { get: { description: string } }>;
    components: { schemas: { DepthDisagreement: { description?: string }; ConditionsContract: { properties: { baseDepthIn: { description?: string } } } } };
  };
  assert.match(openapi.components.schemas.DepthDisagreement.description ?? "", /may reflect different locations/i);
  assert.match(openapi.components.schemas.ConditionsContract.properties.baseDepthIn.description ?? "", /may reflect different locations/i);
  assert.match(openapi.paths["/resorts/{slug}/conditions"].get.description, /may reflect different locations/i);
  assert.match(openapi.paths["/resorts/{slug}/conditions"].get.description, /meta\.snowReport\.modelValidAt/);
});

test("meta.snowReport.modelValidAt rejects impossible ISO timestamps", () => {
  for (const invalid of ["2026-02-30T12:00:00Z", "2026-02-29T12:00:00Z", "2026-04-31T12:00:00Z", "2026-12-20T12:00:00+25:00", "2026-12-20 12:00:00Z", "2026-12-20T12:00:00z"]) {
    const doc = envelopeFor({ ...PORTILLO, snow_report: report({ source: "open_meteo", swe_in: null, pct_of_normal: null, model_valid_at: invalid }) });
    assert.equal("modelValidAt" in doc.meta.snowReport!, false, invalid);
  }
});
