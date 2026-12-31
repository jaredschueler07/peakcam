// Words PeakCam may use about a snow number (audit of 2026-12-09, issue 3).
//
// - "live" is for a webcam that passed a health check. No snow-report number
//   is live: a SNOTEL report is up to 12 h old and an Open-Meteo row is a
//   weather-model estimate.
// - An Open-Meteo row (snow_reports.source = 'open_meteo') carries a mark
//   wherever its number is printed: "Model" or "est." in compact UI
//   (components/ui/ModelBadge.tsx), "model estimate" in a sentence.
//
// The render tests pin the shared mark and the homepage ticker. The source
// scans fail when one of the named surfaces says "live" about snow again.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PastSeasonsTable } from "../components/history/PastSeasonsTable";
import { SeasonCurveChart } from "../components/history/SeasonCurveChart";
import { SeasonStatTiles } from "../components/history/SeasonStatTiles";
import { PowderTicker } from "../components/home/PowderTicker";
import { HubResortTable } from "../components/hubs/HubResortTable";
import { HubSummaryStrip } from "../components/hubs/HubSummaryStrip";
import MapBottomSheet from "../components/map/MapBottomSheet";
import MapPopupCard from "../components/map/MapPopupCard";
import { ConditionsHero } from "../components/resort/ConditionsHero";
import { NearbyResorts } from "../components/resort/NearbyResorts";
import { ModelBadge } from "../components/ui/ModelBadge";
import { buildIcsCalendar, powderEntries, stormWindowEvent } from "../lib/alerts/feeds";
import { buildShowcaseCards } from "../lib/home-showcase";
import type { HubSummary } from "../lib/hubs";
import { buildLeaderboard } from "../lib/leaderboards";
import { buildLlmsFull } from "../lib/public-api/llms-full";
import { buildOpenApiDocument } from "../lib/public-api/openapi";
import { buildMonthlyClimatology, buildResortHistory, buildSeasonStats } from "../lib/public-api/history";
import { historyMarkdown } from "../lib/public-api/markdown-page";
import type { PastSeasonPublic, SeasonStatsPublic } from "../lib/public-api/schema";
import { snowfallCoverage } from "../lib/season-stats";
import { addDays, deriveNewSnow, type DailyRow } from "../lib/snow-history";
import { MODEL_ESTIMATE_TITLE } from "../lib/snow-source";
import type { ResortWithData, SnowReportSource } from "../lib/types";

/** Markup with the tags and attributes removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim();
}

/** Source text without comments, so a comment may explain the rule it follows. */
function code(file: string): string {
  return readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
}

// ── ModelBadge ───────────────────────────────────────────────────────────────

test("ModelBadge prints Model, or est. when short, with the expansion in the markup", () => {
  const full = renderToStaticMarkup(createElement(ModelBadge, {}));
  assert.equal(visibleText(full), "Model (weather-model estimate)");
  assert.ok(full.includes(`title="${MODEL_ESTIMATE_TITLE}"`));
  assert.match(full, /<span class="sr-only"> \(weather-model estimate\)<\/span>/);
  assert.match(full, /text-bark/);

  const short = renderToStaticMarkup(createElement(ModelBadge, { short: true, tone: "cream", className: "ml-1.5" }));
  assert.equal(visibleText(short), "est. (weather-model estimate)");
  assert.match(short, /text-cream-50/);
  assert.match(short, /ml-1\.5/);
  assert.equal(MODEL_ESTIMATE_TITLE, "Weather-model estimate (no nearby station)");
});

// ── Homepage ticker ──────────────────────────────────────────────────────────

const TICKER_ROWS = [
  { slug: "alta", name: "Alta", snow24h: 12, modelEstimate: false },
  { slug: "shames-mountain", name: "Shames Mountain", snow24h: 10, modelEstimate: true },
];

test("the ticker says last 24 h, never live, and marks the model row", () => {
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows: TICKER_ROWS }));
  const text = visibleText(html);
  assert.match(text, /^Pow day · last 24 h /);
  assert.doesNotMatch(text, /\blive\b/i);
  assert.match(text, /Shames Mountain \+10″ est\. \(weather-model estimate\)/);
  // The station row has no mark: the next thing after its number is the separator.
  assert.match(text, /Alta \+12″ ·/);
  assert.doesNotMatch(html, /&quot;/, "inch mark is the double prime");
});

test("the ticker's second copy of the rows is hidden from screen readers", () => {
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows: TICKER_ROWS }));
  assert.equal(html.match(/Shames Mountain/g)?.length, 2);
  // The clone also drops out under Reduce Motion, where the row wraps instead of scrolling.
  assert.equal(html.match(/<div aria-hidden="true" class="flex items-center gap-2 shrink-0 motion-reduce:hidden">/g)?.length, TICKER_ROWS.length);
});

test("the ticker renders nothing without rows", () => {
  assert.equal(renderToStaticMarkup(createElement(PowderTicker, { rows: [] })), "");
});

// ── Surfaces that print a snow number: a model row carries the mark ──────────

const MARK = "Model (weather-model estimate)";

function resort(source: SnowReportSource, over: Record<string, unknown> = {}): ResortWithData {
  return {
    id: `id-${source}`,
    slug: source === "open_meteo" ? "shames-mountain" : "alta",
    name: source === "open_meteo" ? "Shames Mountain" : "Alta",
    state: source === "open_meteo" ? "BC" : "UT",
    country: source === "open_meteo" ? "CA" : "US",
    region: "Mountains",
    lat: 45,
    lng: -115,
    cond_rating: "good",
    cams: [],
    snow_report: { base_depth: 68, new_snow_24h: 10, new_snow_48h: 12, trails_open: null, trails_total: null, conditions: null, snowing_now: false, source, updated_at: "2026-12-09T06:45:00Z" },
    ...over,
  } as unknown as ResortWithData;
}

test("the map popup and the phone sheet say when the numbers are a model estimate", () => {
  const popup = (source: SnowReportSource) => visibleText(renderToStaticMarkup(createElement(MapPopupCard, { resort: resort(source) })));
  assert.match(popup("open_meteo"), new RegExp(`0 cams · Updated .* · ${MARK.replace(/[()]/g, "\\$&")} View resort`));
  assert.doesNotMatch(popup("snotel"), /Model/);

  const sheet = (r: ResortWithData) => visibleText(renderToStaticMarkup(createElement(MapBottomSheet, { resort: r, onClose() {}, onViewResort() {} })));
  assert.match(sheet(resort("open_meteo")), /Updated .* · Model estimate$/);
  assert.doesNotMatch(sheet(resort("snotel")), /Model/);
  assert.match(sheet(resort("snotel")), /Updated /);
  // An undated model row still says what it is.
  const undated = resort("open_meteo");
  (undated.snow_report as unknown as { updated_at: string | null }).updated_at = null;
  assert.match(sheet(undated), / Cams Model estimate$/);
});

test("map markers prefix a model number in the base-depth and 24 h modes, and the legend explains the prefix there", () => {
  // MapView and MapLegend load MapLibre and keep client state, so they cannot be
  // rendered here: the expression and the legend line are checked in the source.
  // lib/map-utils.test.ts covers the `modelEstimate` flag the expression reads.
  const mapView = code("components/map/MapView.tsx");
  assert.match(mapView, /"baseEstimated"\], MODEL_MARKER_PREFIX, ""\], \["get", "baseText"\]/);
  for (const metric of ["snow24h"]) {
    assert.ok(
      mapView.includes(`["concat", ["case", ["get", "modelEstimate"], MODEL_MARKER_PREFIX, ""], ["to-string", ["get", "${metric}"]], '"'],`),
      `the ${metric} marker prints a model number bare`,
    );
  }
  // The verdict mode prints the Snow Score, or the rating word for a resort without one, with no prefix.
  assert.match(mapView, /case "headline":\s*return \["case", \["!=", \["get", "snowScore"\], null\], \["to-string", \["get", "snowScore"\]\], \["get", "headlineRating"\]\];/);
  assert.equal(mapView.match(/modelEstimate|baseEstimated/g)?.length, 2);

  const legend = code("components/map/MapLegend.tsx");
  const ramp = legend.slice(legend.indexOf("{seq ? ("), legend.indexOf(") : ("));
  assert.ok(ramp.length > 0 && legend.indexOf(") : (") > legend.indexOf("{seq ? ("), "MapLegend's two branches moved: update this test");
  assert.match(ramp, /\{MODEL_MARKER_PREFIX\} model estimate/);
  assert.equal(legend.match(/MODEL_MARKER_PREFIX/g)?.length, 2, "imported, and used in the ramp legend only");
});

test("the resort hero's new-snow stat says model est. for a model row only", () => {
  const hero = (newSnowEstimated?: boolean) => visibleText(renderToStaticMarkup(createElement(ConditionsHero, { newSnow24h: 10, newSnowEstimated })));
  assert.match(hero(true), / New snow · model est\. — mph/);
  assert.match(hero(false), / New snow — mph/);
  assert.match(hero(), / New snow — mph/);
});

test("the hero's model eyebrow stays centred under its number when it wraps", () => {
  // "New snow · model est." is wider than the ~102px cell of the two-column
  // phone layout at 320px; without text-center its second line hangs left.
  const html = renderToStaticMarkup(createElement(ConditionsHero, { newSnow24h: 10, newSnowEstimated: true }));
  const eyebrow = html.match(/<span class="([^"]*)"[^>]*>New snow · model est\.<\/span>/);
  assert.ok(eyebrow, "the new-snow eyebrow moved: update this test");
  assert.ok(eyebrow[1].split(/\s+/).includes("text-center"), `eyebrow is not centred: ${eyebrow[1]}`);
});

test("the hub summary marks a model leader and is not called a live summary", () => {
  const summary: HubSummary = {
    count: 2,
    deepestBase: { slug: "alta", name: "Alta", value: 80, source: "snotel" },
    mostNewSnow24h: { slug: "shames-mountain", name: "Shames Mountain", value: 10, source: "open_meteo" },
    bestRating: "good",
    newestReportAt: null,
  };
  const html = renderToStaticMarkup(createElement(HubSummaryStrip, { summary, syncLabel: "Last data sync", offSeason: false }));
  assert.match(html, /<dl[^>]* aria-label="Summary">/);
  assert.doesNotMatch(html, /Live summary/);
  const text = visibleText(html);
  assert.match(text, new RegExp(`Most new snow · 24h 10″ ${MARK.replace(/[()]/g, "\\$&")} Shames Mountain`));
  assert.match(text, /Deepest base 80″ Station \(SNOTEL station snow depth\) Alta/);
});

test("the hub table marks a model row beside the resort name", () => {
  const html = renderToStaticMarkup(
    createElement(HubResortTable, {
      resorts: [resort("snotel"), resort("open_meteo")],
      placeColumn: "region",
      linkedRegionSlugs: new Set<string>(),
      now: new Date(2026, 11, 9, 12),
    }),
  );
  const firstCells = [...html.matchAll(/<tr\b[^>]*><td\b[^>]*>([\s\S]*?)<\/td>/g)].map((m) => visibleText(m[1]));
  assert.deepEqual(firstCells, ["Alta Mountains", `Shames Mountain ${MARK} Mountains`]);
});

test("a nearby-resort card marks model numbers", () => {
  const card = (modelEstimate?: true) =>
    visibleText(
      renderToStaticMarkup(
        createElement(NearbyResorts, {
          resortName: "Alta",
          resortSlug: "alta",
          resorts: [{ slug: "shames-mountain", name: "Shames Mountain", miles: 12, baseDepth: 68, newSnow24h: 10, camCount: 2, rating: "good", ...(modelEstimate ? { modelEstimate } : {}) }],
          stateHub: null,
          regionHub: null,
          offSeason: false,
        }),
      ),
    );
  assert.match(card(true), new RegExp(`Conditions: Good ${MARK.replace(/[()]/g, "\\$&")} Live cams`));
  assert.doesNotMatch(card(), /Model/);
});

// ── "Measured" and "sensor" are said of a station (snotel) row only ──────────

test("the history page counts model days as model data, station days as measured", () => {
  const stats = (source: "snotel" | "open_meteo") =>
    ({
      source,
      season: { key: 2027, label: "2026–27", startDate: "2026-10-01" },
      seasonToDateIn: 120,
      daysMeasured: 70,
      snowDays: 22,
      powderDays: 3,
      powderDayThresholdIn: 8,
      currentBaseIn: 40,
      deepestBase: null,
      percentOfNormal: { thirtyYear: null, recentDecade: null, normalToDateIn: null, recentNormalToDateIn: null, normalYears: null, recentYears: null, baselineNote: null },
      lastYear: null,
      trend: { last7In: 4, prior7In: 2, direction: "rising" },
    }) as unknown as SeasonStatsPublic;
  const tiles = (source: "snotel" | "open_meteo") => visibleText(renderToStaticMarkup(createElement(SeasonStatTiles, { stats: stats(source) })));
  assert.match(tiles("open_meteo"), /70 days of model data · 22 snow days/);
  assert.doesNotMatch(tiles("open_meteo"), /measured/i);
  assert.match(tiles("snotel"), /70 days measured · 22 snow days/);

  const season = { season: { key: 2026, label: "2025–26", startDate: "2025-10-01" }, daysMeasured: 180, totalIn: 300, percentOfNormal: null, snowDays: 60, powderDays: 9, maxStorm: null, deepestBase: null, enso: null, weeklyCumulativeIn: [] } as unknown as PastSeasonPublic;
  const table = (modelEstimated?: boolean) => visibleText(renderToStaticMarkup(createElement(PastSeasonsTable, { seasons: [season], threshold: 8, showEnso: false, modelEstimated })));
  assert.match(table(true), /2025–26 180 days of model data/);
  assert.match(table(false), /2025–26 180 days measured/);
  assert.match(table(), /2025–26 180 days measured/);
  assert.match(code("app/resorts/[slug]/history/page.tsx"), /history\.source === "snotel" \? "Measured snowfall" : history\.source === "open_meteo" \? "Model-estimated snowfall" : "Snowfall"/);
});

test("the season curve's legend and its text alternative say model estimate for a model resort", () => {
  const season = { key: 2027, label: "2026–27", startDate: "2026-10-01" };
  const points = [
    { date: "2026-12-08", dayOfSeason: 69, cumulativeIn: 110, snowDepthIn: 38 },
    { date: "2026-12-09", dayOfSeason: 70, cumulativeIn: 120, snowDepthIn: 40 },
  ];
  const chart = (source: "snotel" | "open_meteo" | null) =>
    renderToStaticMarkup(createElement(SeasonCurveChart, { season, points, band: [], normalYears: null, recentYears: null, source }));

  const model = chart("open_meteo");
  assert.match(model, /<\/span> 2026–27 model estimate<\/span>/);
  assert.match(model, /<desc id="season-curve-desc">Cumulative model-estimated snowfall for 2026–27: 120 inches by 2026-12-09\.<\/desc>/);
  assert.match(model, /<p class="sr-only">Cumulative model-estimated snowfall for 2026–27: 120 inches by 2026-12-09\.<\/p>/);
  assert.doesNotMatch(model, /measured/i);

  // A station curve keeps its wording.
  const station = chart("snotel");
  assert.match(station, /<\/span> 2026–27 measured<\/span>/);
  assert.match(station, /<desc id="season-curve-desc">Cumulative measured snowfall for 2026–27: 120 inches by 2026-12-09\.<\/desc>/);
  assert.doesNotMatch(station, /model/i);

  // No daily record (source null): neither word.
  const none = chart(null);
  assert.match(none, /<\/span> 2026–27 snowfall<\/span>/);
  assert.match(none, /<desc id="season-curve-desc">Cumulative snowfall for 2026–27: 120 inches by 2026-12-09\.<\/desc>/);
  assert.doesNotMatch(none, /measured|model/i);
  // The page hands the chart the document's own three-valued source.
  assert.match(code("app/resorts/[slug]/history/page.tsx"), /<SeasonCurveChart [^>]*source=\{history\.source\}/);
});

test("the history markdown alternate does not call model days measured", () => {
  const now = new Date("2027-01-12T15:00:00Z");
  const rows: DailyRow[] = deriveNewSnow(
    Array.from({ length: 104 }, (_, i) => ({ date: addDays("2026-10-01", i), snowDepthIn: Math.floor((i + 1) / 3) * 2, sweIn: null, newSnowIn: null, qcFlag: "valid" as const })),
  );
  const data = { rows, normals: [], monthly: [] };
  const coverage = snowfallCoverage(rows, "2026-10-01", "2027-01-12");
  const markdown = (r: ResortWithData) =>
    historyMarkdown(buildResortHistory(r, data, { now }), buildSeasonStats(r, data, { now }), buildMonthlyClimatology(r, data, { now }), coverage);
  const base = { ...resort("snotel"), lat: 54.5, is_active: true, snotel_station_id: "1041:CO:SNTL" } as ResortWithData;

  const model = markdown({ ...base, ...resort("open_meteo"), lat: 54.5, snotel_station_id: null } as ResortWithData);
  assert.match(model, /^Source: Open-Meteo weather-model daily estimates/m);
  assert.match(model, /^- Snow since 2026-10-01: \d+ in \(104 days of model data, \d+ snow days, /m);
  assert.match(model, /^\| Date \| Day \| Model estimate so far \| 30-winter mean \|/m);
  assert.doesNotMatch(model, /measured/i);

  const station = markdown(base);
  assert.match(station, /^Source: NRCS SNOTEL station /m);
  assert.match(station, /^- Snow since 2026-10-01: \d+ in \(104 days measured, \d+ snow days, /m);
  assert.match(station, /^\| Date \| Day \| Measured so far \| 30-winter mean \|/m);
});

test("a resort with no station and no daily rows yet is called neither measured nor a model estimate on the history surface", () => {
  // history.source is null here, not "open_meteo": the snow report is a model
  // row, but the daily archive has nothing for the resort yet. Calendar
  // placeholders must never turn into a chart of zero snowfall.
  const now = new Date("2026-12-09T18:00:00Z");
  const data = { rows: [], normals: [], monthly: [] };
  const r = { ...resort("open_meteo"), lat: 54.5, is_active: true, snotel_station_id: null } as ResortWithData;
  const history = buildResortHistory(r, data, { now });
  const stats = buildSeasonStats(r, data, { now });
  assert.equal(history.source, null);
  assert.equal(stats.source, null);
  assert.equal(history.curve.points.length, 70);

  const chart = renderToStaticMarkup(
    createElement(SeasonCurveChart, { season: history.season, points: history.curve.points, band: history.curve.band, normalYears: history.curve.normalYears, recentYears: history.curve.recentYears, source: history.source }),
  );
  assert.equal(chart, "");

  const tiles = visibleText(renderToStaticMarkup(createElement(SeasonStatTiles, { stats })));
  assert.equal(tiles, "");

  const markdown = historyMarkdown(history, stats, buildMonthlyClimatology(r, data, { now }), snowfallCoverage([], history.season.startDate, "2026-12-09"));
  assert.match(markdown, /^No daily record yet\.$/m);
  assert.match(markdown, /once daily snowfall is available/);
  assert.doesNotMatch(markdown, /Snow since|Snowfall so far|Trend: steady|0 powder days/);
  assert.doesNotMatch(markdown, /measured|station day|model/i);
});

test("station history distinguishes a missing total, a depth-only reading and a recorded zero", () => {
  const now = new Date("2026-12-09T18:00:00Z");
  const station = resort("snotel", { snotel_station_id: "uncatalogued" });
  const row = (date: string, newSnowIn: number | null): DailyRow => ({ date, snowDepthIn: 0, newSnowIn, sweIn: null, qcFlag: "valid" });
  const render = (rows: DailyRow[]) => {
    const data = { rows, normals: [], monthly: [] };
    const history = buildResortHistory(station, data, { now });
    const stats = buildSeasonStats(station, data, { now });
    const coverage = snowfallCoverage(rows, history.season.startDate, "2026-12-09");
    const points = history.curve.points.filter((p) => coverage.dates.has(p.date));
    const chart = renderToStaticMarkup(createElement(SeasonCurveChart, { ...history.curve, points, season: history.season, source: history.source }));
    const tiles = visibleText(renderToStaticMarkup(createElement(SeasonStatTiles, { stats, coverage })));
    const markdown = historyMarkdown(history, stats, buildMonthlyClimatology(station, data, { now }), coverage);
    return { chart, tiles, markdown, stats };
  };

  const empty = render([]);
  assert.equal(empty.chart + empty.tiles, "");
  assert.doesNotMatch(empty.markdown, /measured|Trend:|Measured so far|Snow since/i);
  const sparse = render([row("2025-12-10", 5), row("2026-12-05", null), row("2026-12-10", 10)]);
  assert.equal(sparse.chart + sparse.tiles, "");
  assert.match(sparse.markdown, /Base on 2026-12-05: 0 in/);
  assert.match(sparse.markdown, /2025-26 \| 5 in/, "available past seasons are preserved");
  assert.doesNotMatch(sparse.markdown, /0 powder days|Trend:|Measured so far|Snow since/);
  const zero = render([row("2025-12-10", 5), row("2026-12-05", 0), row("2026-12-09", null)]);
  assert.equal(zero.stats.lastYear, null, "last year's records start after the comparison date");
  assert.match(zero.chart, /0 inches by 2026-12-05/);
  assert.match(zero.stats.sentence, /^Through Dec 5,/, "a later depth reading cannot advance the snowfall date");
  assert.match(zero.tiles, /Snow since Oct 1 0 in\./);
  assert.match(zero.tiles, /1 of 7 days on file/);
  assert.doesNotMatch(zero.tiles + zero.markdown, /steady/);
  assert.match(zero.markdown, /2026-12-05 \| \d+ \| 0 in/);
  const full = render(Array.from({ length: 14 }, (_, i) => row(addDays("2026-12-09", -i), 0)));
  assert.match(full.tiles, /Last 7 days 0 in\. steady/);
  assert.match(full.markdown, /Trend: steady/);
});

test("pages that cover model resorts too do not promise measured or sensor data in their body copy", () => {
  assert.doesNotMatch(code("components/resort/ResortDetailPage.tsx"), /first SNOTEL sync/);
  assert.doesNotMatch(code("app/alerts/page.tsx"), /observed snowfall/);
  assert.match(code("app/alerts/page.tsx"), /measured by NRCS SNOTEL sensors, or estimated by a weather model/);
  assert.doesNotMatch(code("app/ask/route.ts"), /measured snow/);
  assert.doesNotMatch(code("app/passes/page.tsx"), /Five passes · measured|what the station measures today/);
  assert.doesNotMatch(code("app/snow-report/leaderboards/page.tsx"), /Five boards · measured/);
});

// ── The snow report is the latest report, not a live one ────────────────────

test("feeds, the homepage card, the boards and the API guide do not call the snow report live", () => {
  // Forecast entries in the Atom feed and the calendar: "live" stays with the cams only.
  const alta = { slug: "alta", name: "Alta Ski Area" };
  const [forecast] = powderEntries(alta, [], [{ new_snow_inches: 13, alert_date: "2026-12-02", storm_start_date: "2026-12-03", sent_at: "2026-12-02T13:00:05.000Z" }]);
  assert.equal(forecast.kind, "forecast");
  assert.match(forecast.summary, / Forecasts change; check the latest snow report: https:\/\/www\.peakcam\.io\/resorts\/alta$/);
  const ics = buildIcsCalendar({ name: "PeakCam powder", events: [stormWindowEvent(alta, { stormStartDate: "2026-12-03", forecastDays: 3, snowInches: 13 }, "2026-12-01T13:00:00.000Z")] });
  const unfolded = ics.replace(/\r\n /g, "");
  assert.match(unfolded, /Forecasts change\\; check the latest snow report and live cams: https:\/\/www\.peakcam\.io\/resorts\/alta\r\n/);
  for (const text of [forecast.summary, unfolded]) assert.doesNotMatch(text, /live report/i);

  // Homepage feature card for the map.
  const map = buildShowcaseCards(null).find((card) => card.id === "map")!;
  assert.equal(map.body, "All the resorts PeakCam tracks on one map, each with its latest snow numbers, and weather radar on top.");

  // A season board that cannot be read points at the snow report, not a "live" one.
  const board = buildLeaderboard("season-snowfall", [], null, new Date("2026-12-09T18:00:00Z"));
  assert.equal(board.sentence.text, "Season totals are not available right now; the snow report still has today's numbers.");

  // The agent guide's summary line and the OpenAPI summary.
  const llms = buildLlmsFull();
  assert.match(llms, /^> Ski-resort snow reports, SNOTEL measurements, webcams, forecasts, /m);
  assert.doesNotMatch(llms, /^> Live /m);
  const info = buildOpenApiDocument().info as { summary: string };
  assert.equal(info.summary, "Ski-resort snow conditions and webcams with per-field provenance.");
});

test("page body copy links the snow report without calling it live, and the footer says snow data", () => {
  // Scoped to these phrases: titles, meta descriptions and Open Graph text keep
  // their wording (marketing copy, the owner's call), and "live" stays on cams.
  for (const file of ["components/snow-report/LeaderboardPage.tsx", "app/opening-dates/page.tsx", "app/ski-cams/page.tsx", "app/snow-report/percent-of-normal/page.tsx", "lib/leaderboards.ts"]) {
    assert.doesNotMatch(code(file), /live snow report/i, `${file} calls the snow report live`);
  }
  assert.match(code("components/snow-report/LeaderboardPage.tsx"), /the snow report still has today's numbers\./);
  for (const file of ["components/snow-report/LeaderboardPage.tsx", "app/snow-report/percent-of-normal/page.tsx"]) {
    assert.match(code(file), /<Link\s+href="\/snow-report"[^>]*>\s*Snow report\s*<\/Link>/, `${file} lost its Snow report link`);
  }
  for (const file of ["components/snow-report/LeaderboardPage.tsx", "app/opening-dates/page.tsx", "app/ski-cams/page.tsx", "app/snow-report/percent-of-normal/page.tsx"]) {
    assert.match(code(file), /<Link\s+href="\/snow-report"[^>]*>\s*snow report\s*<\/Link>/, `${file} lost its snow report link`);
  }

  const mapPage = code("app/map/page.tsx");
  assert.match(mapPage, /<h1 className="sr-only">Ski Resort Map — Snow Conditions &amp; Webcams<\/h1>/);

  const footer = code("components/home/PeakFooter.tsx");
  assert.match(footer, /PeakCam · Snow data synced every 6 h · pages refresh hourly/);
  assert.doesNotMatch(footer, /Sensor data/);
});

// ── Source scans ─────────────────────────────────────────────────────────────

test("the ticker and the Pow Day banner never say live", () => {
  assert.doesNotMatch(code("components/home/PowderTicker.tsx"), /\blive\b/i);

  const browse = code("components/browse/BrowsePage.tsx");
  const start = browse.indexOf("function PowderAlert(");
  assert.ok(start > 0, "PowderAlert moved: update this test");
  const banner = browse.slice(start, browse.indexOf("\n}\n", start));
  assert.match(banner, /Pow Day/);
  assert.match(banner, /modelEstimate && /, "the banner marks a model row");
  assert.doesNotMatch(banner, /\blive\b/i);
  // The banner takes the server's rows; it must not filter the resorts itself again.
  assert.doesNotMatch(banner, /new_snow_24h/);
});

test("the resort grid is not called real-time", () => {
  assert.doesNotMatch(code("components/browse/BrowsePage.tsx"), /real-time/i);
});

test("compare names each resort's snow source, and llms.txt keeps live for webcams", () => {
  const compare = code("components/compare/ComparePage.tsx");
  assert.match(compare, /label: "24H \/ 48H SNOW SOURCE"/);
  assert.match(compare, /sourceLabel\(r\.snow_report\.source\)/);

  // The "Add a resort…" list prints a base depth too: a model row carries the mark there as well.
  const pickerStart = compare.indexOf("function ResortPicker(");
  const pickerEnd = compare.indexOf("function ResortColumnHeader(");
  assert.ok(pickerStart > 0 && pickerEnd > pickerStart, "ResortPicker moved: update this test");
  const picker = compare.slice(pickerStart, pickerEnd);
  assert.match(picker, /resortDepthDisplay\(resort\.snow_report, depthNow\)/);
  assert.match(picker, /\{depth\.formatted\}/);
  assert.match(picker, /depth\.isEstimated && [^\n]*<ModelBadge short /, "the picker prints a model base depth bare");

  const llms = code("app/llms.txt/route.ts");
  assert.doesNotMatch(llms, /live snow|live\s+summary|measured numbers/i);
  assert.match(code("lib/llms-txt.ts"), /\(model est\.\)/);
  assert.doesNotMatch(code("app/ski-cams/page.tsx"), /live summary/i);
});

test("the dashboard widget and the resort JSON-LD carry the model mark", () => {
  assert.match(code("components/dashboard/DashboardWidget.tsx"), /isModelEstimate\(snow\?\.source\) && <ModelBadge/);
  // Client components that cannot be rendered here: the mark is in the source.
  assert.match(code("components/home/SnowCams.tsx"), /isModelEstimate\(snow\?\.source\) && /);
  assert.match(code("components/hubs/HubLineup.tsx"), /option\.modelEstimate && /);
  assert.match(code("app/ski-cams/[hub]/page.tsx"), /isModelEstimate\(r\.snow_report!\.source\) && /);
  const page = code("app/resorts/[slug]/page.tsx");
  assert.match(page, /isModelEstimate\(snow\.source\) \? " \(weather-model estimate\)" : ""/);
  assert.match(page, /name: snowMeta\.label/);
  for (const name of ["New Snow (24h)", "New Snow (48h)"]) {
    assert.ok(page.includes(`name: \`${name}\${est}\``), `${name} takes the estimate suffix`);
  }
});

test("the resort share card names the snow source and never says live or real-time about snow", () => {
  const card = code("app/resorts/[slug]/opengraph-image.tsx");
  assert.doesNotMatch(card, /real-time/i);
  // No standalone LIVE text node (the old status light beside BASE and NEW 24H).
  assert.doesNotMatch(card, /^\s*LIVE\s*$/m);
  // The only "live" left is the cams badge of the no-resort fallback card.
  assert.deepEqual(card.match(/\blive\b[^"`<]*/gi), ["LIVE CAMS"]);
  assert.match(card, /webcam\$\{resort\.cams\.length !== 1 \? "s" : ""\}\$\{snowSource\}/);
  for (const text of ["SNOTEL station snow report", "Weather-model snow estimate", " · as of ${reportedAt}", "`BASE${est}`", "`NEW 24H${est}`"]) {
    assert.ok(card.includes(text), `share card is missing ${text}`);
  }
  assert.match(card, /isModelEstimate\(snow\?\.source\) \? " · EST\." : ""/);
});
