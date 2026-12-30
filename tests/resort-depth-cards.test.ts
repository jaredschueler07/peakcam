import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FeaturedRow } from "../components/browse/BrowsePage";
import { SnowCamCard, SnowCams } from "../components/home/SnowCams";
import { STATION_DEPTH_TITLE, resortDepthDisplay } from "../lib/depth-display";
import { compareNullsLast } from "../lib/resort-copy";
import { MODEL_ESTIMATE_TITLE } from "../lib/snow-source";
import type { OfficialDepth } from "../lib/depth/public";
import type { Cam, ResortWithData, SnowReport } from "../lib/types";

const NOW_ISO = "2026-12-29T21:00:00.000Z";
const NOW = new Date(NOW_ISO);
const FRESH_OBSERVED_AT = "2026-12-29T18:00:00.000Z"; // 3h old
const STALE_OBSERVED_AT = "2026-12-28T08:59:59.000Z"; // 36h + 1s old
const FUTURE_OBSERVED_AT = "2026-12-29T21:16:00.000Z"; // 16m ahead

function officialDepth(over: Partial<OfficialDepth> = {}): OfficialDepth {
  return {
    minIn: 12,
    maxIn: 12,
    observedAt: FRESH_OBSERVED_AT,
    label: "Base depth",
    url: "https://example.com/snow-report",
    ...over,
  };
}

function makeCam(id: string, resortId: string): Cam {
  return {
    id,
    resort_id: resortId,
    name: `Cam ${id}`,
    elevation: null,
    embed_type: "image",
    embed_url: "https://example.com/cam.jpg",
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: FRESH_OBSERVED_AT,
    created_at: FRESH_OBSERVED_AT,
    kind: "summit",
  };
}

function makeReport(resortId: string, over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: `sr-${resortId}`,
    resort_id: resortId,
    base_depth: null,
    new_snow_24h: 0,
    new_snow_48h: 0,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "open_meteo",
    updated_at: FRESH_OBSERVED_AT,
    swe_in: null,
    pct_of_normal: null,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: "good",
    snowing_now: true,
    official_depth: null,
    ...over,
  };
}

function makeResort(
  slug: string,
  name: string,
  state: string,
  reportOver: Partial<SnowReport> = {},
  resortOver: Partial<ResortWithData> = {},
): ResortWithData {
  const id = `id-${slug}`;
  return {
    id,
    name,
    slug,
    state,
    country: "US",
    region: "Test Region",
    lat: 40.5,
    lng: -111.5,
    website_url: "https://example.com",
    cam_page_url: null,
    cond_rating: "good",
    snotel_station_id: null,
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: FRESH_OBSERVED_AT,
    cams: [makeCam(`${slug}-1`, id), makeCam(`${slug}-2`, id)],
    snow_report: makeReport(id, reportOver),
    ...resortOver,
  };
}

function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

test("resortDepthDisplay surfaces fresh single and range official depths with Resort label and original title", () => {
  const bear = resortDepthDisplay(
    {
      base_depth: null,
      source: "open_meteo",
      official_depth: officialDepth({ minIn: 12, maxIn: 12, label: "Lower mountain base" }),
    },
    NOW,
  );
  assert.deepEqual(bear, {
    value: 12,
    formatted: "12″",
    label: "Resort",
    title: "Resort-reported base depth (Lower mountain base)",
    srNote: " (resort-reported base depth, Lower mountain base)",
    isEstimated: false,
    isStation: false,
  });

  const camelback = resortDepthDisplay(
    {
      base_depth: 6,
      source: "open_meteo",
      official_depth: officialDepth({ minIn: 12, maxIn: 24, label: "Base–summit" }),
    },
    NOW,
  );
  assert.equal(camelback.value, 12);
  assert.equal(camelback.formatted, "12–24″");
  assert.equal(camelback.label, "Resort");
  assert.equal(camelback.title, "Resort-reported base depth (Base–summit)");
  assert.equal(camelback.isEstimated, false);
  assert.equal(camelback.isStation, false);

  const sugar = resortDepthDisplay(
    {
      base_depth: 0,
      source: "open_meteo",
      official_depth: officialDepth({ minIn: 33, maxIn: 63, label: "Trail report depth" }),
    },
    NOW,
  );
  assert.equal(sugar.value, 33);
  assert.equal(sugar.formatted, "33–63″");
  assert.equal(sugar.label, "Resort");
  assert.equal(sugar.title, "Resort-reported base depth (Trail report depth)");

  const officialZero = resortDepthDisplay(
    {
      base_depth: null,
      source: "open_meteo",
      official_depth: officialDepth({ minIn: 0, maxIn: 0, label: "Reported zero" }),
    },
    NOW,
  );
  assert.equal(officialZero.value, 0);
  assert.equal(officialZero.formatted, "0″");
  assert.equal(officialZero.label, "Resort");
});

test("a fresh resort reading keeps the station reference, including measured zero", () => {
  for (const measured of [20, 0]) {
    const station = resortDepthDisplay({ base_depth: measured, source: "snotel" }, NOW);
    assert.equal(station.value, measured);
    assert.equal(station.label, "Station");
    assert.equal(station.title, STATION_DEPTH_TITLE);
    const both = resortDepthDisplay({ base_depth: measured, source: "snotel", official_depth: officialDepth() }, NOW);
    assert.equal(both.label, "Resort");
    assert.equal(both.formatted, "12″");
    assert.ok(both.title?.includes(`Station ${measured}″`));
    assert.equal(both.isStation, false);
  }

  const stationMissing = resortDepthDisplay(
    {
      base_depth: null,
      source: "snotel",
      official_depth: officialDepth({ minIn: 12, maxIn: 12, label: "Ski patrol" }),
    },
    NOW,
  );
  assert.equal(stationMissing.value, 12);
  assert.equal(stationMissing.formatted, "12″");
  assert.equal(stationMissing.label, "Resort");

  const manualZero = resortDepthDisplay({ base_depth: 0, source: "manual", official_depth: null }, NOW);
  assert.equal(manualZero.value, 0);
  assert.equal(manualZero.formatted, "0″");
  assert.equal(manualZero.label, "Base");
});

test("resortDepthDisplay enforces freshOfficialDepth strictness and suppresses stale/invalid fallback", () => {
  const staleSuppressed = resortDepthDisplay(
    {
      base_depth: 0,
      source: "open_meteo",
      official_depth: officialDepth({ observedAt: STALE_OBSERVED_AT }),
    },
    NOW,
  );
  assert.equal(staleSuppressed.value, null);
  assert.equal(staleSuppressed.formatted, "—");
  assert.equal(staleSuppressed.label, "Base");
  assert.match(staleSuppressed.title ?? "", /No current base depth/);
  assert.equal(staleSuppressed.srNote, " (depth unavailable)");
  assert.equal(resortDepthDisplay({ source: "snotel", base_depth: 0 }, NOW).title, STATION_DEPTH_TITLE);

  const staleEstimate = resortDepthDisplay(
    {
      base_depth: 18,
      source: "open_meteo",
      official_depth: officialDepth({ observedAt: STALE_OBSERVED_AT }),
    },
    NOW,
  );
  assert.equal(staleEstimate.value, 18);
  assert.equal(staleEstimate.formatted, "18″");
  assert.equal(staleEstimate.label, "Est.");
  assert.equal(staleEstimate.title, MODEL_ESTIMATE_TITLE);
  assert.equal(staleEstimate.isEstimated, true);

  const future = resortDepthDisplay(
    {
      base_depth: null,
      source: "open_meteo",
      official_depth: officialDepth({ observedAt: FUTURE_OBSERVED_AT }),
    },
    NOW,
  );
  assert.equal(future.value, null);
  assert.equal(future.formatted, "—");

  const unsafeUrl = resortDepthDisplay(
    {
      base_depth: null,
      source: "open_meteo",
      official_depth: officialDepth({ url: "http://example.com/snow" }),
    },
    NOW,
  );
  assert.equal(unsafeUrl.value, null);

  const invalidNow = resortDepthDisplay(
    {
      base_depth: null,
      source: "open_meteo",
      official_depth: officialDepth({ minIn: 12, maxIn: 12 }),
    },
    new Date(NaN),
  );
  assert.equal(invalidNow.value, null);
  assert.equal(invalidNow.formatted, "—");
});

test("range minimum acts as sort key with measured zero above nulls in both directions", () => {
  const rows = [
    { name: "Camelback", value: resortDepthDisplay({ base_depth: null, source: "open_meteo", official_depth: officialDepth({ minIn: 12, maxIn: 24 }) }, NOW).value },
    { name: "Suppressed", value: resortDepthDisplay({ base_depth: 0, source: "open_meteo", official_depth: officialDepth({ observedAt: STALE_OBSERVED_AT }) }, NOW).value },
    { name: "Station20", value: resortDepthDisplay({ base_depth: 20, source: "snotel" }, NOW).value },
    { name: "Sugar", value: resortDepthDisplay({ base_depth: null, source: "open_meteo", official_depth: officialDepth({ minIn: 33, maxIn: 63 }) }, NOW).value },
    { name: "StationZero", value: resortDepthDisplay({ base_depth: 0, source: "snotel" }, NOW).value },
  ];

  const desc = [...rows].sort((a, b) => compareNullsLast(a.value, b.value, "desc")).map((r) => r.name);
  assert.deepEqual(desc, ["Sugar", "Station20", "Camelback", "StationZero", "Suppressed"]);

  const asc = [...rows].sort((a, b) => compareNullsLast(a.value, b.value, "asc")).map((r) => r.name);
  assert.deepEqual(asc, ["StationZero", "Camelback", "Station20", "Sugar", "Suppressed"]);
});

test("FeaturedRow renders fresh resort depths, ranges, original label titles, and station zeros with fixed nowIso", () => {
  const resorts = [
    makeResort("bear-mountain", "Bear Mountain", "CA", {
      base_depth: null,
      official_depth: officialDepth({ minIn: 12, maxIn: 12, label: "Bear base" }),
    }),
    makeResort("camelback", "Camelback", "PA", {
      base_depth: 6,
      official_depth: officialDepth({ minIn: 12, maxIn: 24, label: "Camelback range" }),
    }),
    makeResort("sugar-mountain", "Sugar Mountain", "NC", {
      base_depth: null,
      official_depth: officialDepth({ minIn: 33, maxIn: 63, label: "Sugar summit–base" }),
    }),
    makeResort("zero-station", "Zero Station", "CO", {
      base_depth: 0,
      source: "snotel",
      official_depth: null,
    }),
  ];

  const html = renderToStaticMarkup(createElement(FeaturedRow, { resorts, nowIso: NOW_ISO }));
  assert.match(html, /12″/);
  assert.match(html, /12–24″/);
  assert.match(html, /33–63″/);
  assert.match(html, /0″/);
  assert.match(html, /title="Resort-reported base depth \(Bear base\)"/);
  assert.match(html, /title="Resort-reported base depth \(Camelback range\)"/);
  assert.match(html, /title="Resort-reported base depth \(Sugar summit–base\)"/);
  assert.match(html, /title="SNOTEL station snow depth \(single-point sensor reading\)"/);
  assert.match(visibleText(html), /Resort/);
  assert.match(visibleText(html), /Station/);
});

test("SnowCamCard renders resort origin without spurious ModelBadge and SnowCams stays empty during SSR", () => {
  const bear = makeResort("bear-mountain", "Bear Mountain", "CA", {
    base_depth: null,
    new_snow_24h: 0,
    official_depth: officialDepth({ minIn: 12, maxIn: 12, label: "Bear base" }),
  });
  const bearHtml = renderToStaticMarkup(
    createElement(SnowCamCard, { cam: bear.cams[0], resort: bear, isLoaded: false, onLoad: () => {}, now: NOW }),
  );
  assert.match(bearHtml, /title="Resort-reported base depth \(Bear base\)"/);
  assert.match(visibleText(bearHtml), /12″ resort/);
  assert.doesNotMatch(visibleText(bearHtml), /\bModel\b/);

  const camelback = makeResort("camelback", "Camelback", "PA", {
    base_depth: 8,
    new_snow_24h: 4,
    official_depth: officialDepth({ minIn: 12, maxIn: 24, label: "Camelback base" }),
  });
  const camelbackHtml = renderToStaticMarkup(
    createElement(SnowCamCard, { cam: camelback.cams[0], resort: camelback, isLoaded: false, onLoad: () => {}, now: NOW }),
  );
  assert.match(camelbackHtml, /title="Resort-reported base depth \(Camelback base\)"/);
  assert.match(visibleText(camelbackHtml), /12–24″ resort/);
  assert.match(visibleText(camelbackHtml), /\bModel\b/);

  const stationZero = makeResort("zero-station", "Zero Station", "CO", {
    base_depth: 0,
    source: "snotel",
    new_snow_24h: 0,
  });
  const stationHtml = renderToStaticMarkup(
    createElement(SnowCamCard, { cam: stationZero.cams[0], resort: stationZero, isLoaded: false, onLoad: () => {}, now: NOW }),
  );
  assert.match(visibleText(stationHtml), /0″ station/);
  assert.doesNotMatch(visibleText(stationHtml), /\bModel\b/);

  const stale = makeResort("stale-resort", "Stale Resort", "CA", {
    base_depth: null,
    new_snow_24h: 0,
    official_depth: officialDepth({ observedAt: STALE_OBSERVED_AT }),
  });
  const staleHtml = renderToStaticMarkup(
    createElement(SnowCamCard, { cam: stale.cams[0], resort: stale, isLoaded: false, onLoad: () => {}, now: NOW }),
  );
  assert.doesNotMatch(staleHtml, /title="Resort-reported base depth/);
  assert.doesNotMatch(visibleText(staleHtml), /12″|″ resort/);
  assert.doesNotMatch(visibleText(staleHtml), /\bModel\b/);

  const ssrSection = renderToStaticMarkup(
    createElement(SnowCams, { snowCams: [{ cam: bear.cams[0], resort: bear }] }),
  );
  assert.equal(ssrSection, "");
});

test("freshly fetched old daily or model values cannot outrank a current depth", () => {
  const stale = { source: "snotel" as const, base_depth: 15, observed_date: "2026-12-26", updated_at: NOW_ISO };
  assert.equal(resortDepthDisplay(stale, NOW).label, "Stale");
  assert.equal(resortDepthDisplay(stale, NOW).value, null);
  assert.equal(resortDepthDisplay({ ...stale, observed_date: "2026-12-28", base_depth: 0 }, NOW).value, 0);
  assert.equal(resortDepthDisplay({ ...stale, source: "open_meteo", model_valid_at: STALE_OBSERVED_AT }, NOW).value, null);
  const current = resortDepthDisplay({ ...stale, official_depth: officialDepth({ minIn: 12, maxIn: 18 }) }, NOW);
  assert.equal(current.formatted, "12–18″");
  assert.doesNotMatch(current.title ?? "", /Station 15/);
});

test("station days expire at local midnight, including after daylight saving changes", () => {
  const station = { source: "snotel" as const, base_depth: 10, observed_date: "2026-12-28", observed_time_zone: "America/Los_Angeles" };
  const label = (at: string, extra: Partial<SnowReport> = {}) => resortDepthDisplay({ ...station, ...extra }, new Date(at)).label;
  assert.equal(label("2026-12-30T00:00:00Z"), "Station");
  assert.equal(label("2026-12-30T07:59:59Z"), "Station");
  assert.equal(label("2026-12-30T08:00:00Z"), "Stale");
  assert.equal(label("2026-12-30T05:00:00Z", { observed_time_zone: "America/New_York" }), "Stale");
  assert.equal(label("2026-12-30T00:00:00Z", { observed_date: "2026-12-30" }), "Stale");
  assert.equal(label("2026-12-30T00:00:00Z", { observed_time_zone: "invalid" }), "Stale");
  assert.equal(label("2026-03-09T06:59:59Z", { observed_date: "2026-03-07" }), "Station");
  assert.equal(label("2026-03-09T07:00:00Z", { observed_date: "2026-03-07" }), "Stale");
});
