import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { SnowReportPage } from "../components/snow-report/SnowReportPage";
import { SummitResortCard } from "../components/browse/SummitResortCard";
import { DashboardWidget } from "../components/dashboard/DashboardWidget";
import { compareNullsLast, displayedPctOfNormal } from "../lib/resort-copy";
import type { ResortWithData, SnowReport, WidgetConfig } from "../lib/types";

// Audit #6b: percent of normal had three null rules, and five surfaces printed
// the stored value the API and /methodology say is withheld (Copper Mountain
// showed "41%" beside a Snow Score card saying there was no normal to compare
// with). Every display now goes through pctOfNormalStatus in
// lib/resort-copy.ts; these tests render the surfaces and guard the source.
// The resort overview's tile is covered in resort-overview-snow-strip.test.ts.

/** 9 December: in season north of the equator, off-season south of it. */
const DECEMBER = Date.parse("2026-12-09T18:00:00Z");

const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

function render(t: TestContext, element: ReactElement): string {
  t.mock.timers.enable({ apis: ["Date"], now: DECEMBER });
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, element));
}

function snow(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s",
    resort_id: "r",
    base_depth: 30,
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
    pct_of_normal: 88,
    trend_7d: "stable",
    outlook: "stable",
    auto_cond_rating: "fair",
    snowing_now: false,
    ...over,
  };
}

function resort(slug: string, over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: `id-${slug}`,
    name: slug,
    slug,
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

/** A station at 88% on 9.5 in. of SWE: publishable. */
const PUBLISHED = resort("published");
/** Copper Mountain on the capture day: a stored 41% on 1.8 in. of SWE, which the API withholds. */
const WITHHELD = resort("withheld", { snow_report: snow({ base_depth: 10, swe_in: 1.8, pct_of_normal: 41 }) });
/** A station too new for a 1991–2020 median. */
const NO_NORMAL = resort("no-normal", { snow_report: snow({ pct_of_normal: null }) });
/** A weather-model resort. */
const MODEL = resort("model", { snotel_station_id: null, snow_report: snow({ source: "open_meteo", swe_in: null, pct_of_normal: null }) });
/** A Southern-hemisphere station row in December (hypothetical: it exercises the off-season branch). */
const OFF_SEASON = resort("off-season", { lat: -33, country: "CL", state: "Chile" });

/** The table row for one resort, cut from the rendered page. */
function row(html: string, slug: string): string {
  const at = html.indexOf(`href="/resorts/${slug}"`);
  assert.ok(at >= 0, `no row for ${slug}`);
  const start = html.lastIndexOf("<tr", at);
  return html.slice(start, html.indexOf("</tr>", at));
}

// ── /snow-report table ───────────────────────────────────────

test("/snow-report prints only a publishable percent of normal, and names the reason otherwise", (t) => {
  const html = render(t, createElement(SnowReportPage, { resorts: [PUBLISHED, WITHHELD, NO_NORMAL, MODEL, OFF_SEASON] }));
  assert.match(html, />% Normal</, "the column shows while any resort has a publishable figure");
  assert.match(row(html, "published"), /<span class="font-bold tabular-nums text-mustard-dk">88%<\/span>/);

  // The 41% the API withholds is gone; the cell says why, with the full sentence on hover.
  const withheld = row(html, "withheld");
  assert.doesNotMatch(withheld, /41%/);
  assert.ok(
    withheld.includes('<span class="text-[11px] text-bark" title="Percent of normal is withheld while the station holds under 2 in. of snow water equivalent; below that the ratio is noise.">Under 2 in. of SWE</span>'),
    withheld,
  );
  assert.match(row(html, "no-normal"), /title="No percent of normal: this station has no usable 1991–2020 median[^"]*">No normal for this date<\/span>/);

  // A model row keeps its dash and gains the reason as a tooltip.
  assert.ok(
    row(html, "model").includes('<span class="text-bark" title="No percent of normal: this report is not a reading from an assigned NRCS station (a weather-model estimate, for example), so there is no station record to compare it with.">—</span>'),
    row(html, "model"),
  );
  // Off-season rows show the dash as before, whatever the figure.
  assert.doesNotMatch(row(html, "off-season"), /88%/);
  assert.match(row(html, "off-season"), /<span class="text-bark">—<\/span>/);
});

test("/snow-report drops the percent column when no resort has a publishable figure", (t) => {
  const html = render(t, createElement(SnowReportPage, { resorts: [WITHHELD, NO_NORMAL, MODEL] }));
  assert.doesNotMatch(html, />% Normal</);
  assert.doesNotMatch(html, /41%/);
  assert.doesNotMatch(html, /Percent of normal<\/option>/, "the mobile sort menu loses the option too");
});

// review r2-3: the "% Normal" sort coalesced a missing figure to -1 and then flipped the sign for "desc", so
// ascending put every "—" / "Under 2 in. of SWE" row above the lowest real percentage. The column's
// visibility and the sort also read the figure without the off-season rule the cell applies.
test("/snow-report hides the percent column when the only publishable figure belongs to an off-season resort", (t) => {
  const html = render(t, createElement(SnowReportPage, { resorts: [OFF_SEASON, WITHHELD, MODEL] }));
  assert.doesNotMatch(html, />% Normal</, "the cell would print a dash for every row");
  assert.doesNotMatch(html, /Percent of normal<\/option>/);
  assert.doesNotMatch(html, /88%/);
});

test("the % Normal sort puts rows without a figure last in both directions, off-season rows included", () => {
  const now = new Date(DECEMBER);
  const LOW = resort("low", { snow_report: snow({ pct_of_normal: 10 }) });
  const HIGH = resort("high", { snow_report: snow({ pct_of_normal: 140 }) });
  const rows = [MODEL, HIGH, WITHHELD, OFF_SEASON, LOW, NO_NORMAL, PUBLISHED];
  // What the table shows: the publishable figure in season, nothing off-season.
  assert.deepEqual(rows.map((r) => displayedPctOfNormal(r, now)), [null, 140, null, null, 10, null, 88]);
  const order = (dir: "asc" | "desc") => [...rows].sort((a, b) => compareNullsLast(displayedPctOfNormal(a, now), displayedPctOfNormal(b, now), dir)).map((r) => r.slug);
  // The rows without a figure keep their incoming order after the ranked ones (Array.prototype.sort is stable).
  assert.deepEqual(order("desc"), ["high", "published", "low", "model", "withheld", "off-season", "no-normal"]);
  assert.deepEqual(order("asc"), ["low", "published", "high", "model", "withheld", "off-season", "no-normal"]);
  // The comparator itself.
  assert.equal(compareNullsLast(null, null, "asc"), 0);
  assert.ok(compareNullsLast(null, 5, "asc") > 0 && compareNullsLast(null, 5, "desc") > 0);
  assert.ok(compareNullsLast(5, null, "asc") < 0 && compareNullsLast(5, null, "desc") < 0);
  assert.ok(compareNullsLast(5, 9, "asc") < 0 && compareNullsLast(5, 9, "desc") > 0);
  assert.equal(compareNullsLast(0, null, "desc") < 0, true, "zero is a figure, not a missing one");

  // The table uses that pair for the column's visibility and for the sort, and no longer coalesces to -1.
  const source = readFileSync(join(__dirname, "..", "components", "snow-report", "SnowReportPage.tsx"), "utf8");
  assert.match(source, /const hasPctNormal = useMemo\(\(\) => resorts\.some\(\(?r\)? => displayedPctOfNormal\(r, now\) != null\), \[resorts, now\]\);/);
  assert.match(source, /case "pctNormal": return compareNullsLast\(displayedPctOfNormal\(a, now\), displayedPctOfNormal\(b, now\), sortDir\);/);
  assert.doesNotMatch(source, /publishablePctOfNormal\([^)]*\)\) \?\? -1/);
});

// ── Home card and dashboard widget ───────────────────────────

test("the home card shows a publishable percentage and omits a withheld one", (t) => {
  assert.match(render(t, createElement(SummitResortCard, { resort: PUBLISHED })), />88%<\/span>/);
  t.mock.timers.reset();
  const withheld = render(t, createElement(SummitResortCard, { resort: WITHHELD }));
  assert.doesNotMatch(withheld, /41%/);
  t.mock.timers.reset();
  assert.doesNotMatch(render(t, createElement(SummitResortCard, { resort: resort("stray", { snow_report: snow({ source: "open_meteo" }) }) })), /88%/);
});

test("the dashboard's no-cam tile shows a publishable percentage and omits a withheld one", (t) => {
  const widget: WidgetConfig = { id: "id-x", type: "resort", x: 0, y: 0, w: 1, h: 1 };
  const tile = (r: ResortWithData) => createElement(DashboardWidget, { widget, resolved: { kind: "resort", resort: r, snow: r.snow_report, cams: [] } });
  const published = render(t, tile(PUBLISHED));
  assert.match(published, /Normal/);
  assert.match(published, /88%/);
  t.mock.timers.reset();
  const withheld = render(t, tile(WITHHELD));
  assert.doesNotMatch(withheld, /41%/);
  assert.doesNotMatch(withheld, />Normal</);
  assert.match(withheld, /SWE/, "the tile still renders its other metrics");
});

// ── Source guard ─────────────────────────────────────────────

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sourceFiles(path);
    return /\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

test("no page or component reads the stored pct_of_normal: display goes through lib/resort-copy.ts", () => {
  const root = join(__dirname, "..");
  const offenders = [...sourceFiles(join(root, "components")), ...sourceFiles(join(root, "app"))]
    .filter((file) => readFileSync(file, "utf8").includes("pct_of_normal"))
    .map((file) => relative(root, file));
  assert.deepEqual(
    offenders,
    [],
    "use pctOfNormalStatus / publishablePctOfNormal from lib/resort-copy.ts: the stored value includes figures the API and /methodology say are withheld",
  );
  // The four surfaces that used to print it now import the helper.
  for (const file of ["components/resort/ResortDetailPage.tsx", "components/snow-report/SnowReportPage.tsx", "components/browse/SummitResortCard.tsx", "components/dashboard/DashboardWidget.tsx", "app/resorts/[slug]/snow-report/page.tsx"]) {
    assert.match(readFileSync(join(root, file), "utf8"), /import \{[^}]*\b(pctOfNormalStatus|publishablePctOfNormal)\b[^}]*\} from "@\/lib\/resort-copy"/, file);
  }
  // The resort snow-report subpage prints the reason after its dash.
  assert.match(readFileSync(join(root, "app/resorts/[slug]/snow-report/page.tsx"), "utf8"), /pctOfNormalNullText\(pct\.status, "—"\)/);
});
