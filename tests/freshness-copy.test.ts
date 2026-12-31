import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { FreshnessLabels } from "../components/resort/FreshnessLabels";
import { PctOfNormalTable } from "../components/snow-report/PctOfNormalTable";
import { buildConditions } from "../lib/conditions-contract";
import { emptySnowHistoryText, snowReportMeasurement, snowReportTitle } from "../lib/resort-pages";

// audit #4: snow_reports.updated_at is when PeakCam's sync last read the
// source. No surface may print it as the time the sensor took the reading:
// report-sourced numbers say "checked N h ago" / "Last checked", and only an
// operator feed (whose time is its own) keeps a plain age.

const NOW = new Date("2026-12-20T18:00:00Z");
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000).toISOString();

function contract(source: "snotel" | "open_meteo") {
  return buildConditions({
    now: NOW,
    localDate: "2026-12-20",
    hemisphere: "north",
    report: { source, updated_at: hoursAgo(5), base_depth: 42, new_snow_24h: 6, new_snow_48h: 11, swe_in: 9.5, pct_of_normal: null, auto_cond_rating: "good", tags: [] },
    hasStation: source === "snotel",
    opening: { id: "o", resort_id: "r", season: "2026-27", projected_open: null, confirmed_open: "2026-11-20", closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z" },
    operator: {
      source: "liftie", sourceId: "alta", observedAt: hoursAgo(1), liftsOpen: 7, liftsHold: 0, liftsScheduled: 0, liftsClosed: 4, liftsTotal: 11,
      trailsOpen: null, trailsTotal: null, baseDepthIn: null, surface: null, openingDate: null, verified: false, readings: null,
    },
    timeZone: "America/Denver",
    profile: { liftsTotal: 11, runsTotal: 119 },
    measured: [],
    forecast: null,
  });
}

/** One chip's visible text, tags and React's text-boundary comments stripped. */
function chips(html: string): string[] {
  return [...html.matchAll(/<li[^>]*title="[^"]*"[^>]*>(.*?)<\/li>/g)].map((match) => match[1].replace(/<!--.*?-->/g, "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim());
}

test("freshness chips: report-sourced numbers read 'checked N h ago', the operator feed keeps its own age", () => {
  const html = renderToStaticMarkup(createElement(FreshnessLabels, { contract: contract("snotel") }));
  const text = chips(html);
  assert.ok(text.includes("Station depth · SNOTEL · recent · checked 5 h ago"), text.join(" | "));
  assert.ok(text.includes("24 h new · SNOTEL · recent · checked 5 h ago"), text.join(" | "));
  assert.ok(text.includes("Lifts open · operator · live 1 h"), text.join(" | "));
  // The tooltip says what the instant is.
  assert.match(html, new RegExp(`title="Station depth: 42″ from SNOTEL, last checked ${hoursAgo(5).replace(/\./g, "\\.")}; recent"`));
  assert.match(html, new RegExp(`title="Lifts open: 7 from operator, observed ${hoursAgo(1).replace(/\./g, "\\.")}; live 1 h"`));
  assert.doesNotMatch(html, /Station depth[^"]*, observed /);
});

test("freshness chips: a model estimate is 'estimated · checked', never observed", () => {
  const html = renderToStaticMarkup(createElement(FreshnessLabels, { contract: contract("open_meteo") }));
  assert.ok(chips(html).includes("Estimated depth · model · estimated · checked 5 h ago"), chips(html).join(" | "));
  assert.match(html, /title="Estimated depth: 42″ from model, last checked /);
});

test("the percent-of-normal table heads its time column 'Last checked', not 'Measured'", () => {
  const html = renderToStaticMarkup(createElement(PctOfNormalTable, { rows: [{ name: "Alta", slug: "alta", pct: 118, sweIn: 9.5, updatedAt: hoursAgo(5) }] }));
  assert.match(html, />\s*Last checked\s*</);
  assert.doesNotMatch(html, />\s*Measured\s*</);
});

// The snow-report subpage is an async Server Component over live reads, so
// its copy is pinned at the source, the way tests/svg-title-children.test.ts
// pins markup rules.
test("the snow-report page body never labels the sync time as a measurement time", () => {
  const source = readFileSync(join(__dirname, "..", "app", "resorts", "[slug]", "snow-report", "page.tsx"), "utf8");
  assert.doesNotMatch(source, /Measured\{" "\}|>Measured</, "no 'Measured <time>' line and no 'Measured' column over updated_at");
  assert.match(source, /\{showObservedCol && <th scope="col" className=\{`\$\{TH\} hidden md:table-cell`\}>Observed<\/th>\}/);
  assert.match(source, /<th scope="col" className=\{`\$\{TH\} hidden md:table-cell`\}>Last checked<\/th>/);
  assert.match(
    source,
    /\{showObservedCol && \(\s*<td className=\{`\$\{TD\} hidden whitespace-nowrap text-bark md:table-cell`\}>\s*\{readingDay \? <time dateTime=\{readingDay\}>\{formatIsoDayUtc\(readingDay\)\}<\/time> : "Unavailable"\}\s*<\/td>\s*\)\}/,
  );
  assert.match(
    source,
    /<td className=\{`\$\{TD\} hidden whitespace-nowrap text-bark md:table-cell`\}><time dateTime=\{snow\.updated_at\}>\{checkedAt\}<\/time><\/td>/,
  );
  assert.match(source, /<p className="mt-2 text-sm text-bark">[\s\S]*?Daily reading for <time dateTime=\{readingDay\}>\{formatIsoDayUtc\(readingDay\)\}<\/time>[\s\S]*?"Observation day unavailable; "[\s\S]*?<time dateTime=\{snow\.updated_at\}>\{checkedAt\}<\/time>\.[\s\S]*?<\/p>[\s\S]*?<table className="w-full border-collapse">/, "source paragraph above the table keeps the shared timestamps visible on mobile");
  assert.match(source, /Daily reading for <time dateTime=\{readingDay\}>/);
  assert.match(source, /const checkedAt = snow \? formatDateTimeInZone\(snow\.updated_at, conditions\.timeZone\) : "";/);
  assert.match(source, /const modelValidAt = reportModelValidAt\(snow\);/);
  assert.match(source, /Model valid <time dateTime=\{modelValidAt\}>\{formatDateTimeInZone\(modelValidAt, conditions\.timeZone\)\}<\/time>;\{" "\}/);
  assert.match(source, /snow\.source === "open_meteo" \? \(modelValidAt \? "last checked" : "Estimate read"\) : readingDay \? "last checked" : "Last checked"/);
  assert.match(source, /<time dateTime=\{snow\.updated_at\}>\{checkedAt\}<\/time>\./);
  assert.match(source, /withObservedDate\(loaded, snowpackDays\)/, "the page attaches the reading day before building its copy");
});

// review r1-6: right after saying a resort "has no NRCS telemetry station", the page linked "How PeakCam reads
// the sensors", and an empty history read "No daily station history" on a resort that has no station.
test("snow report source follows the report even if the station name is absent or a model is filling in", () => {
  const station = { snotel_station_id: "uncatalogued" };
  const measured = snowReportMeasurement({ ...station, snow_report: { source: "snotel" } });
  assert.equal(measured, true);
  assert.match(snowReportTitle("Alta", measured), /Measured Conditions/);
  assert.match(emptySnowHistoryText(measured), /station history/);
  for (const snotel_station_id of [station.snotel_station_id, null]) {
    const model = snowReportMeasurement({ snotel_station_id, snow_report: { source: "open_meteo" } });
    assert.equal(model, false);
    assert.match(snowReportTitle("Alta", model), /Model-Estimated Conditions/);
    assert.match(emptySnowHistoryText(model), /model estimates/);
  }
  assert.equal(snowReportMeasurement({ ...station, snow_report: null }), null);
  assert.equal(snowReportMeasurement({ ...station, snow_report: { source: "resort" } }), null);
  assert.equal(snowReportTitle("Alta", null), "Alta Snow Report | PeakCam");
  assert.doesNotMatch(emptySnowHistoryText(null), /station|model/);
  const source = readFileSync(join(__dirname, "..", "app", "resorts", "[slug]", "snow-report", "page.tsx"), "utf8");
  assert.match(source, /<Link href=\{measured \? "\/methodology#snotel" : measured === false \? "\/methodology#limits" : "\/methodology"\}/);
  assert.match(source, /\{measured \? "How PeakCam reads the sensors" : measured === false \? "How model estimates work"/);
  assert.doesNotMatch(source, />\s*How PeakCam reads the sensors\s*</, "the sensors link is not unconditional");
  assert.match(source, /<HistoryTable rows=\{history\} measured=\{measured\} \/>/);
  assert.match(source, /emptySnowHistoryText\(measured\)/);
  // The section the link points at exists and is the one about resorts without a station.
  const methodology = readFileSync(join(__dirname, "..", "app", "methodology", "page.tsx"), "utf8");
  assert.match(methodology, /<H2 id="limits">What PeakCam does not measure<\/H2>\s*<p[^>]*>\s*Resorts outside the NRCS network/);
});

test("no page or shared copy claims a row is dated to its reading when it is dated to the sync", () => {
  const files = ["app/snow-report/[hub]/page.tsx", "app/passes/[pass]/page.tsx", "app/passes/page.tsx", "app/snow-report/percent-of-normal/page.tsx", "app/snow-report/leaderboards/page.tsx", "app/resorts/[slug]/snow-report/page.tsx", "lib/snow-hubs.ts", "lib/passes.ts", "lib/home-showcase.ts", "app/llms.txt/route.ts"];
  for (const file of files) {
    const source = readFileSync(join(__dirname, "..", ...file.split("/")), "utf8");
    assert.doesNotMatch(source, /dated to (its|the) reading|Dated to the reading|dated to the station reading/i, file);
  }
});

// review r1-5: the line directly above the percent-of-normal table still explained a "measured" column that
// no longer exists as "the station's reading time", and dated an empty table by the "latest station reading".
// Both times are snow_reports.updated_at, the sync's last check.
test("the percent-of-normal page's table caption calls the sync time a check, not a reading", () => {
  const source = readFileSync(join(__dirname, "..", "app", "snow-report", "percent-of-normal", "page.tsx"), "utf8");
  assert.doesNotMatch(source, /station(&rsquo;|')s reading time/, "the sync time is not the station's reading time");
  assert.doesNotMatch(source, /Latest station reading|No station readings yet/, "asOf is the newest check, not a reading");
  assert.doesNotMatch(source, /; measured is /, "there is no 'measured' column to explain");
  assert.match(source, /`Stations last checked \$\{asOfLabel\}\.`/);
  assert.match(source, /last checked is when PeakCam last read the station, not when the station took the reading/);
});
