// Regression tests for compact snow base-depth display (Task 1b).
//
// - Modeled zero (`source: "open_meteo"`, `base_depth: 0`) must never display
//   as `0″` or coerce `null` back to `0`.
// - Real measured zero (`source: "snotel"`, `base_depth: 0`) is preserved.
// - Compact base-depth figures identify their origin as "Station" / "Est." /
//   "Base" with accessible tooltips (`title`) and screen-reader notes.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { renderWithRouter } from "./helpers/render-with-router";
import { depthDisplay, STATION_DEPTH_TITLE, visibleBaseDepth } from "../lib/depth-display";
import { visibleBaseDepth as publicVisibleBaseDepth } from "../lib/depth/public";
import { MODEL_ESTIMATE_TITLE } from "../lib/snow-source";
import { BrowsePage, FeaturedRow } from "../components/browse/BrowsePage";
import { SummitResortCard } from "../components/browse/SummitResortCard";
import { ComparePage } from "../components/compare/ComparePage";
import { DashboardWidget } from "../components/dashboard/DashboardWidget";
import { HubResortTable } from "../components/hubs/HubResortTable";
import { HubSummaryStrip } from "../components/hubs/HubSummaryStrip";
import MapBottomSheet from "../components/map/MapBottomSheet";
import MapPopupCard from "../components/map/MapPopupCard";
import { NearbyResorts } from "../components/resort/NearbyResorts";
import type { HubSummary } from "../lib/hubs";
import type { ResortWithData, SnowReport, SnowReportSource, WidgetConfig } from "../lib/types";

process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

const visibleText = (html: string) =>
  html
    .replace(/<[^>]*(?:>|$)/g, " ")
    .replace(/&#x27;/g, "'")
    .replace(/&amp;/g, "&")
    .replace(/\s+/g, " ")
    .trim();

const code = (file: string) =>
  readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");

function snow(source: SnowReportSource, base_depth: number | null, over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: `snow-${source}`,
    resort_id: `id-${source}`,
    base_depth,
    new_snow_24h: 2,
    new_snow_48h: 4,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: null,
    source,
    updated_at: "2026-12-09T12:00:00Z",
    swe_in: null,
    pct_of_normal: null,
    trend_7d: null,
    outlook: null,
    auto_cond_rating: "fair",
    snowing_now: false,
    ...over,
  };
}

function resort(slug: string, report: SnowReport | null, over: Partial<ResortWithData> = {}): ResortWithData {
  const cam = (n: number) => ({
    id: `${slug}-cam-${n}`,
    resort_id: `id-${slug}`,
    name: `Cam ${n}`,
    elevation: null,
    embed_type: "image" as const,
    embed_url: `https://cams.example/${slug}-${n}.jpg`,
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: "2026-12-09T12:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
  });
  return {
    id: `id-${slug}`,
    slug,
    name: slug.charAt(0).toUpperCase() + slug.slice(1),
    state: "UT",
    country: "US",
    region: "Wasatch",
    lat: 40.59,
    lng: -111.64,
    website_url: null,
    cam_page_url: null,
    cond_rating: "fair",
    snotel_station_id: report?.source === "snotel" ? "766:UT:SNTL" : null,
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2026-01-01T00:00:00Z",
    cams: [cam(1), cam(2)],
    snow_report: report,
    ...over,
  };
}

function withDecember<T>(t: TestContext, fn: () => T): T {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  try {
    return fn();
  } finally {
    t.mock.timers.reset();
  }
}

// ── Shared helper: lib/depth-display.ts ──────────────────────────────────────

test("visibleBaseDepth nulls modeled zero, keeps station/non-model zero, and never coerces null", () => {
  assert.equal(visibleBaseDepth, publicVisibleBaseDepth);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: 0 }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: -2 }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: 18 }), 18);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: 0 }), 0);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: 36 }), 36);
  assert.equal(visibleBaseDepth({ source: "manual", base_depth: 0 }), 0);
  assert.equal(visibleBaseDepth({ source: "resort", base_depth: 12 }), 12);
  assert.equal(visibleBaseDepth({ source: "pipeline", base_depth: 20 }), 20);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: null }), null);
  assert.equal(visibleBaseDepth({ source: "open_meteo", base_depth: null }), null);
  assert.equal(visibleBaseDepth({ source: "snotel", base_depth: Number.NaN }), null);
  assert.equal(visibleBaseDepth(null), null);
  assert.equal(visibleBaseDepth(undefined), null);
});

test("depthDisplay returns Station / Est. / Base labels with accessible titles and sr-only notes", () => {
  assert.deepEqual(depthDisplay(36, "snotel"), {
    value: 36,
    formatted: "36″",
    label: "Station",
    title: STATION_DEPTH_TITLE,
    srNote: " (SNOTEL station snow depth)",
    isEstimated: false,
    isStation: true,
  });
  assert.deepEqual(depthDisplay(0, "snotel"), {
    value: 0,
    formatted: "0″",
    label: "Station",
    title: STATION_DEPTH_TITLE,
    srNote: " (SNOTEL station snow depth)",
    isEstimated: false,
    isStation: true,
  });
  assert.deepEqual(depthDisplay(24, "open_meteo"), {
    value: 24,
    formatted: "24″",
    label: "Est.",
    title: MODEL_ESTIMATE_TITLE,
    srNote: " (weather-model estimate)",
    isEstimated: true,
    isStation: false,
  });
  assert.deepEqual(depthDisplay(0, "open_meteo"), {
    value: null,
    formatted: "—",
    label: "Base",
    title: undefined,
    srNote: undefined,
    isEstimated: false,
    isStation: false,
  });
  assert.deepEqual(depthDisplay(null, "snotel"), {
    value: null,
    formatted: "—",
    label: "Base",
    title: undefined,
    srNote: undefined,
    isEstimated: false,
    isStation: false,
  });
  assert.equal(depthDisplay(15, "manual").label, "Base");
  assert.equal(depthDisplay(15, "manual").title, "Resort-reported base depth");
  assert.equal(depthDisplay(15, "resort").label, "Base");
  assert.equal(depthDisplay(15, "pipeline").label, "Base");
  assert.equal(depthDisplay(15, "pipeline").title, "PeakCam blended base depth");
  assert.equal(depthDisplay(15, null).label, "Base");
  assert.equal(depthDisplay(15, null).title, undefined);
});

// ── SummitResortCard & FeaturedRow ───────────────────────────────────────────

test("SummitResortCard labels base depth per origin, preserves station zero, and hides modeled zero", (t) => {
  const renderCard = (report: SnowReport | null) =>
    withDecember(t, () => renderWithRouter(createElement(SummitResortCard, { resort: resort("alta", report) })));

  const snotel = renderCard(snow("snotel", 36));
  assert.match(visibleText(snotel), /36″ Station \(SNOTEL station snow depth\)/);
  assert.ok(snotel.includes(`title="${STATION_DEPTH_TITLE}"`));

  const stationZero = renderCard(snow("snotel", 0));
  assert.match(visibleText(stationZero), /0″ Station \(SNOTEL station snow depth\)/);

  const model = renderCard(snow("open_meteo", 28));
  assert.match(visibleText(model), /28″ Est\. \(weather-model estimate\)/);
  assert.ok(model.includes(`title="${MODEL_ESTIMATE_TITLE}"`));

  const modelZero = renderCard(snow("open_meteo", 0));
  assert.match(visibleText(modelZero), /— Base \(depth unavailable\) 2″ 24H/);
  assert.doesNotMatch(visibleText(modelZero), /0″ Base|0″ Est/);

  const manual = renderCard(snow("manual", 18));
  assert.match(visibleText(manual), /18″ Base \(resort-reported base depth\)/);

  const missing = renderCard(null);
  assert.match(visibleText(missing), /— Base \(depth unavailable\) — 24H/);

  const source = code("components/browse/SummitResortCard.tsx");
  assert.doesNotMatch(source, /snow\?\.base_depth\s*\?\?\s*0/);
});

test("FeaturedRow labels base depth per origin and suppresses modeled zero", (t) => {
  const html = withDecember(t, () =>
    renderToStaticMarkup(
      createElement(FeaturedRow, {
        resorts: [
          resort("alta", snow("snotel", 0), { cond_rating: "good" }),
          resort("modelpos", snow("open_meteo", 42), { cond_rating: "good" }),
          resort("modelzero", snow("open_meteo", 0), { cond_rating: "good" }),
        ],
        scores: null,
      }),
    ),
  );
  const text = visibleText(html);
  assert.match(text, /Alta .* 0″ Station \(SNOTEL station snow depth\)/);
  assert.match(text, /Modelpos .* 42″ Est\. \(weather-model estimate\)/);
  assert.match(text, /Modelzero .* — Base \(depth unavailable\) 2″ 24h/);
  assert.doesNotMatch(text, /Modelzero .* 0″/);
});

test("BrowsePage sorts by the depth displayed on the card and keeps missing readings last", () => {
  const source = code("components/browse/BrowsePage.tsx");
  assert.match(source, /resortDepthDisplay\(r\.snow_report, depthNow\)\.value\s*\?\?\s*-1/);
  assert.match(source, /inches\.get\(b\.id\)! - inches\.get\(a\.id\)!/);
});

// ── MapPopupCard, MapBottomSheet & MapView ───────────────────────────────────

test("MapPopupCard and MapBottomSheet label origin, preserve station zero, and hide modeled zero", (t) => {
  const surfaces = [
    (report: SnowReport | null) =>
      withDecember(t, () => renderToStaticMarkup(createElement(MapPopupCard, { resort: resort("alta", report) }))),
    (report: SnowReport | null) =>
      withDecember(t, () =>
        renderToStaticMarkup(createElement(MapBottomSheet, { resort: resort("alta", report), onClose() {}, onViewResort() {} })),
      ),
  ];

  for (const render of surfaces) {
    const snotel = render(snow("snotel", 36));
    assert.match(visibleText(snotel), /36″ Station \(SNOTEL station snow depth\)/);
    assert.ok(snotel.includes(`title="${STATION_DEPTH_TITLE}"`));

    const stationZero = render(snow("snotel", 0));
    assert.match(visibleText(stationZero), /0″ Station \(SNOTEL station snow depth\)/);

    const model = render(snow("open_meteo", 30));
    assert.match(visibleText(model), /30″ Est\. \(weather-model estimate\)/);
    assert.ok(model.includes(`title="${MODEL_ESTIMATE_TITLE}"`));

    const modelZero = render(snow("open_meteo", 0));
    assert.match(visibleText(modelZero), /— Base \(depth unavailable\) 2″ 24h/);
    assert.doesNotMatch(visibleText(modelZero), /0″ Base|0″ Est/);

    const manual = render(snow("manual", 22));
    assert.match(visibleText(manual), /22″ Base \(resort-reported base depth\)/);

    const missing = render(null);
    assert.match(visibleText(missing), /— Base \(depth unavailable\) — 24h/);
  }
});

test("MapView delegates GeoJSON baseDepth normalization to resortsToGeoJSON without shadowing React Map", () => {
  const mapUtils = code("lib/map-utils.ts");
  assert.match(mapUtils, /baseDepth:\s*depth\.value/);
  const mapView = code("components/map/MapView.tsx");
  assert.doesNotMatch(mapView, /visibleBaseDepth/);
  assert.doesNotMatch(mapView, /\bnew Map\s*\(/);
  assert.match(mapView, /resortsToGeoJSON\(resorts, depthNow, headlineScores\)/);
  assert.equal(mapView.match(/modelEstimate|baseEstimated/g)?.length, 2);
});

// ── ComparePage ──────────────────────────────────────────────────────────────

test("ComparePage BASE DEPTH row labels origin, preserves station zero, and hides modeled zero", (t) => {
  const resorts = [
    resort("alta", snow("snotel", 0)),
    resort("modelpos", snow("open_meteo", 50)),
    resort("modelzero", snow("open_meteo", 0)),
    resort("manual", snow("manual", 24)),
  ];
  const html = withDecember(t, () =>
    renderWithRouter(createElement(ComparePage, { allResorts: resorts, initialResorts: resorts })),
  );
  const text = visibleText(html);
  assert.match(text, /0″ Station \(SNOTEL station snow depth\)/);
  assert.match(text, /50″ ▲ Est\. \(weather-model estimate\)/);
  assert.match(text, /24″ Base \(resort-reported base depth\)/);
  assert.doesNotMatch(text, /BASE DEPTH[^S]*0″ Est/);
  assert.match(html, /title="SNOTEL station snow depth \(single-point sensor reading\)"/);
  assert.match(html, /title="Weather-model estimate \(no nearby station\)"/);

  // ResortPicker hides modeled zero and labels origin while keeping snow-wording contract.
  const compareSrc = code("components/compare/ComparePage.tsx");
  const picker = compareSrc.slice(compareSrc.indexOf("function ResortPicker("), compareSrc.indexOf("function ResortColumnHeader("));
  assert.match(picker, /resortDepthDisplay\(/);
  assert.match(picker, /depth\.value != null/);
});

// ── HubResortTable, HubSummaryStrip & HubLineup ──────────────────────────────

test("HubResortTable labels base depth per origin, preserves station zero, and hides modeled zero", () => {
  const html = renderToStaticMarkup(
    createElement(HubResortTable, {
      resorts: [
        resort("alta", snow("snotel", 40)),
        resort("bare", snow("snotel", 0)),
        resort("modelpos", snow("open_meteo", 34)),
        resort("modelzero", snow("open_meteo", 0), { cond_rating: "poor" }),
        resort("manual", snow("manual", 18)),
        resort("empty", null),
      ],
      placeColumn: "region",
      linkedRegionSlugs: new Set<string>(),
      now: new Date(DECEMBER),
    }),
  );
  const text = visibleText(html);
  assert.match(text, /40″ Station \(SNOTEL station snow depth\)/);
  assert.match(text, /0″ Station \(SNOTEL station snow depth\)/);
  assert.match(text, /34″ Est\. \(weather-model estimate\)/);
  assert.match(text, /18″ Base \(resort-reported base depth\)/);
  assert.doesNotMatch(text, /Modelzero .* 0″/);
  assert.doesNotMatch(text, /Modelzero .* Est\. 2″/);
  // Unnormalized modeled zero should not show a conditions rating built from 0″.
  const modelZeroRow = html.match(/<tr[^>]*>[\s\S]*?Modelzero[\s\S]*?<\/tr>/)?.[0] ?? "";
  assert.match(modelZeroRow, /aria-label="No current base depth is available\. The slopes may still have snow\."/);
  assert.match(modelZeroRow, /aria-label="No conditions rating yet"/);
});

test("HubSummaryStrip labels deepest base origin and suppresses modeled zero", () => {
  const makeSummary = (deepestBase: HubSummary["deepestBase"]): HubSummary => ({
    count: 2,
    deepestBase,
    mostNewSnow24h: { slug: "shames", name: "Shames", value: 10, source: "open_meteo" },
    bestRating: "good",
    newestReportAt: null,
  });

  const snotel = visibleText(
    renderToStaticMarkup(
      createElement(HubSummaryStrip, {
        summary: makeSummary({ slug: "alta", name: "Alta", value: 80, source: "snotel" }),
        syncLabel: "Last data sync",
        offSeason: false,
      }),
    ),
  );
  assert.match(snotel, /Deepest base 80″ Station \(SNOTEL station snow depth\) Alta/);
  assert.match(snotel, /Most new snow · 24h 10″ Model \(weather-model estimate\) Shames/);

  const model = visibleText(
    renderToStaticMarkup(
      createElement(HubSummaryStrip, {
        summary: makeSummary({ slug: "shames", name: "Shames", value: 55, source: "open_meteo" }),
        syncLabel: "Last data sync",
        offSeason: false,
      }),
    ),
  );
  assert.match(model, /Deepest base 55″ Est\. \(weather-model estimate\) Shames/);

  const modelZero = visibleText(
    renderToStaticMarkup(
      createElement(HubSummaryStrip, {
        summary: makeSummary({ slug: "shames", name: "Shames", value: 0, source: "open_meteo" }),
        syncLabel: "Last data sync",
        offSeason: false,
      }),
    ),
  );
  assert.match(modelZero, /Deepest base No base reported/);
  assert.doesNotMatch(modelZero, /\b0″/);
});

test("HubLineup and SnowCams wire depthDisplay to suppress modeled zero and label origin", () => {
  const lineup = code("components/hubs/HubLineup.tsx");
  assert.match(lineup, /source\?: SnowReportSource \| null/);
  assert.match(lineup, /resortDepthDisplay\(\{ base_depth: option\.baseIn,/);
  assert.match(lineup, /No base reading/);

  const snowCams = code("components/home/SnowCams.tsx");
  assert.match(snowCams, /resortDepthDisplay\(snow, now\)/);
  assert.match(snowCams, /depth\.value != null/);
  assert.match(snowCams, /depth\.label\.toLowerCase\(\)/);
});

// ── DashboardWidget ──────────────────────────────────────────────────────────

test("DashboardWidget labels base depth per origin, preserves station zero, and hides modeled zero", (t) => {
  const widget: WidgetConfig = { id: "alta", type: "resort", x: 0, y: 0, w: 4, h: 3 };
  const renderWidget = (report: SnowReport | null) => {
    const r = resort("alta", report);
    return withDecember(t, () =>
      renderWithRouter(createElement(DashboardWidget, { widget, resolved: { kind: "resort", resort: r, snow: report, cams: [] } })),
    );
  };

  assert.match(visibleText(renderWidget(snow("snotel", 40))), /40″ Station \(SNOTEL station snow depth\)/);
  assert.match(visibleText(renderWidget(snow("snotel", 0))), /0″ Station \(SNOTEL station snow depth\)/);
  assert.match(visibleText(renderWidget(snow("open_meteo", 32))), /32″ Est\. \(weather-model estimate\)/);
  assert.match(visibleText(renderWidget(snow("open_meteo", 0))), /— Base \(depth unavailable\) 2″ 24h/);
  assert.doesNotMatch(visibleText(renderWidget(snow("open_meteo", 0))), /0″ Base|0″ Est/);
  assert.match(visibleText(renderWidget(snow("manual", 20))), /20″ Base \(resort-reported base depth\)/);
  assert.match(visibleText(renderWidget(null)), /— Base \(depth unavailable\) — 24h/);
});

// ── NearbyResorts ────────────────────────────────────────────────────────────

test("NearbyResorts labels base depth per origin, preserves station zero, and hides modeled zero", () => {
  const renderNearby = (over: { baseDepth: number | null; modelEstimate?: true; source?: SnowReportSource | null }) =>
    renderToStaticMarkup(
      createElement(NearbyResorts, {
        resortName: "Alta",
        resortSlug: "alta",
        resorts: [{ slug: "snowbird", name: "Snowbird", miles: 2, newSnow24h: 4, camCount: 2, rating: "good", ...over }],
        stateHub: null,
        regionHub: null,
        offSeason: false,
      }),
    );

  const model = renderNearby({ baseDepth: 68, modelEstimate: true });
  assert.match(visibleText(model), /Est\. \(weather-model estimate\) 68″/);
  assert.ok(model.includes(`title="${MODEL_ESTIMATE_TITLE}"`));

  const modelZero = renderNearby({ baseDepth: 0, modelEstimate: true });
  assert.match(visibleText(modelZero), /Base — 24h 4″/);
  assert.doesNotMatch(visibleText(modelZero), /0″/);

  const station = renderNearby({ baseDepth: 36, source: "snotel" });
  assert.match(visibleText(station), /Station \(SNOTEL station snow depth\) 36″/);
  assert.ok(station.includes(`title="${STATION_DEPTH_TITLE}"`));

  const stationZero = renderNearby({ baseDepth: 0, source: "snotel" });
  assert.match(visibleText(stationZero), /Station \(SNOTEL station snow depth\) 0″/);

  const unspecified = renderNearby({ baseDepth: 36 });
  assert.match(visibleText(unspecified), /Base 36″/);
  assert.doesNotMatch(visibleText(unspecified), /Station|Est\./);

  const missing = renderNearby({ baseDepth: null, source: "snotel" });
  assert.match(visibleText(missing), /Base —/);
});

// ── Cleanliness check for existing BrowsePage usage ──────────────────────────

test("BrowsePage test fixture smoke: render with mixed sources", (t) => {
  const html = withDecember(t, () =>
    renderWithRouter(
      createElement(BrowsePage, {
        resorts: [
          resort("alta", snow("snotel", 0)),
          resort("modelzero", snow("open_meteo", 0)),
        ],
      }),
    ),
  );
  const text = visibleText(html);
  assert.match(text, /0″ Station \(SNOTEL station snow depth\)/);
  assert.match(text, /— Base \(depth unavailable\) 2″ 24H/);
});
