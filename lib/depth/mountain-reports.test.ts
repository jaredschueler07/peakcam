import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { mountainReportSources } from "./mountain-reports";
import { MAX_BODY } from "./report-body";
import type { DepthSource } from "./types";

const bySlug = new Map<string, DepthSource>(mountainReportSources.map((s) => [s.slug, s]));
const getSource = (slug: string): DepthSource => {
  const source = bySlug.get(slug);
  assert.ok(source, `missing source ${slug}`);
  return source;
};
const page = (title: string, headers: string[], body: string) =>
  `<!doctype html><html><head><title>${title}</title>${headers.join("")}</head><body>${body}</body></html>`;

const TAMARACK_TITLE = "Tamarack Idaho Snow Report | Live Ski Conditions, Grooming Report &amp; Weather Updates";
const TAMARACK_HEADERS = [
  '<link rel="canonical" href="https://tamarackidaho.com/the-mountain/snow-report" />',
  '<meta property="og:url" content="https://tamarackidaho.com/the-mountain/snow-report" />',
  '<meta property="og:url" content="https://tamarackidaho.com/the-mountain/snow-report"/>',
];
const TAMARACK_BODY =
  `Snow Report Last update: 29 Dec 2026 at 7:41 AM 101" Total Season Snowfall at 7,700' ` +
  `37" Summit Base Depth 16" Last Storm Total Mid 34" Mid Base Depth 43 Runs Open`;

const BEAVER_TITLE = "Conditions - Beaver Mountain Ski Resort";
const BEAVER_HEADERS = [
  '<link rel="canonical" href="https://www.skithebeav.com/mountain/conditions/" />',
  '<meta property="og:url" content="https://www.skithebeav.com/mountain/conditions/" />',
];
const BEAVER_DEPTH = "12 Hours 0&rdquo; Current Depth 32&rdquo; Season Total 85&rdquo;";
const BEAVER_DATE = "Mountain Conditions 12/29/2026 Good morning. It is currently 18 degrees with cloudy skies at 6:00 a.m.";
const BEAVER_BODY = `${BEAVER_DEPTH} ${BEAVER_DATE} ${BEAVER_DEPTH}`;

const TAHOE_TITLE = "Snow + Weather | Tahoe Donner";
const TAHOE_HEADERS = [
  '<meta property="og:url" content="http://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/" />',
  '<link rel="canonical" href="https://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/" />',
  '<link rel="canonical" href="https://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/" />',
];
const TAHOE_BODY =
  "Snow Report 4 inches 24 HRS 4 inches 48 HRS 24 inches BASE Report updated: Tue Dec 29 | 1:25 pm Current Weather";

const SNOWBASIN_TITLE = "Mountain Report";
const SNOWBASIN_HEADERS = ['<link rel="canonical" href="https://www.snowbasin.com/the-mountain/mountain-report">'];
const SNOWBASIN_SUMMARY = "days 42” Base 91” Season Last Updated: Dec 29 5:26 AM MT Current 31°F";
const SNOWBASIN_REPORT =
  "dated Dec 28, 9:31 PM MT Last Updated: Dec 29 5:26 AM MT Snow Report Overnight 0” Base 42” 24 hours 0” Season 91” 7 days 6” Conditions Base 32°";

describe("mountainReportSources", () => {
  it("exports all four official HTTPS sources", () => {
    assert.deepEqual(
      mountainReportSources.map((s) => [s.slug, s.url]),
      [
        ["tamarack", "https://tamarackidaho.com/the-mountain/snow-report"],
        ["beaver-mountain", "https://www.skithebeav.com/mountain/conditions/"],
        ["tahoe-donner", "https://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/"],
        ["snowbasin", "https://www.snowbasin.com/the-mountain/mountain-report/"],
      ],
    );
  });

  it("parses tamarack mid base depth and rejects ambiguity or bad identity", () => {
    const src = getSource("tamarack");
    assert.deepEqual(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY)), {
      minIn: 34, maxIn: 34, observedAt: "2026-12-29T14:41:00.000Z", label: "Mid Base Depth",
    });
    assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY.replace("2026", "2027")))?.observedAt, "2027-12-29T14:41:00.000Z");
    assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY.replace('34" Mid Base Depth', ""))), null);
    for (const bad of ['34-36"', '34" - 36"', '34" to 36"', '34.5"', "34 cm", "34'", '0"', '10" 34"']) {
      assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY.replace('34"', bad))), null, bad);
    }
    assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, `${TAMARACK_BODY} 36" Mid Base Depth`)), null);
    assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, `${TAMARACK_BODY} Last update: 28 Dec 2026 at 7:41 AM`)), null);
    const prefix = '<!DOCTYPE html><html lang="en"><head><script>tracking()</script><!-- analytics --><meta charset="UTF-8" /> ';
    const multipleClocks = page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY +
      " Chair Lifts Status Last update: 2026/12/29 15:59 Uphill Status Last update: 2026/12/22 06:56 Trails Status Last update: 2026/12/29 15:57");
    assert.deepEqual(src.parse(prefix + multipleClocks), src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY)));
    assert.equal(src.parse(prefix + "<title>Other resort</title>" + multipleClocks), null);
    assert.equal(src.parse(prefix + "<body>" + multipleClocks), null);
    assert.equal(src.parse(prefix + multipleClocks.replace("Snow Report Last update:", "Lifts Last update:")), null);
    for (const badTz of ["PST", "MDT", "UTC"]) {
      assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY.replace("7:41 AM", `7:41 AM ${badTz}`))), null, badTz);
    }
    assert.equal(src.parse(page(TAMARACK_TITLE, [TAMARACK_HEADERS[0], TAMARACK_HEADERS[0]], TAMARACK_BODY)), null);
    assert.equal(src.parse(page(TAMARACK_TITLE, [TAMARACK_HEADERS[0], '<meta property="og:url" content="https://other.example/snow" />'], TAMARACK_BODY)), null);
    assert.equal(src.parse(page("Wrong Title", TAMARACK_HEADERS, TAMARACK_BODY)), null);
    assert.equal(src.parse(page(TAMARACK_TITLE, TAMARACK_HEADERS, TAMARACK_BODY + "x".repeat(MAX_BODY))), null);
  });

  it("parses beaver-mountain agreed depth as date-only local midnight", () => {
    const src = getSource("beaver-mountain");
    assert.deepEqual(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, BEAVER_BODY)), {
      minIn: 32, maxIn: 32, observedAt: "2026-12-29T07:00:00.000Z", label: "Current depth (date only)",
    });
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} ${BEAVER_DATE} ${BEAVER_DEPTH.replace("&rdquo;", '"')}`))?.minIn, 32);
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} ${BEAVER_DATE} ${BEAVER_DEPTH.replace("&rdquo;", "”")}`))?.minIn, 32);
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} ${BEAVER_DATE}`))?.minIn, 32);
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, BEAVER_BODY.replace("12/29/2026", "1/5/2027")))?.observedAt, "2027-01-05T07:00:00.000Z");
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} ${BEAVER_DATE} ${BEAVER_DEPTH.replace("32&rdquo;", "34&rdquo;")}`)), null);
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} ${BEAVER_DATE} Current Depth 32 cm`)), null);
    for (const bad of ["32-34&rdquo;", "32&rdquo;-34&rdquo;", "32&rdquo; - 34&rdquo;", "32&rdquo; to 34&rdquo;", "32.5&rdquo;", "32 cm", "32'", "0&rdquo;"]) {
      assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DATE} Current Depth ${bad}`)), null, bad);
    }
    for (const badDate of ["12/29/2026 - 12/30/2026", "12/29/26", "2/29/2026"]) {
      assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_DEPTH} Mountain Conditions ${badDate}`)), null, badDate);
    }
    assert.equal(src.parse(page(BEAVER_TITLE, BEAVER_HEADERS, `${BEAVER_BODY} Mountain Conditions 12/28/2026`)), null);
    assert.equal(src.parse(page(BEAVER_TITLE, ['<link rel="canonical" href="https://other.example/" />'], BEAVER_BODY)), null);
    assert.equal(src.parse(page("Wrong", BEAVER_HEADERS, BEAVER_BODY)), null);
  });

  it("parses tahoe-donner with duplicate canonicals, http og:url, and dynamic fetchedAt year", () => {
    const src = getSource("tahoe-donner");
    const html = page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY);
    assert.deepEqual(src.parse(html, new Date("2026-12-29T22:00:00.000Z")), {
      minIn: 24, maxIn: 24, observedAt: "2026-12-29T21:25:00.000Z", label: "Downhill Base",
    });
    assert.equal(src.parse(html, new Date("2026-12-29T08:00:00.000Z"))?.observedAt, "2026-12-29T21:25:00.000Z");
    assert.equal(src.parse(html, new Date("2026-12-30T07:59:59.000Z"))?.observedAt, "2026-12-29T21:25:00.000Z");
    assert.equal(src.parse(html, new Date("2037-12-29T22:00:00.000Z"))?.observedAt, "2037-12-29T21:25:00.000Z");
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY.replace("24 inches BASE", "1 inch BASE")), new Date("2026-12-29T22:00:00.000Z"))?.minIn, 1);

    // Adjacent local dates, weekday mismatch, and missing fetchedAt
    assert.equal(src.parse(html), null);
    assert.equal(src.parse(html, new Date("2026-12-29T07:59:59.000Z")), null);
    assert.equal(src.parse(html, new Date("2026-12-30T08:00:00.000Z")), null);
    assert.equal(src.parse(html, new Date("2025-12-29T22:00:00.000Z")), null);
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY.replace("Tue Dec 29", "Wed Dec 29")), new Date("2026-12-29T22:00:00.000Z")), null);

    // Identity and script/comment isolation
    const at = new Date("2026-12-29T22:00:00.000Z");
    assert.equal(src.parse(page(TAHOE_TITLE, [TAHOE_HEADERS[0]], TAHOE_BODY), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, [...TAHOE_HEADERS, '<link rel="canonical" href="http://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/" />'], TAHOE_BODY), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, [...TAHOE_HEADERS, '<link rel="alternate canonical" href="https://evil.example/" />'], TAHOE_BODY), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, [TAHOE_HEADERS[1], `<meta property="og:url" content="${src.url}" />`], TAHOE_BODY), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, [...TAHOE_HEADERS, '<meta name="og:url" content="https://evil.example/" />'], TAHOE_BODY), at), null);
    assert.equal(src.parse(page(`${TAHOE_TITLE}</title><title data-x="1">Dup`, TAHOE_HEADERS, TAHOE_BODY), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, `${TAHOE_BODY}x`.repeat(1) + "x".repeat(MAX_BODY)), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, `<!-- ${TAHOE_BODY} --><script>${TAHOE_BODY}</script>${TAHOE_BODY}`), at)?.minIn, 24);

    // Ranges, units, duplicates, and timezone checks
    for (const bad of ["24-26 inches BASE", "24 inches - 26 inches BASE", "24 inches to 26 inches BASE", "24.5 inches BASE", "24 cm BASE", "0 inches BASE", "4 24 inches BASE"]) {
      assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY.replace("24 inches BASE", bad)), at), null, bad);
    }
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY.replace("24 inches BASE", "24 inches BASE 28 inches BASE")), at), null);
    assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, `${TAHOE_BODY} Report updated: Wed Dec 30 | 1:25 pm`), at), null);
    for (const badTz of ["PDT", "MST", "UTC"]) {
      assert.equal(src.parse(page(TAHOE_TITLE, TAHOE_HEADERS, TAHOE_BODY.replace("1:25 pm", `1:25 pm ${badTz}`)), at), null, badTz);
    }
  });

  it("parses snowbasin explicit report block with slashless canonical and adjacent date checks", () => {
    const src = getSource("snowbasin");
    const html = page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, `${SNOWBASIN_SUMMARY} ${SNOWBASIN_REPORT}`);
    assert.deepEqual(src.parse(html, new Date("2026-12-29T12:30:00.000Z")), {
      minIn: 42, maxIn: 42, observedAt: "2026-12-29T12:26:00.000Z", label: "Base",
    });
    assert.equal(src.parse(html, new Date("2026-12-29T07:00:00.000Z"))?.observedAt, "2026-12-29T12:26:00.000Z");
    assert.equal(src.parse(html, new Date("2026-12-30T06:59:59.000Z"))?.observedAt, "2026-12-29T12:26:00.000Z");
    assert.equal(src.parse(html, new Date("2025-12-29T15:00:00.000Z"))?.observedAt, "2025-12-29T12:26:00.000Z");
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_REPORT.replace("0”", "2-4”")), new Date("2026-12-29T12:30:00.000Z"))?.minIn, 42);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, [...SNOWBASIN_HEADERS, ...SNOWBASIN_HEADERS], SNOWBASIN_REPORT), new Date("2026-12-29T12:30:00.000Z"))?.minIn, 42);

    // Adjacent local dates and missing fetchedAt
    assert.equal(src.parse(html), null);
    assert.equal(src.parse(html, new Date("2026-12-29T06:59:59.000Z")), null);
    assert.equal(src.parse(html, new Date("2026-12-30T07:00:00.000Z")), null);

    // Identity controls (canonical without trailing slash vs source URL with slash)
    const at = new Date("2026-12-29T12:30:00.000Z");
    assert.equal(src.parse(page(SNOWBASIN_TITLE, [`<link rel="canonical" href="${src.url}">`], SNOWBASIN_REPORT), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, [...SNOWBASIN_HEADERS, `<meta property="og:url" content="${src.url}">`], SNOWBASIN_REPORT), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, [...SNOWBASIN_HEADERS, '<link rel="canonical" href="https://evil.example/mountain-report">'], SNOWBASIN_REPORT), at), null);
    assert.equal(src.parse(page("Other Report", SNOWBASIN_HEADERS, SNOWBASIN_REPORT), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_REPORT + "x".repeat(MAX_BODY)), at), null);

    // Only explicit snow report block, never summary/older stamp/forecast/bad units/ranges
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_SUMMARY), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, "Last Updated: Dec 28, 9:31 PM MT Forecast Base 42”"), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_REPORT.replace("MT Snow Report", "PST Snow Report")), at), null);
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_REPORT.replace("0”", "0 cm")), at), null);
    for (const bad of ["Base 42-46”", "Base 42” - 46”", "Base 42” to 46”", "Base 42.5”", "Base 42°", "Base 42 cm", "Base 0”"]) {
      assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, SNOWBASIN_REPORT.replace("Base 42”", bad)), at), null, bad);
    }
    assert.equal(src.parse(page(SNOWBASIN_TITLE, SNOWBASIN_HEADERS, `${SNOWBASIN_REPORT} ${SNOWBASIN_REPORT}`), at), null);
  });
});
