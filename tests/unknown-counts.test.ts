// Audit #16: no production feed writes snow_reports.trails_open / trails_total
// (operator lift data goes to operator_status), so the "Runs" / "Trails" stat
// was an em dash on every homepage card, map popup and resort page. A stat
// whose value is unknown is left out, never dashed and never "Not reported";
// it comes back by itself for a resort whose report carries the count.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { ResortWithData, SnowReport } from "../lib/types";

// The favourites hook builds a Supabase browser client while rendering; any
// well-formed values do, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

/** Static markup with the stub router the client components ask for. */
function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, element));
}

/** Markup with the tags removed: what a reader sees. */
function visibleText(html: string): string {
  return html.replace(/<[^>]*>/g, " ").replace(/&#x27;/g, "'").replace(/&amp;/g, "&").replace(/\s+/g, " ").trim();
}

function snow(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 36,
    new_snow_24h: 4,
    new_snow_48h: 6,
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
    auto_cond_rating: "good",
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
    cond_rating: "good",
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

const COUNTED = { trails_open: 27, trails_total: 34, lifts_open: 11, lifts_total: 14 };

/** The labels of a stat strip, in order: each cell is a value element followed by its label element. */
function labels(html: string, labelClass: RegExp): string[] {
  return [...html.matchAll(new RegExp(`<(?:div|p) class="${labelClass.source}"[^>]*>([^<]*)</(?:div|p)>`, "g"))].map((m) => m[1]);
}

// ── Homepage resort card ─────────────────────────────────────

test("a resort card shows Runs only when the report carries the count", async () => {
  const { SummitResortCard } = await import("../components/browse/SummitResortCard");
  // Matched without its colour class, so a contrast-token change does not break this.
  const cardLabel = /font-mono text-\[10px\] [^"]*uppercase tracking-widest mt-0\.5/;

  const unknown = render(createElement(SummitResortCard, { resort: resort() }));
  assert.deepEqual(labels(unknown, cardLabel), ["Base", "24H", "48H"]);
  assert.match(unknown, /class="grid grid-cols-3 gap-2 py-3 /);
  assert.doesNotMatch(visibleText(unknown), /Runs|Not reported/);

  const counted = render(createElement(SummitResortCard, { resort: resort({ snow_report: snow(COUNTED) }) }));
  assert.deepEqual(labels(counted, cardLabel), ["Base", "24H", "48H", "Runs"]);
  assert.match(counted, /class="grid grid-cols-4 gap-2 py-3 /);
  assert.match(visibleText(counted), /27\/34 Runs/);

  // Half a count is not a count.
  const half = render(createElement(SummitResortCard, { resort: resort({ snow_report: snow({ trails_open: 27 }) }) }));
  assert.deepEqual(labels(half, cardLabel), ["Base", "24H", "48H"]);
});

// ── Homepage "Best right now" strip ──────────────────────────

test("a Best right now card shows Runs only when the report carries the count", async (t) => {
  const { BrowsePage } = await import("../components/browse/BrowsePage");
  // 9 December: in season north of the equator, so both resorts are candidates.
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T18:00:00Z") });
  // The strip takes resorts with at least two active resort cams (lib/featured-resorts.ts).
  const cams = (slug: string) => [1, 2].map((n) => ({
    id: `${slug}-${n}`, resort_id: slug, name: `Cam ${n}`, elevation: null, embed_type: "image" as const,
    embed_url: `https://cams.example/${slug}-${n}.jpg`, youtube_id: null, is_active: true, consecutive_failures: 0,
    auto_disabled: false, last_checked_at: "2026-12-09T12:00:00Z", created_at: "2026-01-01T00:00:00Z",
  }));
  const html = render(createElement(BrowsePage, {
    resorts: [
      resort({ id: "a", slug: "alpha", name: "Alpha", cams: cams("alpha") }),
      resort({ id: "b", slug: "bravo", name: "Bravo", cams: cams("bravo"), snow_report: snow(COUNTED) }),
    ],
  }));
  const stripCard = (slug: string) => {
    const match = html.match(new RegExp(`<a class="group relative flex-shrink-0 w-72[^"]*" href="/resorts/${slug}">([\\s\\S]*?)</a>`));
    assert.ok(match, `no Best right now card for ${slug}`);
    return match[1];
  };

  const unknown = stripCard("alpha");
  assert.match(unknown, /class="grid grid-cols-2 gap-2 pt-3 /);
  assert.equal(labels(unknown, /pc-eyebrow mt-1/).length, 2);
  assert.doesNotMatch(visibleText(unknown), /Runs|—|Not reported/);

  const counted = stripCard("bravo");
  assert.match(counted, /class="grid grid-cols-3 gap-2 pt-3 /);
  assert.equal(labels(counted, /pc-eyebrow mt-1/).at(-1), "Runs");
  assert.match(visibleText(counted), /27\/34 Runs/);
});

// ── Map popup and phone bottom sheet ─────────────────────────

test("the map popup and the bottom sheet leave Trails out when it is unknown", async () => {
  const { default: MapPopupCard } = await import("../components/map/MapPopupCard");
  const { default: MapBottomSheet } = await import("../components/map/MapBottomSheet");
  const eyebrow = /pc-eyebrow mt-1/;
  const sheet = (r: ResortWithData) => render(createElement(MapBottomSheet, { resort: r, onClose() {}, onViewResort() {} }));

  const popupUnknown = render(createElement(MapPopupCard, { resort: resort() }));
  assert.deepEqual(labels(popupUnknown, eyebrow), ["Base", "24h"]);
  assert.match(popupUnknown, /class="grid grid-cols-2 gap-2 py-2 /);
  const popupCounted = render(createElement(MapPopupCard, { resort: resort({ snow_report: snow(COUNTED) }) }));
  assert.deepEqual(labels(popupCounted, eyebrow), ["Base", "24h", "Trails"]);
  assert.match(popupCounted, /class="grid grid-cols-3 gap-2 py-2 /);
  assert.match(visibleText(popupCounted), /27\/34 Trails/);

  const sheetUnknown = sheet(resort());
  assert.deepEqual(labels(sheetUnknown, eyebrow), ["Base", "24h", "48h"]);
  assert.match(sheetUnknown, /class="grid grid-cols-3 gap-2 py-3 /);
  const sheetCounted = sheet(resort({ snow_report: snow(COUNTED) }));
  assert.deepEqual(labels(sheetCounted, eyebrow), ["Base", "24h", "48h", "Trails"]);
  assert.match(sheetCounted, /class="grid grid-cols-4 gap-2 py-3 /);

  for (const html of [popupUnknown, sheetUnknown]) assert.doesNotMatch(visibleText(html), /Trails|Not reported/);
});

// ── Resort page tiles ────────────────────────────────────────

test("the resort page has no Trails Open or Lifts Open tile without a count", async (t) => {
  const { ResortDetailPage } = await import("../components/resort/ResortDetailPage");
  // 9 December: in season north of the equator (lib/map-utils.ts isOffSeason).
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T18:00:00Z") });
  const section = (r: ResortWithData) => {
    const html = render(createElement(ResortDetailPage, { resort: r, weather: null }));
    const start = html.indexOf('<section id="conditions-report"');
    assert.ok(start >= 0, "the Snow Report section did not render");
    return visibleText(html.slice(start, html.indexOf("</section>", start)));
  };

  const unknown = section(resort());
  assert.match(unknown, /36″ Base Depth/);
  assert.doesNotMatch(unknown, /Trails Open|Lifts Open|Not reported/);

  const counted = section(resort({ snow_report: snow(COUNTED) }));
  assert.match(counted, /27\/34 Trails Open/);
  assert.match(counted, /11\/14 Lifts Open/);

  // The two tiles are independent, and an open count without a total still prints.
  const liftsOnly = section(resort({ snow_report: snow({ lifts_open: 5 }) }));
  assert.match(liftsOnly, /5 Lifts Open/);
  assert.doesNotMatch(liftsOnly, /Trails Open/);
});

// ── Compare table ────────────────────────────────────────────

test("the compare table drops a count row no compared resort reports, and keeps it when one does", async () => {
  const { ComparePage } = await import("../components/compare/ComparePage");
  const a = resort({ id: "a", slug: "alpha", name: "Alpha" });
  const b = resort({ id: "b", slug: "bravo", name: "Bravo" });
  const table = (rows: ResortWithData[]) => visibleText(render(createElement(ComparePage, { allResorts: rows, initialResorts: rows })));

  const unknown = table([a, b]);
  assert.match(unknown, /BASE DEPTH/);
  assert.match(unknown, /SNOW SOURCE/);
  assert.doesNotMatch(unknown, /TRAILS OPEN|LIFTS OPEN|Not reported/);

  // One resort reports trails: the row is there, with a dash for the other.
  const mixed = table([a, resort({ id: "b", slug: "bravo", name: "Bravo", snow_report: snow({ trails_open: 27, trails_total: 34 }) })]);
  assert.match(mixed, /TRAILS OPEN/);
  assert.match(mixed, /27\/34/);
  assert.doesNotMatch(mixed, /LIFTS OPEN/);

  const both = table([a, resort({ id: "b", slug: "bravo", name: "Bravo", snow_report: snow(COUNTED) })]);
  assert.match(both, /TRAILS OPEN/);
  assert.match(both, /LIFTS OPEN/);
  assert.match(both, /11\/14/);
});
