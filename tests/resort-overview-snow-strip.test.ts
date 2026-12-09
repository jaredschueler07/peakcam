import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { ResortDetailPage } from "../components/resort/ResortDetailPage";
import type { ResortWithData, SnowReport } from "../lib/types";

// The resort overview's "Snow Report" section as a visitor reads it. The page
// is a client component that is also server-rendered, so a static render with
// a stub router is the same markup the first paint carries.

/** 9 December: in season north of the equator, off-season south of it (lib/map-utils.ts isOffSeason). */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

function snow(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 36,
    new_snow_24h: 0,
    new_snow_48h: 0,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source: "snotel",
    updated_at: "2026-12-09T12:00:00Z",
    swe_in: 9.5,
    pct_of_normal: 95,
    trend_7d: "stable",
    outlook: "stable",
    auto_cond_rating: "fair",
    snowing_now: false,
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "r",
    name: "Testline Peak",
    slug: "testline-peak",
    state: "CO",
    country: "US",
    region: "Colorado Rockies",
    lat: 39.6,
    lng: -106.4,
    website_url: null,
    cam_page_url: null,
    cond_rating: "fair",
    snotel_station_id: "1234:CO:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    snow_report: snow(),
    cams: [],
    ...over,
  };
}

/** The `#conditions-report` section as text: tags dropped, entities decoded, whitespace collapsed. */
function snowSection(t: TestContext, r: ResortWithData): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: ROUTER }, createElement(ResortDetailPage, { resort: r, weather: null })),
  );
  const start = html.indexOf('<section id="conditions-report"');
  assert.ok(start >= 0, "the Snow Report section did not render");
  return html
    .slice(start, html.indexOf("</section>", start))
    .replace(/<[^>]+>/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ");
}

const MODEL = { source: "open_meteo", swe_in: null, pct_of_normal: null } as const;

// ── Rating basis line (audit #6) ─────────────────────────────

test("a Fair that rests on base depth with no percent of normal says so under the snow strip", (t) => {
  const text = snowSection(t, resort({ snotel_station_id: null, snow_report: snow(MODEL) }));
  assert.match(text, /Conditions rating: Fair on base depth alone, with no percent of normal to check it against\./);
});

test("a Poor on a deep base names the 70% line that vetoed it", (t) => {
  const text = snowSection(t, resort({ cond_rating: "poor", snow_report: snow({ base_depth: 30, pct_of_normal: 52, auto_cond_rating: "poor" }) }));
  assert.match(text, /Conditions rating: Poor despite the base, because the station is under 70% of normal\./);
});

test("every other rating prints no basis line", (t) => {
  // Fair on a station at 95% of normal: the tiles already show why.
  assert.doesNotMatch(snowSection(t, resort()), /Conditions rating:/);
  t.mock.timers.reset();
  // Fair on new snow.
  assert.doesNotMatch(snowSection(t, resort({ snotel_station_id: null, snow_report: snow({ ...MODEL, new_snow_24h: 3, new_snow_48h: 3, base_depth: 14 }) })), /Conditions rating:/);
  t.mock.timers.reset();
  // Poor on a thin base.
  assert.doesNotMatch(snowSection(t, resort({ cond_rating: "poor", snotel_station_id: null, snow_report: snow({ ...MODEL, base_depth: 6, auto_cond_rating: "poor" }) })), /Conditions rating:/);
});

test("off-season the page shows no rating, so it prints no basis line either", (t) => {
  // Portillo in December: a 36 in model base computes Fair, and the chip says Off-season.
  const text = snowSection(t, resort({ lat: -32.8, country: "CL", state: "Chile", snotel_station_id: null, snow_report: snow(MODEL) }));
  assert.doesNotMatch(text, /Conditions rating:/);
  assert.match(text, /Base Depth/, "the snow strip itself still renders");
});
