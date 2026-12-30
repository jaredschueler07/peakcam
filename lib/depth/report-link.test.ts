import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import { createElement } from "react";
import { renderWithRouter } from "../../tests/helpers/render-with-router";
import { ResortDetailPage } from "../../components/resort/ResortDetailPage";
import type { SnowReportWithOfficial } from "../../components/resort/SnowDepthDisplay";
import type { OfficialDepth } from "./public";
import type { ResortWithData } from "../types";
import { modelDepthNote, resortConditionsUrl } from "./report-link";

const NOW_ISO = "2026-12-23T18:00:00Z";
const NOW_MS = Date.parse(NOW_ISO);

const EXPECTED_URLS: ReadonlyArray<readonly [string, string]> = [
  ["china-peak", "https://www.skichinapeak.com/get-the-latest"],
  ["bristol-mountain", "https://www.bristolmountain.com/conditions/"],
  ["beech-mountain", "https://www.beechmountainresort.com/mountain/winter-trail-map/"],
  ["mont-tremblant", "https://www.tremblant.ca/mountain-village/mountain-report"],
  ["wildcat", "https://www.skiwildcat.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["belleayre", "https://www.belleayre.com/mountain/conditions/"],
  ["camelback", "https://conditions.camelbackresort.com/conditions/"],
  ["sugar-mountain", "https://skisugar.com/"],
  ["hunter", "https://www.huntermtn.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx"],
  ["snow-summit", "https://www.bigbearmountainresort.com/mountain-information"],
  ["bear-mountain", "https://www.bigbearmountainresort.com/mountain-information"],
  ["snow-valley", "https://www.bigbearmountainresort.com/mountain-information"],
  ["mammoth", "https://www.mammothmountain.com/on-the-mountain/mountain-report"],
  ["jay-peak", "https://digital.jaypeakresort.com/conditions/snow-report/printable-report/"],
  ["massanutten", "https://www.massresort.com/snow-sports/conditions-webcams/"],
  ["holiday-valley", "https://www.holidayvalley.com/snow-report/"],
  ["blue-mountain-ontario", "https://www.bluemountain.ca/mountain/mountain-report"],
  ["caberfae-peaks", "https://caberfaepeaks.com/snow-report/"],
  ["nubs-nob", "https://www.nubsnob.com/conditions-tables/"],
  ["mount-st-louis-moonstone", "https://www.mountstlouis.com/status/"],
];

const OFFICIAL_FRESH: OfficialDepth = {
  minIn: 24,
  maxIn: 36,
  observedAt: "2026-12-23T15:00:00Z",
  label: "Base",
  url: "https://www.skichinapeak.com/get-the-latest",
};

const OFFICIAL_STALE: OfficialDepth = {
  ...OFFICIAL_FRESH,
  observedAt: "2026-11-01T15:00:00Z",
};

function makeResort(
  over: Partial<ResortWithData>,
  snowOver: Partial<SnowReportWithOfficial> = {},
): ResortWithData {
  return {
    id: "r",
    name: "Test Mountain",
    slug: "unlisted-test-mountain",
    state: "CA",
    country: "US",
    region: "Sierra",
    lat: 37.23,
    lng: -119.16,
    website_url: "https://example.com/resort",
    cam_page_url: null,
    cond_rating: "fair",
    snotel_station_id: null,
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    cams: [],
    snow_report: {
      id: "s",
      resort_id: "r",
      base_depth: 0,
      new_snow_24h: 4,
      new_snow_48h: 7,
      trails_open: null,
      trails_total: null,
      lifts_open: null,
      lifts_total: null,
      conditions: null,
      source: "open_meteo",
      updated_at: "2026-12-23T17:22:00Z",
      swe_in: null,
      pct_of_normal: null,
      trend_7d: "stable",
      outlook: "stable",
      auto_cond_rating: "fair",
      snowing_now: false,
      observed_date: null,
      official_depth: null,
      ...snowOver,
    },
    ...over,
  };
}

const visibleText = (html: string) =>
  html.replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();

function snowSectionHtml(
  t: TestContext,
  resort: ResortWithData,
  officialDepth?: OfficialDepth | null,
): string {
  t.mock.timers.enable({ apis: ["Date"], now: NOW_MS });
  const html = renderWithRouter(createElement(ResortDetailPage, { resort, weather: null, officialDepth }));
  t.mock.timers.reset();
  const start = html.indexOf('<section id="conditions-report"');
  assert.ok(start >= 0, "Snow Report section did not render");
  return html.slice(start, html.indexOf("</section>", start));
}

test("resortConditionsUrl returns exact vetted URLs only for listed slugs", () => {
  for (const [slug, url] of EXPECTED_URLS) {
    assert.equal(resortConditionsUrl(slug), url);
  }
  for (const slug of ["unlisted-resort", "", "__proto__", "constructor", "toString"]) {
    assert.equal(resortConditionsUrl(slug), null);
  }
});

test("modelDepthNote returns listed copy and vetted link for absent and positive modeled depth", () => {
  const absent = modelDepthNote({
    slug: "china-peak",
    resortName: "China Peak Mountain Resort",
    kind: "model",
    baseDepth: null,
    hasOfficialDepth: false,
    safeFallbackUrl: null,
  });
  assert.ok(absent);
  assert.equal(absent.text, "Current resort depth unavailable here. Open-Meteo estimates snowfall.");
  assert.equal(absent.href, "https://www.skichinapeak.com/get-the-latest");
  assert.equal(absent.linkLabel, "China Peak Mountain Resort conditions ↗");

  const positive = modelDepthNote({
    slug: "bristol-mountain",
    resortName: "Bristol Mountain",
    kind: "model",
    baseDepth: 18,
    hasOfficialDepth: false,
    safeFallbackUrl: "https://example.com/fallback",
  });
  assert.ok(positive);
  assert.equal(positive.text, "Current resort depth unavailable here. Open-Meteo estimates snowfall and snow cover.");
  assert.equal(positive.href, "https://www.bristolmountain.com/conditions/");
  assert.equal(positive.linkLabel, "Bristol Mountain conditions ↗");
});

test("modelDepthNote keeps generic copy for unlisted absent depth and skips official, station, and unlisted positive depth", () => {
  assert.deepEqual(
    modelDepthNote({
      slug: "unlisted-resort",
      resortName: "Unlisted Peak",
      kind: "model",
      baseDepth: null,
      hasOfficialDepth: false,
      safeFallbackUrl: "https://example.com/unlisted",
    }),
    {
      text: "No current base depth is available here. Open-Meteo estimates new snowfall.",
      href: "https://example.com/unlisted",
      linkLabel: "Unlisted Peak website ↗",
    },
  );
  assert.deepEqual(
    modelDepthNote({
      slug: "unlisted-resort",
      resortName: "Unlisted Peak",
      kind: "model",
      baseDepth: null,
      hasOfficialDepth: false,
      safeFallbackUrl: null,
    }),
    {
      text: "No current base depth is available here. Open-Meteo estimates new snowfall.",
      href: null,
      linkLabel: null,
    },
  );
  assert.equal(
    modelDepthNote({
      slug: "unlisted-resort",
      resortName: "Unlisted Peak",
      kind: "model",
      baseDepth: 18,
      hasOfficialDepth: false,
      safeFallbackUrl: "https://example.com/unlisted",
    }),
    null,
  );
  assert.equal(
    modelDepthNote({
      slug: "china-peak",
      resortName: "China Peak Mountain Resort",
      kind: "model",
      baseDepth: 18,
      hasOfficialDepth: true,
      safeFallbackUrl: "https://example.com/china",
    }),
    null,
  );
  assert.equal(
    modelDepthNote({
      slug: "china-peak",
      resortName: "China Peak Mountain Resort",
      kind: "station",
      baseDepth: null,
      hasOfficialDepth: false,
      safeFallbackUrl: "https://example.com/china",
    }),
    null,
  );
});

test("report-link module stays free of parser, server, and React imports", () => {
  const source = readFileSync(new URL("./report-link.ts", import.meta.url), "utf8");
  assert.doesNotMatch(source, /\bfrom\s+["'](?:\.\/(?:sources|powder|vail|east|west|boyne|parse|sync)|node:|react|@\/components)/);
});

test("ResortDetailPage renders vetted conditions link for listed model reports without duplicating fresh official depth", (t) => {
  const chinaAbsent = snowSectionHtml(
    t,
    makeResort({ name: "China Peak Mountain Resort", slug: "china-peak", website_url: "https://skichinapeak.com" }, { base_depth: 0 }),
    null,
  );
  const chinaAbsentText = visibleText(chinaAbsent);
  assert.match(chinaAbsentText, /Current resort depth unavailable here\. Open-Meteo estimates snowfall\./);
  assert.match(chinaAbsent, /href="https:\/\/www\.skichinapeak\.com\/get-the-latest"/);
  assert.match(chinaAbsentText, /China Peak Mountain Resort conditions ↗/);
  assert.doesNotMatch(chinaAbsentText, /Resort base not reported|0″ Estimated depth|not resort-reported/i);

  const bristolPositive = snowSectionHtml(
    t,
    makeResort({ name: "Bristol Mountain", slug: "bristol-mountain", state: "NY", lng: -77.4, website_url: "https://www.bristolmountain.com" }, { base_depth: 18 }),
    null,
  );
  const bristolText = visibleText(bristolPositive);
  assert.match(bristolText, /18″ Estimated depth Open-Meteo/);
  assert.match(bristolText, /Current resort depth unavailable here\. Open-Meteo estimates snowfall and snow cover\./);
  assert.match(bristolPositive, /href="https:\/\/www\.bristolmountain\.com\/conditions\/"/);
  assert.match(bristolText, /Bristol Mountain conditions ↗/);

  const chinaOfficial = snowSectionHtml(
    t,
    makeResort({ name: "China Peak Mountain Resort", slug: "china-peak" }, { base_depth: 18, official_depth: OFFICIAL_FRESH }),
    OFFICIAL_FRESH,
  );
  assert.match(visibleText(chinaOfficial), /Resort-reported depth 24–36″ Base/);
  assert.doesNotMatch(visibleText(chinaOfficial), /Current resort depth unavailable here\.|Resort base not reported/i);

  const chinaStale = snowSectionHtml(
    t,
    makeResort({ name: "China Peak Mountain Resort", slug: "china-peak" }, { base_depth: 0, official_depth: OFFICIAL_STALE }),
  );
  assert.match(visibleText(chinaStale), /Current resort depth unavailable here\./);
  assert.match(chinaStale, /href="https:\/\/www\.skichinapeak\.com\/get-the-latest"/);
});

test("ResortDetailPage keeps safeExternalUrl fallback filtering for unlisted absent modeled depth", (t) => {
  const html = snowSectionHtml(
    t,
    makeResort({ name: "Unlisted Peak", slug: "unlisted-peak", website_url: "javascript:alert(1)" }, { base_depth: 0 }),
    null,
  );
  assert.match(visibleText(html), /No current base depth is available here/);
  assert.doesNotMatch(html, /<a\b|javascript:/i);
});

test("snow-report page delegates model depth note to shared report-link helper with safe fallback URL", () => {
  const source = readFileSync(new URL("../../app/resorts/[slug]/snow-report/page.tsx", import.meta.url), "utf8");
  assert.match(source, /import\s+\{\s*modelDepthNote\s*\}\s+from\s+["']@\/lib\/depth\/report-link["']/);
  assert.match(source, /modelDepthNote\(/);
  assert.match(source, /safeFallbackUrl:\s*safeResortUrl/);
  assert.match(source, /hasOfficialDepth:\s*Boolean\(officialDepth\)/);
  assert.doesNotMatch(source, /No current base depth is available here/);
});
