import assert from "node:assert/strict";
import test from "node:test";
import { vailSources } from "./vail";

type Row = readonly [slug: string, url: string, id: number, zone: string, updated: string, iso: string, depth: string, cm: string, label: string, summit?: boolean];
const ROWS: readonly Row[] = [
  ["heavenly", "https://www.skiheavenly.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 50, "America/Los_Angeles", "Updated December 23, 2026 at 6:49 AM PST", "2026-12-23T14:49:00.000Z", "38", "96", "Base"],
  ["breckenridge", "https://www.breckenridge.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 4, "America/Denver", "Updated December 23, 2026 at 5:24 AM MST", "2026-12-23T12:24:00.000Z", "21", "53", "Base"],
  ["stowe", "https://www.stowe.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 85, "America/New_York", "Updated December 23, 2026 at 5:38 AM EST", "2026-12-23T10:38:00.000Z", "12", "30", "Base"],
  ["vail", "https://www.vail.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 1, "America/Denver", "Updated December 23, 2026 at 5:40 AM MST", "2026-12-23T12:40:00.000Z", "29", "73", "Mid-Vail"],
  ["northstar", "https://www.northstarcalifornia.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 51, "America/Los_Angeles", "Updated December 23, 2026 at 6:18 AM PST", "2026-12-23T14:18:00.000Z", "20", "50", "Base", true],
  ["hunter", "https://www.huntermtn.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 73, "America/New_York", "Updated December 23, 2026 at 7:03 AM EST", "2026-12-23T12:03:00.000Z", "18", "45", "Base"],
  ["park-city", "https://www.parkcitymountain.com/the-mountain/mountain-conditions/weather-report.aspx", 53, "America/Denver", "Updated December 23, 2026 at 5:20 AM MST", "2026-12-23T12:20:00.000Z", "39", "99", "Base"],
  ["beaver-creek", "https://www.beavercreek.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 2, "America/Denver", "Updated December 23, 2026 at 5:41 AM MST", "2026-12-23T12:41:00.000Z", "25", "63", "Base"],
  ["wildcat", "https://www.skiwildcat.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 44, "America/New_York", "Updated December 21, 2026 at 6:00 PM EST", "2026-12-21T23:00:00.000Z", "12", "30", "Base"],
];
const [breckRow, vailRow] = [ROWS[1], ROWS[3]];
const bySlug = (slug: string) => { const s = vailSources.find((x) => x.slug === slug); assert.ok(s, slug); return s; };
interface Opts { canon?: string | null; og?: string | null; tz?: string | null; noSettings?: boolean; settings?: Record<string, unknown>; data?: Record<string, unknown>; tag?: string; extra?: string; }
function makeHtml([, url, id, zone, updated, , depth, cm, , summit = false]: Row, o: Opts = {}): string {
  const settings = { BaseDepth: true, HideSnowReport: false, UseSummitSnowReadings: summit, SnowAndWebcamResortId: id, ...o.settings };
  const data = { OverallSnowConditions: "Snow Groomed", OvernightSnowfall: { Inches: "4" }, BaseDepth: { Inches: depth, Centimeters: cm }, LastUpdatedText: updated, ...o.data };
  const [canon, og, tz] = [o.canon === undefined ? url : o.canon, o.og === undefined ? url : o.og, o.tz === undefined ? zone : o.tz];
  return [
    "<html><head>", canon ? `<link rel="canonical" href="${canon}" />` : "", og ? `<meta property="og:url" content="${og}" />` : "", "</head><body>",
    o.extra ?? "", o.tag ?? '<script type="module">',
    o.noSettings ? "" : `    FR.snowReportSettings = ${JSON.stringify(settings)};`,
    `    FR.snowReportData = ${JSON.stringify(data)};`, "</script>",
    tz ? `<ul id="forecast_1" data-time-zone="${tz}"></ul>` : "", "</body></html>",
  ].join("\n");
}

test("exports nine resorts including wildcat and parses valid fixtures", () => {
  assert.deepEqual(vailSources.map((s) => [s.slug, s.url]), ROWS.map((r) => [r[0], r[1]]));
  for (const r of ROWS) assert.deepEqual(bySlug(r[0]).parse(makeHtml(r)), { minIn: Number(r[6]), maxIn: Number(r[6]), observedAt: r[5], label: r[8] }, r[0]);
  assert.deepEqual(bySlug("vail").parse(makeHtml(vailRow, { canon: vailRow[1].replace("www.", ""), og: null, data: { BaseDepth: { Inches: 29 } } })), { minIn: 29, maxIn: 29, observedAt: vailRow[5], label: "Mid-Vail" });
  assert.deepEqual(bySlug("vail").parse(makeHtml(vailRow, { data: { BaseDepth: { Inches: "29", Centimeters: "74" } } })), { minIn: 29, maxIn: 29, observedAt: vailRow[5], label: "Mid-Vail" });
});

test("rejects wrong site, missing settings, and conflicting metadata", () => {
  const vail = bySlug("vail");
  const cases: [string, string][] = [
    ["other resort", makeHtml(breckRow)], ["wrong id", makeHtml(vailRow, { settings: { SnowAndWebcamResortId: 4 } })],
    ["string id", makeHtml(vailRow, { settings: { SnowAndWebcamResortId: "1" } })], ["missing settings", makeHtml(vailRow, { noSettings: true })],
    ["wrong canon", makeHtml(vailRow, { canon: breckRow[1] })], ["http canon", makeHtml(vailRow, { canon: vailRow[1].replace("https:", "http:") })],
    ["wrong path", makeHtml(vailRow, { canon: "https://www.vail.com/" })], ["wrong og:url", makeHtml(vailRow, { og: breckRow[1] })],
    ["wrong tz", makeHtml(vailRow, { tz: "America/New_York" })],
    ["dup canon", makeHtml(vailRow).replace("</head>", `<link rel="canonical" href="${breckRow[1]}" /></head>`)],
  ];
  for (const [name, html] of cases) assert.equal(vail.parse(html), null, name);
});

test("rejects placeholders, closed flags, invalid depth/cm, and bad timestamps", () => {
  const vail = bySlug("vail");
  const bads: [string, Opts][] = [
    ["zero str", { data: { BaseDepth: { Inches: "0", Centimeters: "0" } } }], ["zero num", { data: { BaseDepth: { Inches: 0 } } }],
    ["decimal str", { data: { BaseDepth: { Inches: "24.5", Centimeters: "62" } } }], ["decimal num", { data: { BaseDepth: { Inches: 24.5 } } }],
    ["negative", { data: { BaseDepth: { Inches: "-5" } } }], ["range", { data: { BaseDepth: { Inches: "20-30" } } }],
    ["units", { data: { BaseDepth: { Inches: '29"' } } }], ["missing depth", { data: { BaseDepth: undefined } }],
    ["bad cm", { data: { BaseDepth: { Inches: "29", Centimeters: "0" } } }], ["closed", { data: { OverallSnowConditions: "Closed for the Season" } }],
    ["n/a", { data: { OverallSnowConditions: "N/A" } }], ["dash", { data: { OverallSnowConditions: "--" } }],
    ["hidden", { settings: { HideSnowReport: true } }], ["base off", { settings: { BaseDepth: false } }],
    ["no date", { data: { LastUpdatedText: "Updated recently" } }], ["wrong tz", { data: { LastUpdatedText: "Updated December 23, 2026 at 5:40 AM EST" } }],
    ["spring gap", { data: { LastUpdatedText: "Updated March 8, 2026 at 2:30 AM MDT" } }], ["missing date", { data: { LastUpdatedText: undefined } }],
  ];
  for (const [name, opts] of bads) assert.equal(vail.parse(makeHtml(vailRow, opts)), null, name);
  assert.equal(vail.parse(makeHtml(vailRow, { data: { LastUpdatedText: "Updated November 1, 2026 at 1:30 AM MDT" } }))?.observedAt, "2026-11-01T07:30:00.000Z");
  assert.equal(vail.parse(makeHtml(vailRow, { data: { LastUpdatedText: "Updated November 1, 2026 at 1:30 AM MST" } }))?.observedAt, "2026-11-01T08:30:00.000Z");
});

test("rejects malformed/injected scripts and ignores commented lines safely", () => {
  const vail = bySlug("vail");
  const bads: [string, string][] = [
    ["error page", "<html><body>The system cannot process your request.</body></html>"], ["oversized", "x".repeat(2_000_001)],
    ["ld+json", makeHtml(vailRow, { tag: '<script type="application/ld+json">' })], ["src attr", makeHtml(vailRow, { tag: '<script src="https://www.vail.com/a.js">' })],
    ["dup data", makeHtml(vailRow, { extra: `<script>\n    FR.snowReportData = {"BaseDepth":{"Inches":"20"},"LastUpdatedText":"${vailRow[4]}"};\n</script>` })],
    ["dup settings", makeHtml(vailRow, { extra: `<script>\n    FR.snowReportSettings = {"SnowAndWebcamResortId":1,"HideSnowReport":false,"BaseDepth":true};\n</script>` })],
    ["trailing expr", makeHtml(vailRow).replace("};", "} || {};")], ["single quote", makeHtml(vailRow).replace('"OverallSnowConditions"', "'OverallSnowConditions'")],
    ["long line", makeHtml(vailRow, { data: { OverallSnowConditions: "a".repeat(17_000) } })],
    ["only comment", `<script>\n// FR.snowReportSettings = {"SnowAndWebcamResortId":1,"HideSnowReport":false,"BaseDepth":true};\n// FR.snowReportData = {"BaseDepth":{"Inches":"29"},"LastUpdatedText":"${vailRow[4]}"};\n</script>`],
  ];
  for (const [name, html] of bads) assert.equal(vail.parse(html), null, name);
  const benign = makeHtml(vailRow, { extra: '<!-- <script>\nFR.snowReportData = {"BaseDepth":{"Inches":"99"}};\n</script> -->\n<script>/* FR.snowReportData = {}; */\nconst s = "FR.snowReportData = {}";\nconst x = FR.snowReportData.BaseDepth;</script>' });
  assert.deepEqual(vail.parse(benign), { minIn: 29, maxIn: 29, observedAt: vailRow[5], label: "Mid-Vail" });
  const proto = `<script>\nFR.snowReportSettings = {"__proto__":{"HideSnowReport":false},"SnowAndWebcamResortId":1,"HideSnowReport":false,"BaseDepth":true};\nFR.snowReportData = {"__proto__":{"BaseDepth":{"Inches":"99"}},"BaseDepth":{"Inches":"29"},"LastUpdatedText":"${vailRow[4]}"};\n</script>`;
  assert.deepEqual(vail.parse(proto), { minIn: 29, maxIn: 29, observedAt: vailRow[5], label: "Mid-Vail" });
  for (const junk of ["", null, undefined, 42, {}]) assert.equal(vail.parse(junk as string), null);
  assert.equal(vail.parse(`<!-- ${makeHtml(vailRow)}`), null);
  for (const [name, html] of [
    ["unclosed comments", "<!--".repeat(20_000)],
    ["unclosed script attrs", "<script ".repeat(20_000)],
    ["unclosed script tags", "<script>".repeat(10_000)],
  ] as const) {
    const start = performance.now();
    assert.equal(vail.parse(html), null, name);
    assert.ok(performance.now() - start < 200, `${name} took too long`);
  }
});
