import assert from "node:assert/strict";
import { test } from "node:test";
import { antelopeSource } from "./antelope";
import { MAX_BODY } from "./report-body";

const REPORT_URL = "https://www.skiantelopebutte.com/weather-reports";
const FEED_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vR7k-4mexab07MXUV05ExN4fjlSv-JGV_TspTa3Vj_AUJz-hAuW5fR04ZSJcj4r9Xs0pzt0KaYSl55o/pubhtml/sheet?headers=false&gid=0";
const OG_URL = `${FEED_URL}&usp=embed_facebook`;
const OG_URL_ATTR = OG_URL.replace(/&/g, "&amp;");
const TITLE = "Antelope Butte Lift-Trail-Snow-Grooming Report 2026/27 - Google Drive";
const HEADING = "LIFT // TRAIL // SNOW // GROOMING REPORT for  WINTER 2026/27";

interface FixtureOptions {
  title?: string | null;
  ogUrlTag?: string | null;
  extraHead?: string;
  extraBody?: string;
  heading?: string;
  headingRow?: string;
  day?: string;
  dayExtra?: string;
  date?: string;
  dateExtra?: string;
  reportTime?: string;
  recent?: string;
  recentExtra?: string;
  baseRow?: string;
  base?: string;
  baseExtra?: string;
  last24Row?: string;
  last24?: string;
  afterHeadingRows?: string;
  beforeRecentRows?: string;
  betweenRecentAndBase?: string;
  afterLast24Rows?: string;
  rowsOverride?: string;
  tableOverride?: string;
}

const tr = (rowNum: number, cells: string) =>
  `<tr><th id="0R${rowNum - 1}"><div>${rowNum}</div></th>${cells}</tr>`;

function makePage(opts: FixtureOptions = {}): string {
  const titleTag =
    opts.title === null ? "" : `<title>${opts.title ?? TITLE}</title>`;
  const ogUrlTag =
    opts.ogUrlTag === null
      ? ""
      : (opts.ogUrlTag ?? `<meta property="og:url" content="${OG_URL_ATTR}">`);

  const rows =
    opts.rowsOverride ??
    [
      opts.headingRow ??
        tr(
          1,
          `<td class="s0 softmerge"><div class="softmerge-inner">${opts.heading ?? HEADING}</div></td><td class="s1"></td>`,
        ),
      opts.afterHeadingRows ?? "",
      tr(7, `<td>Day:</td><td>${opts.day ?? "December 29"}</td>${opts.dayExtra ?? "<td></td>"}`),
      tr(8, `<td>Date:</td><td>${opts.date ?? "12/29/2026"}</td>${opts.dateExtra ?? "<td></td>"}`),
      tr(9, `<td>Report Time:</td><td>${opts.reportTime ?? "7:40"}</td><td></td>`),
      tr(11, `<td>Snow Totals</td><td>30&quot; since Halloween!</td><td></td>`),
      tr(14, `<td>Note: Base temps are typically higher</td><td></td><td>Daily report sponsored by</td>`),
      opts.beforeRecentRows ?? "",
      tr(16, `<td>${opts.recent ?? "Recent Snowfall"}</td>${opts.recentExtra ?? "<td></td>"}`),
      opts.betweenRecentAndBase ?? "",
      opts.baseRow ??
        tr(17, `<td>Base:</td><td>${opts.base ?? "18&quot;"}</td>${opts.baseExtra ?? "<td></td>"}`),
      opts.last24Row ??
        tr(18, `<td>Last 24 hours</td><td>${opts.last24 ?? "0&quot;"}</td><td></td>`),
      tr(19, `<td>Last 48 hours</td><td>0&quot;</td><td></td>`),
      opts.afterLast24Rows ?? "",
    ].join("");

  const table =
    opts.tableOverride ??
    `<table class="waffle grid-minimized"><thead><tr><th></th><th></th><th></th></tr></thead><tbody>${rows}</tbody></table>`;

  return `<!DOCTYPE html><html><head>${titleTag}${ogUrlTag}${opts.extraHead ?? ""}</head><body><div id="sheets-viewport"><div id="0">${table}</div></div>${opts.extraBody ?? ""}</body></html>`;
}

test("exports exact Antelope Butte metadata", () => {
  assert.equal(antelopeSource.slug, "antelope-butte");
  assert.equal(antelopeSource.url, REPORT_URL);
  assert.equal(antelopeSource.feedUrl, FEED_URL);
});

test("parses valid 2026 sample shape conservatively at America/Denver midnight", () => {
  assert.deepEqual(antelopeSource.parse(makePage()), {
    minIn: 18,
    maxIn: 18,
    observedAt: "2026-12-29T07:00:00.000Z",
    label: "Base (date only)",
  });
});

test("parses different 2027 current-season readings and handles DST and inch mark variants", () => {
  assert.deepEqual(
    antelopeSource.parse(
      makePage({ day: "January 5", date: "01/05/2027", reportTime: "11:30", base: "24&quot;", last24: "6&quot;" }),
    ),
    {
      minIn: 24,
      maxIn: 24,
      observedAt: "2027-01-05T07:00:00.000Z",
      label: "Base (date only)",
    },
  );
  assert.deepEqual(
    antelopeSource.parse(
      makePage({ day: "March 20", date: "3/20/2027", reportTime: "3:15 PM", base: "42&Prime;", last24: "8&quot;" }),
    ),
    {
      minIn: 42,
      maxIn: 42,
      observedAt: "2027-03-20T06:00:00.000Z",
      label: "Base (date only)",
    },
  );
  assert.equal(antelopeSource.parse(makePage({ base: "1&quot;" }))?.minIn, 1);
  assert.equal(antelopeSource.parse(makePage({ base: "600&quot;" }))?.maxIn, 600);
  assert.deepEqual(
    antelopeSource.parse(
      makePage({ ogUrlTag: `<meta content="${OG_URL_ATTR}" property="og:url">` }),
    ),
    {
      minIn: 18,
      maxIn: 18,
      observedAt: "2026-12-29T07:00:00.000Z",
      label: "Base (date only)",
    },
  );
});

test("rejects sheet identity, title, heading, table, and size mismatches", () => {
  const wrapperUrl =
    "https://docs.google.com/spreadsheets/d/e/2PACX-1vR7k-4mexab07MXUV05ExN4fjlSv-JGV_TspTa3Vj_AUJz-hAuW5fR04ZSJcj4r9Xs0pzt0KaYSl55o/pubhtml?gid=0&amp;single=true";
  const cases: FixtureOptions[] = [
    { ogUrlTag: null },
    { ogUrlTag: `<meta property="og:url" content="${wrapperUrl}">` },
    { ogUrlTag: `<meta property="og:url" content="${OG_URL_ATTR.replace("gid=0", "gid=1")}">` },
    { ogUrlTag: `<meta property="og:url" content="${FEED_URL.replace(/&/g, "&amp;")}">` },
    { ogUrlTag: `<meta property="og:url" content="${OG_URL_ATTR}&amp;extra=1">` },
    { ogUrlTag: `<meta property="og:url" content="${OG_URL_ATTR.replace(/&amp;/g, "&amp;amp;")}">` },
    { ogUrlTag: `<meta property="OG:URL" content="${OG_URL_ATTR}">` },
    { ogUrlTag: `<meta property="og:url" content="${OG_URL_ATTR}" content="https://evil.example">` },
    { extraHead: `<meta property="og:url" content="${OG_URL_ATTR}">` },
    { extraBody: `<meta property="og:url" content="${OG_URL_ATTR}">` },
    { title: null },
    { title: TITLE.replace("2026/27", "2025/26") },
    { extraHead: `<title>${TITLE}</title>` },
    { extraBody: `<title>${TITLE}</title>` },
    { heading: HEADING.replace("2026/27", "2025/26") },
    { headingRow: tr(1, `<td></td><td>${HEADING}</td>`) },
    { headingRow: tr(1, `<td>${HEADING}</td><td>extra</td>`) },
    { afterHeadingRows: tr(2, `<td>${HEADING}</td>`) },
    { afterLast24Rows: tr(20, `<td>WINTER 2025/26</td>`) },
    { extraBody: `<table><tr><td>other</td></tr></table>` },
    { extraBody: `<table><tr><td>unclosed</td></tr>` },
    { extraBody: `<ul id="sheet-menu"><li>Sheet2</li></ul>` },
    { tableOverride: "" },
  ];
  for (const c of cases) assert.equal(antelopeSource.parse(makePage(c)), null);
  assert.equal(antelopeSource.parse(makePage({ extraBody: " ".repeat(MAX_BODY) })), null);
});

test("rejects mismatched, duplicate, malformed, unreal, and out-of-season dates", () => {
  const cases: FixtureOptions[] = [
    { day: "December 28" },
    { day: "November 29" },
    { day: "Dec 29" },
    { day: "Tuesday, December 29" },
    { day: "December 29, 2026" },
    { day: "December 09", date: "12/09/2026" },
    { dayExtra: `<td>extra</td>` },
    { dateExtra: `<td>12/30/2026</td>` },
    { afterLast24Rows: tr(20, `<td>Date:</td><td>12/30/2026</td>`) },
    { afterLast24Rows: tr(20, `<td>Day:</td><td>December 30</td>`) },
    { day: "September 30", date: "09/30/2026" },
    { day: "July 1", date: "07/01/2027" },
    { day: "December 29", date: "12/29/2025" },
    { day: "January 15", date: "01/15/2026" },
    { day: "October 1", date: "10/01/2027" },
    { day: "February 29", date: "02/29/2027" },
    { day: "November 31", date: "11/31/2026" },
    { day: "December 15", date: "00/15/2027" },
    { date: "2026-12-29" },
    { date: "12/29/26" },
    {
      rowsOverride: [
        tr(1, `<td>${HEADING}</td>`),
        tr(2, `<td>Date:</td><td>12/29/2026</td>`),
        tr(3, `<td>Day:</td><td>December 29</td>`),
        tr(4, `<td>Recent Snowfall</td>`),
        tr(5, `<td>Base:</td><td>18&quot;</td>`),
        tr(6, `<td>Last 24 hours</td><td>0&quot;</td>`),
      ].join(""),
    },
  ];
  for (const c of cases) assert.equal(antelopeSource.parse(makePage(c)), null);
});

test("rejects ambiguous layout, extra value cells, bad Base values, and unrelated Base inserts", () => {
  const cases: FixtureOptions[] = [
    { recent: "Snowfall" },
    { recentExtra: `<td>18&quot;</td>` },
    { betweenRecentAndBase: tr(17, `<td></td><td></td>`) },
    { last24Row: tr(18, `<td>Last 48 hours</td><td>0&quot;</td>`) },
    { baseRow: "" },
    { baseRow: tr(17, `<td></td><td>Base:</td><td>18&quot;</td>`) },
    { baseRow: tr(17, `<td colspan="2">Base:</td><td>18&quot;</td>`) },
    { baseRow: tr(17, `<td>Base:</td><td>18&quot;</td><td>24&quot;</td>`) },
    { baseRow: tr(17, `<td>Base:</td><td>18&quot;</td><td>packed</td>`) },
    { afterLast24Rows: tr(20, `<td>Base:</td><td>20&quot;</td>`) },
    { afterLast24Rows: tr(20, `<td>Base</td><td>20&quot;</td>`) },
    { afterLast24Rows: tr(20, `<td>Base: 20&quot;</td><td></td>`) },
    { last24Row: tr(18, `<td>Last 24 hours</td><td>18&quot;</td><td>Base:</td>`) },
    { tableOverride: `<table><tr><td>Base:</td><td><tr><td>18&quot;</td></tr></td></tr></table>` },
  ];
  const badBaseValues = [
    "",
    "0&quot;",
    "601&quot;",
    "018&quot;",
    "-5&quot;",
    "18",
    "18 in",
    "18 inches",
    "18&#39;",
    "18.5&quot;",
    "18-24&quot;",
    "18&quot; packed",
    "~18&quot;",
    "18 &quot;",
    "18&rdquo;",
    "18&quot;&quot;",
  ];
  for (const c of cases) assert.equal(antelopeSource.parse(makePage(c)), null);
  for (const base of badBaseValues) assert.equal(antelopeSource.parse(makePage({ base })), null);
});

test("ignores and rejects script, style, comment, template, and noscript fake content", () => {
  const withFakeBlocks = makePage({
    extraBody: [
      `<!-- <table><tr><td>Base:</td><td>99&quot;</td></tr></table> -->`,
      `<script>const x = '<tr><td>Base:</td><td>99&quot;</td></tr>';</script>`,
      `<style>.x::after { content: "<tr><td>Base:</td><td>99\\"</td></tr>"; }</style>`,
      `<template><tr><td>Base:</td><td>99&quot;</td></tr></template>`,
      `<noscript><tr><td>Base:</td><td>99&quot;</td></tr></noscript>`,
    ].join(""),
  });
  assert.equal(antelopeSource.parse(withFakeBlocks)?.minIn, 18);

  const rejected: FixtureOptions[] = [
    { base: `1<!-- -->8&quot;` },
    { base: `<script>18&quot;</script>` },
    { base: `<style>18&quot;</style>` },
    { base: `<!-- 18&quot; -->` },
    { base: `<template>18&quot;</template>` },
    { base: `<noscript>18&quot;</noscript>` },
    { title: null, extraHead: `<!-- <title>${TITLE}</title> -->` },
    { ogUrlTag: null, extraHead: `<script>'<meta property="og:url" content="${OG_URL_ATTR}">'</script>` },
    { extraHead: `<script>/* unclosed` },
    { extraHead: `<!-- unclosed` },
  ];
  for (const c of rejected) assert.equal(antelopeSource.parse(makePage(c)), null);
});
