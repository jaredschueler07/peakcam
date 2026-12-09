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

/** The `#conditions-report` section's markup, rendered as of 9 December. */
function snowSectionHtml(t: TestContext, r: ResortWithData): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  const html = renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: ROUTER }, createElement(ResortDetailPage, { resort: r, weather: null })),
  );
  const start = html.indexOf('<section id="conditions-report"');
  assert.ok(start >= 0, "the Snow Report section did not render");
  return html.slice(start, html.indexOf("</section>", start));
}

/** The same section as text: tags dropped, entities decoded, whitespace collapsed. */
function snowSection(t: TestContext, r: ResortWithData): string {
  return snowSectionHtml(t, r)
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

// review r2-1: the strip withheld the percentage ("— Under 2 in. of SWE") and the line under it said
// "because the station is under 70% of normal" as if the number were on the page.
test("a Poor on a deep base whose percent of normal is withheld says the rating still checked it", (t) => {
  const WITHHELD = /Conditions rating: Poor despite the base\. The station's percent of normal is withheld above, but the rating still checks it, and it is under 70%\./;
  const lowSwe = snowSection(t, resort({ cond_rating: "poor", snow_report: snow({ base_depth: 22, swe_in: 1.5, pct_of_normal: 60, auto_cond_rating: "poor" }) }));
  assert.match(lowSwe, /— % of Normal Under 2 in\. of SWE/);
  assert.match(lowSwe, WITHHELD);
  assert.doesNotMatch(lowSwe, /because the station is under 70% of normal/);
  t.mock.timers.reset();
  const outOfBand = snowSection(t, resort({ cond_rating: "poor", snow_report: snow({ base_depth: 22, swe_in: 3, pct_of_normal: 7, auto_cond_rating: "poor" }) }));
  assert.match(outOfBand, /— % of Normal Outside 10–300%/);
  assert.match(outOfBand, WITHHELD);
  t.mock.timers.reset();
  // No station behind the row: no tile, and no sentence about a station.
  const stray = snowSection(t, resort({ cond_rating: "poor", snotel_station_id: null, snow_report: snow({ source: "open_meteo", base_depth: 22, swe_in: null, pct_of_normal: 60, auto_cond_rating: "poor" }) }));
  assert.doesNotMatch(stray, /% of Normal/);
  assert.doesNotMatch(stray, /Conditions rating:/);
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

// ── Percent-of-normal tile (audit #6b) ───────────────────────

test("a publishable percent of normal prints as before", (t) => {
  const text = snowSection(t, resort());
  assert.match(text, /95% % of Normal/);
});

test("a percentage the API withholds is not printed: the tile says why instead", (t) => {
  // Copper Mountain on the capture day: a stored 41% on 1.8 in. of SWE.
  const html = snowSectionHtml(t, resort({ cond_rating: "poor", snow_report: snow({ base_depth: 10, swe_in: 1.8, pct_of_normal: 41, auto_cond_rating: "poor" }) }));
  assert.doesNotMatch(html, /41%/);
  const text = html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");
  assert.match(text, /— % of Normal Under 2 in\. of SWE/);
  // The full sentence rides on the label for a pointer.
  assert.ok(html.includes('title="Percent of normal is withheld while the station holds under 2 in. of snow water equivalent; below that the ratio is noise."'));
  assert.ok(html.includes('<div class="text-bark text-[11px] mt-0.5"'), "the reason is one small bark line, like the label above it");
});

test("a station with no SWE reading or no median says which, and one outside the band says so", (t) => {
  assert.match(snowSection(t, resort({ snow_report: snow({ swe_in: null, pct_of_normal: null }) })), /— % of Normal No SWE reading/);
  t.mock.timers.reset();
  // Alta on the capture day: SWE on the pillow, but the station is too new for a 1991–2020 median.
  assert.match(snowSection(t, resort({ snow_report: snow({ pct_of_normal: null }) })), /— % of Normal No normal for this date/);
  t.mock.timers.reset();
  const out = snowSection(t, resort({ snow_report: snow({ pct_of_normal: 450 }) }));
  assert.match(out, /— % of Normal Outside 10–300%/);
  assert.doesNotMatch(out, /450%/);
});

test("a weather-model resort gets no percent tile, and nobody gets one off-season", (t) => {
  const model = snowSection(t, resort({ snotel_station_id: null, snow_report: snow(MODEL) }));
  assert.doesNotMatch(model, /% of Normal/);
  t.mock.timers.reset();
  // A stray percentage on a model report never reaches the page.
  assert.doesNotMatch(snowSection(t, resort({ snow_report: snow({ source: "open_meteo", pct_of_normal: 88 }) })), /88%|% of Normal/);
  t.mock.timers.reset();
  // South of the equator in December the tile is hidden, publishable or not.
  assert.doesNotMatch(snowSection(t, resort({ lat: -32.8, country: "CL", state: "Chile" })), /% of Normal/);
});
