import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderWithRouter } from "./helpers/render-with-router";
import { ResortDetailPage } from "../components/resort/ResortDetailPage";
import { CurrentResortDepth } from "../components/resort/CurrentResortDepth";
import { FreshnessLabels } from "../components/resort/FreshnessLabels";
import {
  OfficialDepthCallout,
  formatDateTimeInZone,
  latestModifiedIso,
  officialDepthAmenityFeature,
  telemetryDepthMeta,
  type SnowReportWithOfficial,
} from "../components/resort/SnowDepthDisplay";
import { buildConditions } from "../lib/conditions-contract";
import type { OfficialDepth } from "../lib/depth/public";
import type { ResortWithData } from "../lib/types";

const NOW_ISO = "2026-12-23T18:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);
const STATION = { name: "Morse Lake", elevationFt: 5400 };
const OFFICIAL_FRESH: OfficialDepth = {
  minIn: 46,
  maxIn: 46,
  observedAt: "2026-12-23T15:00:00Z",
  label: "Base",
  url: "https://example.com/snow-report",
};
const OFFICIAL_STALE: OfficialDepth = { ...OFFICIAL_FRESH, minIn: 30, maxIn: 40, observedAt: "2026-11-01T15:00:00Z", label: "mid-mountain" };

function snow(over: Partial<SnowReportWithOfficial> = {}): SnowReportWithOfficial {
  return {
    id: "s", resort_id: "r", base_depth: 75, new_snow_24h: 0, new_snow_48h: 3,
    trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: null, source: "snotel", updated_at: "2026-12-23T17:22:00Z",
    swe_in: 18.7, pct_of_normal: 95, trend_7d: "stable", outlook: "stable",
    auto_cond_rating: "fair", snowing_now: false, observed_date: "2026-12-22", official_depth: null,
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}, snowOver: Partial<SnowReportWithOfficial> = {}): ResortWithData {
  return {
    id: "r", name: "Crystal Mountain Resort", slug: "crystal-mountain-resort", state: "WA", country: "US",
    region: "Cascade Range", lat: 46.93, lng: -121.47, website_url: "https://example.com/crystal",
    cam_page_url: null, cond_rating: "fair", snotel_station_id: "642:WA:SNTL",
    x_url: null, facebook_url: null, instagram_url: null, is_active: true,
    created_at: "2026-01-01T00:00:00Z", snow_report: snow(snowOver), cams: [],
    ...over,
  };
}

const visibleText = (html: string) =>
  html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function snowSectionHtml(t: TestContext, r: ResortWithData, extra: { station?: typeof STATION | null; officialDepth?: OfficialDepth | null } = {}): string {
  t.mock.timers.enable({ apis: ["Date"], now: NOW_MS });
  const html = renderWithRouter(createElement(ResortDetailPage, { resort: r, weather: null, ...extra }));
  t.mock.timers.reset();
  const start = html.indexOf('<section id="conditions-report"');
  assert.ok(start >= 0, "Snow Report section did not render");
  return html.slice(start, html.indexOf("</section>", start));
}

function conditionsFor(source: "snotel" | "open_meteo" | "resort") {
  return buildConditions({
    now: new Date(NOW_ISO), localDate: "2026-12-23", hemisphere: "north",
    report: { source, updated_at: "2026-12-23T17:22:00Z", base_depth: 42, new_snow_24h: 4, new_snow_48h: 6, swe_in: source === "snotel" ? 9.5 : null, pct_of_normal: null, auto_cond_rating: "fair", tags: [] },
    hasStation: source === "snotel", opening: null, operator: null,
    timeZone: "America/Los_Angeles", profile: { liftsTotal: null, runsTotal: null }, measured: [], forecast: null,
  });
}

test("formatDateTimeInZone formats instants with explicit resort timezone", () => {
  assert.equal(formatDateTimeInZone("2026-12-23T15:00:00Z", "America/Los_Angeles"), "Dec 23, 7:00 AM PST");
  assert.equal(formatDateTimeInZone("2026-12-23T15:00:00Z", "America/New_York"), "Dec 23, 10:00 AM EST");
  assert.equal(formatDateTimeInZone("2026-12-23T15:00:00Z", "UTC"), "Dec 23, 3:00 PM UTC");
  assert.equal(formatDateTimeInZone("not-a-date", "UTC"), "not-a-date");
});

test("telemetryDepthMeta returns concise labels, nulls model zero, and preserves station zero", () => {
  assert.deepEqual(
    telemetryDepthMeta({ source: "open_meteo", base_depth: 0, updated_at: NOW_ISO, observed_date: "2026-12-23" }, false, null),
    { baseDepth: null, kind: "model", label: "Estimated depth", stationLabel: null, observedDay: null },
  );
  assert.deepEqual(
    telemetryDepthMeta({ source: "snotel", base_depth: 0, updated_at: NOW_ISO, observed_date: "2026-12-22" }, true, STATION),
    { baseDepth: 0, kind: "station", label: "Station depth", stationLabel: "Morse Lake, 5,400 ft", observedDay: "2026-12-22" },
  );
  assert.deepEqual(
    telemetryDepthMeta({ source: "snotel", base_depth: 10, updated_at: NOW_ISO, observed_date: "2026-12-22" }, false, STATION),
    { baseDepth: 10, kind: "other", label: "Base depth", stationLabel: null, observedDay: null },
  );
});

test("the resort heading links a current, qualified depth to its source details separately from the station reading", (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: NOW_MS });
  const depth = { ...OFFICIAL_FRESH, minIn: 16, maxIn: 34, label: "Man-made snow only" };
  const render = (approved: OfficialDepth | null) => renderWithRouter(createElement(ResortDetailPage, {
    resort: resort({}, { official_depth: depth }), weather: null, officialDepth: approved,
  }));
  const page = render(depth);
  const link = page.match(/<a href="#conditions-report" data-testid="current-resort-depth-link"[^>]*>([\s\S]*?)<\/a>/)?.[1];
  assert.ok(link);
  assert.match(visibleText(link), /Resort depth 16–34″ .*Man-made snow only/i);
  assert.ok(page.includes('id="conditions-report"'));
  assert.doesNotMatch(render(null), /data-testid="current-resort-depth-link"/);
});

test("the snow report tab uses the server-approved range and observation time through hydration", () => {
  const props = { depth: { ...OFFICIAL_FRESH, minIn: 12, maxIn: 18 }, timeZone: "America/Los_Angeles", resortName: "Bear Mountain" };
  const initial = renderToStaticMarkup(createElement(CurrentResortDepth, props));
  assert.equal(initial, renderToStaticMarkup(createElement(OfficialDepthCallout, props)));
  assert.match(initial, /12–18″/);
  assert.match(initial, /2026-12-23T15:00:00Z/);
});

test("officialDepthAmenityFeature uses concise Resort-reported depth label and safe URL", () => {
  assert.equal(officialDepthAmenityFeature(null), null);
  assert.deepEqual(officialDepthAmenityFeature(OFFICIAL_FRESH), {
    "@type": "LocationFeatureSpecification",
    name: "Resort-reported depth (Base)",
    value: "46″",
    url: "https://example.com/snow-report",
    description: "Resort-reported depth (Base), reported 2026-12-23T15:00:00Z.",
  });
  const unsafe = officialDepthAmenityFeature({ ...OFFICIAL_FRESH, url: "javascript:alert(1)" });
  assert.ok(unsafe && !("url" in unsafe));
});

test("latestModifiedIso returns newest valid ISO instant or null", () => {
  assert.equal(latestModifiedIso([null, undefined, "invalid"]), null);
  assert.equal(latestModifiedIso(["2026-12-23T10:00:00Z", "2026-12-23T15:00:00Z", "2026-12-23T12:00:00Z"]), "2026-12-23T15:00:00Z");
});

test("OfficialDepthCallout renders one heading, timezone-labeled time, descriptive link, and drops unsafe URLs", () => {
  const html = renderToStaticMarkup(createElement(OfficialDepthCallout, {
    depth: OFFICIAL_FRESH, timeZone: "America/Los_Angeles", resortName: "Crystal Mountain Resort",
    headingAs: "h2", headingId: "official-depth-heading",
  }));
  const text = visibleText(html);
  assert.match(html, /<h2 id="official-depth-heading"[^>]*>Resort-reported depth<\/h2>/);
  assert.match(text, /Resort-reported depth 46″ Base Reported Dec 23, 7:00 AM PST Crystal Mountain Resort snow report ↗/);
  assert.match(html, /<time dateTime="2026-12-23T15:00:00Z">Dec 23, 7:00 AM PST<\/time>/);
  assert.match(html, /href="https:\/\/example\.com\/snow-report"[^>]*rel="noopener noreferrer"/);
  assert.doesNotMatch(text, /telemetry|live|not resort-reported|&quot;/i);

  const unsafe = renderToStaticMarkup(createElement(OfficialDepthCallout, { depth: { ...OFFICIAL_FRESH, url: "javascript:alert(1)" } }));
  assert.doesNotMatch(unsafe, /<a\b|javascript:/i);
  assert.match(visibleText(unsafe), /Reported Dec 23, 3:00 PM UTC/);
});

test("overview snow strip leads with official depth and keeps station metadata beside the reading", (t) => {
  const html = snowSectionHtml(t, resort({}, { official_depth: OFFICIAL_FRESH }), { station: STATION, officialDepth: OFFICIAL_FRESH });
  const text = visibleText(html);
  assert.ok(html.indexOf('data-testid="official-depth"') < html.indexOf("75″"));
  assert.match(html, /<h3[^>]*>Resort-reported depth<\/h3>/);
  assert.match(text, /Resort-reported depth 46″ Base Reported Dec 23, 7:00 AM PST/);
  assert.match(text, /75″ Station depth Morse Lake, 5,400 ft Observed Dec 22, 2026/);
  assert.match(text, /Last checked Dec 23, 9:22 AM PST · NRCS SNOTEL/);
  assert.match(html, /<time dateTime="2026-12-22">Dec 22, 2026<\/time>/);
  assert.match(html, /<time dateTime="2026-12-23T17:22:00Z">Dec 23, 9:22 AM PST<\/time>/);
  assert.doesNotMatch(text, /telemetry|not resort-reported/i);
});

test("missing or stale official depth renders no official box", (t) => {
  assert.doesNotMatch(snowSectionHtml(t, resort(), { station: STATION, officialDepth: null }), /data-testid="official-depth"|Resort-reported depth/i);
  const stale = snowSectionHtml(t, resort({}, { official_depth: OFFICIAL_STALE }), { station: STATION });
  assert.doesNotMatch(stale, /data-testid="official-depth"|30–40″|mid-mountain/);
});

test("station 0″ depth is preserved with station label and observed date", (t) => {
  const html = snowSectionHtml(t, resort({}, { base_depth: 0, new_snow_24h: 0, new_snow_48h: 0, swe_in: 0, pct_of_normal: null }), { station: STATION, officialDepth: null });
  assert.match(visibleText(html), /0″ Station depth Morse Lake, 5,400 ft Observed Dec 22, 2026/);
});

test("model 0″ explains missing depth only when no fresh official depth exists", (t) => {
  const baseResort = { name: "Bristol Mountain", state: "NY", lng: -77.4, snotel_station_id: null, website_url: "https://example.com/bristol" };
  const modelZero = { source: "open_meteo" as const, base_depth: 0, new_snow_24h: 0, new_snow_48h: 0, swe_in: null, pct_of_normal: null, observed_date: null };

  const withoutOfficial = snowSectionHtml(t, resort(baseResort, modelZero), { station: null, officialDepth: null });
  const withoutText = visibleText(withoutOfficial);
  assert.match(withoutText, /No current base depth is available here/);
  assert.match(withoutText, /Open-Meteo/);
  assert.match(withoutOfficial, /href="https:\/\/example\.com\/bristol"/);
  assert.match(withoutText, /Bristol Mountain website ↗/);
  assert.match(withoutText, /Last checked Dec 23, 12:22 PM EST · Open-Meteo/);
  assert.doesNotMatch(withoutText, /0″ Estimated depth|— Estimated depth|telemetry|not resort-reported/i);

  const withOfficial = visibleText(snowSectionHtml(t, resort(baseResort, { ...modelZero, official_depth: OFFICIAL_FRESH }), { station: null, officialDepth: OFFICIAL_FRESH }));
  assert.match(withOfficial, /Resort-reported depth 46″ Base Reported Dec 23, 10:00 AM EST/);
  assert.match(withOfficial, /Model estimates/);
  assert.match(withOfficial, /Open-Meteo/);
  assert.doesNotMatch(withOfficial, /No current base depth is available here|telemetry|not resort-reported/i);
});

test("positive model depth uses Estimated depth and official depth still shows when snow_report is null", (t) => {
  const model = visibleText(snowSectionHtml(
    t,
    resort({ state: "PA", lng: -75.36, snotel_station_id: null }, { source: "open_meteo", base_depth: 18, new_snow_24h: 3, new_snow_48h: 5, swe_in: null, pct_of_normal: null, observed_date: null }),
    { station: null, officialDepth: null },
  ));
  assert.match(model, /18″ Estimated depth Open-Meteo/);
  assert.doesNotMatch(model, /Resort-reported depth|telemetry/i);

  const noReport = visibleText(snowSectionHtml(t, resort({ snow_report: null }), { station: STATION, officialDepth: OFFICIAL_FRESH }));
  assert.match(noReport, /Resort-reported depth 46″ Base/);
  assert.match(noReport, /No station or model readings yet/);
  assert.doesNotMatch(noReport, /telemetry/i);
});

test("FreshnessLabels labels depth concisely by source", () => {
  assert.match(visibleText(renderToStaticMarkup(createElement(FreshnessLabels, { contract: conditionsFor("snotel") }))), /Station depth · SNOTEL/);
  assert.match(visibleText(renderToStaticMarkup(createElement(FreshnessLabels, { contract: conditionsFor("open_meteo") }))), /Estimated depth · model/);
  assert.match(visibleText(renderToStaticMarkup(createElement(FreshnessLabels, { contract: conditionsFor("resort") }))), /Resort-reported depth · operator/);
});

test("ResortDetailPage shows valid local model hour separately from last checked time only for open_meteo", (t) => {
  const modelBase = { name: "Bristol Mountain", state: "NY", lng: -77.4, snotel_station_id: null };
  const withValid = snowSectionHtml(
    t,
    resort(modelBase, { source: "open_meteo", base_depth: 18, swe_in: null, pct_of_normal: null, observed_date: null, model_valid_at: "2026-12-23T10:00:00-07:00" }),
    { station: null, officialDepth: null },
  );
  assert.match(visibleText(withValid), /Model valid Dec 23, 12:00 PM EST · Last checked Dec 23, 12:22 PM EST · Open-Meteo/);
  assert.match(withValid, /<time dateTime="2026-12-23T17:00:00\.000Z">Dec 23, 12:00 PM EST<\/time>/);
  assert.match(withValid, /<time dateTime="2026-12-23T17:22:00Z">Dec 23, 12:22 PM EST<\/time>/);

  const withoutValid = snowSectionHtml(
    t,
    resort(modelBase, { source: "open_meteo", base_depth: 18, swe_in: null, pct_of_normal: null, observed_date: null }),
    { station: null, officialDepth: null },
  );
  assert.doesNotMatch(visibleText(withoutValid), /Model valid/i);

  const stationStray = snowSectionHtml(
    t,
    resort({}, { model_valid_at: "2026-12-23T10:00:00-07:00" }),
    { station: STATION, officialDepth: null },
  );
  assert.doesNotMatch(visibleText(stationStray), /Model valid/i);
  assert.match(visibleText(stationStray), /Observed Dec 22, 2026/);
});

test("snow-report page shows valid local model hour using reportModelValidAt and formatDateTimeInZone", () => {
  const source = readFileSync(new URL("../app/resorts/[slug]/snow-report/page.tsx", import.meta.url), "utf8");
  assert.match(source, /reportModelValidAt/);
  assert.match(source, /Model valid\s*<time dateTime=\{modelValidAt\}>\{formatDateTimeInZone\(modelValidAt, conditions\.timeZone\)\}<\/time>/);
  assert.match(source, /modelValidAt \? "last checked" : "Estimate read"/);
});

test("an operator's calendar date never implies a midnight measurement", () => {
  const depth = { ...OFFICIAL_FRESH, label: "Base (date only)", observedAt: "2026-12-29T05:00:00.000Z" };
  const html = renderToStaticMarkup(createElement(OfficialDepthCallout, { depth, timeZone: "America/New_York" }));
  assert.match(html, /Reported <time dateTime="2026-12-29">Dec 29, 2026<\/time>/i);
  assert.doesNotMatch(html, /12:00|T05:00/);
  assert.match(officialDepthAmenityFeature(depth)?.description ?? "", /reported 2026-12-29\.$/);
});
