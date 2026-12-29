import assert from "node:assert/strict";
import test from "node:test";
import { canadaSources } from "./canada";

const sunUrl = "https://www.sunpeaksresort.com/ski-ride/weather-conditions-cams/weather-snow-report";
const horseUrl = "https://horseshoeresort.com/ski-report-trails/";
const bigWhiteUrl = "https://www.bigwhite.com/daily-snow-report";
const seymourUrl = "https://mtseymour.ca/the-mountain/todays-conditions-hours";
const now = new Date("2026-12-29T22:05:00Z");

function source(slug: string) {
  const found = canadaSources.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

const sun = `<html><head><title>Weather &amp; Snow Report | Sun Peaks Resort</title>
  <link rel="canonical" href="${sunUrl}"></head><body>
  <div id="snow-conditions" class="snow-conditions weather">
  <h2>Snow Conditions</h2><p class="mice-type">Updated December 29th at 2:56pm</p>
  <ul class="list-snow"><li>24 Hr 12 cm</li></ul>
  <h3>Snow Base</h3><ul class="list-snow snow-base">
  <!-- <li>1 Hr 0 cm</li> --><li><h4>Mid Mountain</h4><span>90</span><span>cm</span></li>
  <li><h4>Alpine</h4>95 cm</li></ul></div></body></html>`;

const horse = `<html><head><title>Ski Report &amp; Trail Maps - Horseshoe Valley Resort - Barrie Ontario</title>
  <link rel="canonical" href="${horseUrl}"></head><body>
  <div class="updated">Updated: Tuesday, December 29, 2026</div>
  <section  class="report report-alpine"><div class="content"><h1>Alpine</h1>
  <dl class="report-list"><dt>Conditions</dt><dd>Machine Groomed Granular</dd>
  <dt>Base Depth</dt><dd>30 cm</dd></dl></div></section>
  <section class="report report-nordic"><dt>Base Depth</dt><dd>60 cm</dd></section></body></html>`;

const cape = (changes: Record<string, unknown> = {}) => JSON.stringify({
  timezone: "America/Halifax", updated: "2026-12-29T13:42:21-04:00", generated: "2026-12-29T18:06:00-04:00",
  lifts: { items: [{ slug: "atlantic-gondola", name: "Atlantic Gondola" }] },
  mountain: { status: "open", open_now: false }, snow: { base: 50, h24: 0 }, ...changes,
});

test("Canadian sources map only verified official reports and reject conflicting identities", () => {
  assert.deepEqual(canadaSources.map(({slug, url, feedUrl}) => [slug, url, feedUrl]), [
    ["big-white", bigWhiteUrl, undefined], ["mt-seymour", seymourUrl, undefined],
    ["horseshoe-resort", horseUrl, undefined], ["sun-peaks", sunUrl, undefined],
    ["cape-smokey", "https://www.capesmokey.ca/conditions/", "https://www.capesmokey.ca/api/operations.php"],
  ]);
  for (const [slug, html, url] of [["horseshoe-resort", horse, horseUrl], ["sun-peaks", sun, sunUrl]]) {
    const { parse } = source(slug);
    for (const bad of [
      html.replace(url, "https://example.com/"), html.replace("<title>", "<title>Other "),
      html.replace("</head>", '<meta property="og:url" content="https://example.com/"></head>'),
      "<!--" + html + "-->", "<script>" + html + "</script>", html + html, html + " ".repeat(1_000_000),
    ]) assert.equal(parse(bad, now), null);
  }
});

test("Big White requires the dated alpine base and matching metric and imperial values", () => {
  const { parse } = source("big-white");
  const html = '<head><link rel="canonical" href="' + bigWhiteUrl.replace("https:", "http:") +
    '"><title>Daily Snow Report | Big White Ski Resort Ltd.</title></head><body>Last Updated: December 29th, 2026 15:31 PM MST ' +
    'New Snow 1 cm Alpine snow Base 107&nbsp;cm Cumulative snowfall 170 cm Alpine snow Base 42 in Cumulative snowfall 67 in</body>';
  assert.deepEqual(parse(html), {minIn:42, maxIn:42, observedAt:"2026-12-29T22:31:00.000Z", label:"Alpine"});
  for (const [from, to] of [["PM", "AM"], ["MST", "PST"], ["29th", "29st"], ["107", "170"], ["42 in", "42 cm"],
    ["15:31", "25:31"], ["bigwhite.com", "example.com"], ["107", "0"], ["Alpine snow Base", "Alpine snow"]]) {
    assert.equal(parse(html.replace(from, to)), null, from);
  }
});

test("Mt Seymour uses at-the-base snow only on the matching local day", () => {
  const { parse } = source("mt-seymour");
  const html = '<head><link rel="canonical" href="' + seymourUrl +
    '"><title>Today&#039;s Conditions &amp; Hours | Vancouver&#039;s Mt Seymour</title></head><body>' +
    "Today's Conditions &amp; Hours Last Updated: Tue Dec 29 @ 03:52pm 5 cm 48hr Snowfall " +
    "155 cm At The Summit 126 cm At The Base 243 cm This Season</body>";
  const check = new Date("2026-12-30T01:30:00Z");
  assert.deepEqual(parse(html, check), {minIn:50, maxIn:50, label:"Base", observedAt:"2026-12-29T22:52:00.000Z"});
  for (const [from, to] of [["Tue", "Wed"], ["29", "28"], ["126", "0"], ["126 cm", "126 in"], ["At The Base", "Year To Date"]]) {
    assert.equal(parse(html.replace(from, to), check), null);
  }
  assert.equal(parse(html, now), null);
  assert.equal(parse(html, new Date("2026-12-30T08:00:00Z")), null);
  assert.equal(parse(html), null);
});

test("Sun Peaks keeps mid-mountain distinct from alpine and requires the local report day and clock", () => {
  const { parse } = source("sun-peaks");
  const expected = { minIn: 35, maxIn: 35, observedAt: "2026-12-29T21:56:00.000Z", label: "Mid-mountain" };
  assert.deepEqual(parse(sun, now), expected);
  assert.deepEqual(parse(sun, new Date("2026-12-30T02:00:00Z")), expected);
  assert.equal(parse(sun), null);
  assert.equal(parse(sun, new Date("2026-12-30T07:00:00Z")), null);
  for (const [old, replacement] of [
    ["December 29th", "November 29th"], ["29th", "28th"], ["29th", "29st"], ["2:56pm", "4:56pm"],
    ["Mid Mountain", "Mid Mountain 85 cm Mid Mountain"], ["Mid Mountain", "Alpine"], ["90", "0"],
    ["<span>cm</span>", ""], ["Snow Base", "Snowfall"], ["90", "90-95"],
  ]) assert.equal(parse(sun.replace(old, replacement), now), null, replacement);
});

test("Horseshoe uses only the alpine base and ages from the beginning of the Ontario report date", () => {
  const { parse } = source("horseshoe-resort");
  const day = { observedAt: "2026-12-29T05:00:00.000Z", label: "Alpine (date only)" };
  assert.deepEqual(parse(horse), { minIn: 12, maxIn: 12, ...day });
  assert.deepEqual(parse(horse.replace("30 cm", "25–50 cm")), { minIn: 10, maxIn: 20, ...day });
  for (const cm of ["", "--", "0 cm", "2-1 cm", "50–25 cm", "10 cm-20", "12 in", "20", "3.5 cm", "4000 cm"]) {
    assert.equal(parse(horse.replace("30 cm", cm)), null, cm);
  }
  for (const bad of [
    horse.replace("Tuesday", "Monday"), horse.replace("December 29", "February 31"), horse.replace("Updated:", ""),
    horse.replace("Machine Groomed Granular", "Closed"), horse.replace("report-alpine", "report-nordic"),
    horse.replace("</dl>", "<dt>Base Depth</dt><dd>50 cm</dd></dl>"),
  ]) assert.equal(parse(bad), null);
});

test("Cape Smokey requires the operator update, Atlantic timezone, recognizable lift and positive metric base", () => {
  const { parse } = source("cape-smokey");
  assert.deepEqual(parse(cape()), { minIn: 20, maxIn: 20, observedAt: "2026-12-29T17:42:21.000Z", label: "Base" });
  for (const updated of [undefined, null, "", "2026-12-29T13:42:21", "2026-12-29T24:00:00-04:00", "2026-12-29T13:42:21-05:00"]) {
    assert.equal(parse(cape({ updated })), null);
  }
  for (const base of [undefined, null, true, {}, [50], -10, 0, 50.5, "50", "50 cm", 5000]) {
    assert.equal(parse(cape({ snow: { base, h24: 5 } })), null);
  }
  for (const bad of [
    "{", "[]", cape({ timezone: "America/Toronto" }), cape({ mountain: { status: "closed" } }),
    cape({ lifts: { items: [] } }), cape().replace("Atlantic Gondola", "Other Lift"), cape().replace("atlantic-gondola", "other-lift"),
  ]) assert.equal(parse(bad), null);
});
