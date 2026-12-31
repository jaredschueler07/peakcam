import assert from "node:assert/strict";
import test from "node:test";
import { midwestSources } from "./midwest";
import { freshOfficialDepth } from "./public";

const now = new Date("2026-12-29T22:05:00Z");
const bySlug = new Map(midwestSources.map((s) => [s.slug, s]));
function html(slug: string, title: string, content: string, extra = "") {
  return `<html><head><title>${title}</title><link rel="canonical" href="${bySlug.get(slug)!.url}" />${extra}</head><body>${content}</body></html>`;
}

const pages: Record<string, string> = {
  "cascade-mountain": html("cascade-mountain", "Snow Report, Lift Status, & Trail Status – Cascade Mountain",
    'SNOW REPORT, LIFT STATUS, &amp; TRAIL STATUS <p>Updated: 12/29/26 6:30am</p> Reminder: cashless. New Snow 24 hrs 0" <p>Snow Base</p> 24-48” Today’s Hours 9a-10p'),
  "crystal-mountain-michigan": html("crystal-mountain-michigan", "Mountain Report | Crystal Mountain Michigan",
    'Mountain Report <h2>December 29, 2026</h2> Snowfall 24h Snowfall 0" Base Depth 16–24" Trail &amp; Lift Status'),
  "devils-head": html("devils-head", "Snow Report | Devil&#039;s Head Resort",
    "Slope & Snow Report Tuesday December 29th The 2026/27 ski season is underway. Today’s Mountain Report Trails Open: 13/30 Chairlifts Open: 3 Surface Lifts Open: 2 Base Depth: 24” New Snow (24 Hours): 0” Base depth is variable"),
  "granite-peak": html("granite-peak", "Snow &amp; Weather | Granite Peak",
    "Current Conditions Updated: Dec 29th - 4:03pm Snowfall Updated: Dec 29th - 4:00pm 24 Hours 0 in 0 cm 48 Hours 0 in 0 cm 7 Days 0 in 0 cm Base 36 in 91 cm Season Total 1 in 3 cm Weather Forecast 12 Hr Snow Weather High/Low Wind Tue Dec 29"),
  "lutsen": html("lutsen", "Snow &amp; Weather | Lutsen Mountains",
    "Current Conditions Updated: Dec 29th - 4:03pm Snowfall Updated: Dec 29th - 4:00pm 24 Hours 0 in 0 cm 48 Hours 0 in 0 cm 7 Days 0 in 0 cm Base 20 in 51 cm Season Total 1 in 3 cm Weather Forecast 12 Hr Snow Weather High/Low Wind Tue Dec 29"),
  "snowriver": html("snowriver", "Snow &amp; Weather | Snowriver Mountain Resort",
    "Current Conditions Updated: Dec 29th - 4:03pm Snowfall Updated: Dec 29th - 4:00pm 24 Hours 0 in 0 cm 48 Hours 0 in 0 cm 7 Days 0 in 0 cm Base 24 in 61 cm Season Total 1 in 3 cm Weather Forecast 12 Hr Snow Weather High/Low Wind Tue Dec 29"),
  "schuss-mountain": html("schuss-mountain", "Ski Conditions, Snow Reports - Michigan Ski Webcams : Shanty Creek Resort",
    "Tomorrow 38 ° Mostly Cloudy Base Depth 36 inches Schuss Mountain <h3>December 28, 2026</h3> Slopes open.",
    '<meta property="article:modified_time" content="2026-12-29T16:36:54+00:00" />'),
  "ski-brule": html("ski-brule", "Ski Brule Snow Report &amp; Ski Conditions | Michigan",
    'Snow Conditions Updated 8 hours ago 25° Cloudy 0" New Snow 36&quot; &#8211; 60&quot; Base Depth Surface UPDATE: December 28 &amp; 29, 2026 | Ski Brule – Iron River, Michigan Snowfall – Year To Date 4" Snowfall – Last 24hrs 0" Snowbase 36" – 60" Weather ❄️ Ski Brule Snow & Weather Update | December 28 & 29, 2026 Welcome!',
    '<meta property="article:modified_time" content="2026-12-29T14:09:13+00:00" />'),
  "welch-village": html("welch-village", "Snow Report and Open Runs | Welch Village",
    'Temp 34° Base 24" Updated Dec 29, 3:24 PM Snow Report 24″ base · 34° Snow report Dec 29, 3:24 PM Daily notes. Open runs Updated Tue, Dec 29, 3:24 pm Level Easiest'),
};

test("Boyne and Highlands use separate ReportPal alpine locations, never Nordic", () => {
  for (const [slug, name, inches] of [["boyne-mountain", "Boyne Mountain", "20"], ["the-highlands", "Boyne Highlands", "22"]]) {
    const parse = bySlug.get(slug)!.parse;
    const alpine = {
      name, baseLabel: "Base Depth", baseMinLabel: "Base Depth", baseMaxLabel: "Base Depth",
      base: { inches }, baseMin: { inches }, baseMax: { inches },
    };
    const nordic = { ...alpine, name: "Nordic" };
    const feed = (location: object[]) => JSON.stringify({
      name, units: "USC", updated: "2026-12-29T12:18:25Z", operations: { resortStatus: "Open" },
      currentConditions: { resortLocations: { location } },
    });
    assert.deepEqual(parse(feed([nordic, alpine])), { minIn: +inches, maxIn: +inches, observedAt: "2026-12-29T12:18:25Z", label: "Base" });
    assert.equal(parse(feed([nordic])), null);
    assert.equal(parse(feed([alpine, alpine])), null);
    assert.equal(parse(feed([alpine]).replace(name, "Other Resort")), null);
  }
});

const expected: [string, number, number, string, string?][] = [
  ["cascade-mountain", 24, 48, "2026-12-29T12:30:00.000Z"],
  ["crystal-mountain-michigan", 16, 24, "2026-12-29T05:00:00.000Z", "Base (date only)"],
  ["devils-head", 24, 24, "2026-12-29T06:00:00.000Z", "Base (date only)"],
  ["granite-peak", 36, 36, "2026-12-29T22:00:00.000Z"],
  ["lutsen", 20, 20, "2026-12-29T22:00:00.000Z"],
  ["snowriver", 24, 24, "2026-12-29T22:00:00.000Z"],
  ["schuss-mountain", 36, 36, "2026-12-28T05:00:00.000Z", "Base (date only)"],
  ["ski-brule", 36, 60, "2026-12-29T14:09:13.000Z"],
  ["welch-village", 24, 24, "2026-12-29T21:24:00.000Z"],
];

for (const [slug, minIn, maxIn, observedAt, label = "Base"] of expected) {
  test(`${slug} reads the resort's dated base and rejects wrong pages or duplicate reports`, () => {
    const { parse, url } = bySlug.get(slug)!;
    const content = pages[slug];
    const reading = parse(content, now);
    assert.deepEqual(reading, { minIn, maxIn, observedAt, label });
    const report = { official_depth: { ...reading!, url } };
    assert.ok(freshOfficialDepth(report, new Date(observedAt)));
    assert.equal(Boolean(freshOfficialDepth(report, now)), slug !== "schuss-mountain");
    assert.equal(parse(content.replace(url, "https://example.com/wrong"), now), null);
    assert.equal(parse(content.replace(/<title>.*?<\/title>/, "<title>Another resort</title>"), now), null);
    assert.equal(parse(content.replace("<body>", "<body><script>").replace("</body>", "</script></body>"), now), null);
    assert.equal(parse(content.replace("</body>", content + "</body>"), now), null);
    assert.equal(parse("", now), null);
  });
}

function rejects(slug: string, mutations: [string, string][]) {
  for (const [from, to] of mutations) {
    assert.ok(pages[slug].includes(from));
    assert.equal(bySlug.get(slug)!.parse(pages[slug].replace(from, to), now), null, `${slug}: ${from} → ${to}`);
  }
}

test("ranges require explicit inches and both endpoints, with no ceiling, qualifier or clipping", () => {
  rejects("cascade-mountain", ["48–24”", "24-48", "up to 48”", "24”+", "24 to 48 cm", "24” -", "0”", "601”", "24.5”"].map((x) => ["24-48”", x]));
  rejects("crystal-mountain-michigan", [["16–24\"", "16-24 cm"], ["December 29, 2026", "December 29"], ["Michigan", "Washington"]]);
  rejects("schuss-mountain", [["Schuss Mountain", "Nordic Trails"], ["December 28, 2026", "February 29, 2026"], ["36 inches", "36"]]);
});

test("Cascade uses US dates, observes DST, and rejects invalid or ambiguous clocks", () => {
  const slug = "cascade-mountain";
  rejects(slug, [["12/29/26", "2/30/26"], ["6:30am", "6:30pm EST"], ["12/29/26 6:30am", "11/1/26 1:30am"]]);
  const summer = pages[slug].replace("12/29/26 6:30am", "06/01/2026 6:30pm");
  assert.equal(bySlug.get(slug)!.parse(summer)?.observedAt, "2026-06-01T23:30:00.000Z");
});

test("yearless reports need today's matching local calendar day, weekday and corroborating data", () => {
  for (const slug of ["devils-head", "welch-village", "granite-peak"]) {
    const parse = bySlug.get(slug)!.parse;
    assert.equal(parse(pages[slug]), null);
    assert.equal(parse(pages[slug], new Date("invalid")), null);
    assert.equal(parse(pages[slug], new Date("2026-12-30T06:00:00Z")), null);
    assert.ok(parse(pages[slug], new Date("2026-12-30T05:59:00Z")));
  }
  rejects("devils-head", [["Tuesday", "Wednesday"], ["2026/27", "2025/26"], ["24”", "up to 24”"]]);
  rejects("granite-peak", [["Tue Dec 29", "Wed Dec 29"], ["91 cm", "12 cm"], ["4:00pm", "4:20pm"], ["Dec 29th - 4:00pm", "Dec 28th - 4:00pm"]]);
  rejects("welch-village", [["Tue,", "Wed,"], ["24″", "24°"], ["Base 24\"", "Base 25\""], ["3:24 pm", "3:25 pm"]]);
});

test("Ski Brule requires matching ranges, dated report and publication time supported by visible age", () => {
  rejects("ski-brule", [
    ["8 hours ago", "4 hours ago"], ["8 hours ago", "recently"], ["article:modified_time", "article:published_time"],
    ["2026-12-29T14:09:13", "2026-12-27T14:09:13"], ["December 28 &amp; 29", "December 27 &amp; 29"],
    ['36" – 60"', '36" – 58"'], ["Snowbase", "Fresh powder"], ["UPDATE:", "EVENT:"],
  ]);
  assert.equal(bySlug.get("ski-brule")!.parse(pages["ski-brule"]), null);
});

test("Ski Brule accepts matching consecutive three-day reports and keeps the actual publication time", () => {
  const parse = bySlug.get("ski-brule")!.parse;
  const fetched = new Date("2026-12-31T01:05:00Z");
  const report = pages["ski-brule"]
    .replace("8 hours ago", "11 hours ago")
    .replace("2026-12-29T14:09:13", "2026-12-30T14:00:06")
    .replace(/28 &(?:amp;)? 29/g, "28, 29 &amp; 30");
  const expected = { minIn: 36, maxIn: 60, observedAt: "2026-12-30T14:00:06.000Z", label: "Base" };
  assert.deepEqual(parse(report, fetched), expected);
  assert.deepEqual(parse(report.replace(/28, 29 &amp; 30/g, "30"), fetched), expected);
  for (const invalid of ["27, 29 & 30", "28, 30 & 31", "30, 30 & 31", "30, 31 & 32", "27, 28 & 29", "27, 28, 29 & 30"]) {
    assert.equal(parse(report.replace(/28, 29 &amp; 30/g, invalid), fetched), null, invalid);
  }
  for (const invalid of [
    report.replace("28, 29 &amp; 30", "29 &amp; 30"),
    report.replace("11 hours ago", "5 hours ago"),
    report.replace("Snowbase 36", "Snowbase 34"),
    report.replace("Base Depth Surface", "Base Depth Lifts & Trails 0 of 17 Trails Open"),
    report.replace("Surface", "Surface Closed for the season"),
    report.replace("Welcome!", "Ski Brule Snow & Weather Update | December 27, 2026"),
  ]) assert.equal(parse(invalid, fetched), null);
  assert.equal(parse(report, new Date("2026-12-30T13:30:00Z")), null);
});
