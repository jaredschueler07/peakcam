import assert from "node:assert/strict";
import { test } from "node:test";
import { northeastSources } from "./northeast";
import { syncOfficialDepths } from "./sync";

function source(slug: string) {
  const found = northeastSources.find(s => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

function page(title: string, body: string, meta = "") {
  return "<html><head><title>" + title + "</title>" + meta + "</head><body>" + body + "</body></html>";
}

const gunstockDate = '<dl class="date-info d-flex"><dt class="me-2">Updated</dt><dd>1/13/2027 04:08pm</dd></dl>';
const gunstockDepth = '<section id="snowConditions" class="SnowReport-section"><dl><dt>Base Depth</dt><dd>10 - 24&quot;</dd></dl></section>';
const gunstock = page("Daily Trail and Lift Conditions and Snow Report | Gunstock", gunstockDate + gunstockDepth);
const ragged = page("Mountain Report: Recent Snowfall and Surface Conditions - Ragged Mountain Resort",
  '<div class="title-date"><h5 class="card-title event-date">Flurries</h5><span>01/13/2027 7:00am</span></div>' +
  '<div class="snow-text"><h6>Last 24 hrs.</h6><h3>3”</h3></div>' +
  '<div class="snow-text"><h6>Current Base</h6><h3>17-36”</h3></div>' +
  '<div class="snow-text"><h6>Season Total</h6><h3>80”</h3></div>');
const modified = '<meta property="article:modified_time" content="2027-01-13T18:25:36+00:00" />';
const wachusett = page("Snow Report - Wachusett Mountain",
  '<p class="snowreportpage__hero-section__lastupdated"><strong>LAST UPDATED:</strong> <span>Wednesday, 1:30 PM</span></p>' +
  '<div class="snowreportpage__hero-section__conditions__item"><div><strong>5-9”</strong></div><div>Base Depth</div></div>', modified);
const holimont = page("HoliMont Slope Report: Snow Conditions and SnowCam",
  '<h2 class="elementor-heading-title">Wednesday, January 13th, 2027 &#8211; Day 12</h2>' +
  '<p class="elementor-heading-title">Average Base Depth: 6"-12"</p>');
const kissing = page("Slope Conditions | Kissing Bridge Resort",
  '<h4>Snowfall</h4><h4>Last 24 Hours</h4><div>2</div><div>&quot;</div>' +
  '<h4>Base Depth</h4><div>14</div><div>&quot;-</div><div>14</div><div>&quot;</div>' +
  '<h5><strong>Saturday, December 26, 2026</strong></h5>');

test("Gunstock uses the snow conditions measure and validates the Eastern report clock", () => {
  const parse = source("gunstock").parse;
  assert.deepEqual(parse(gunstock), { minIn: 10, maxIn: 24, observedAt: "2027-01-13T21:08:00.000Z", label: "Base" });
  assert.equal(parse(gunstock.replace("1/13/2027 04:08pm", "7/4/2026 12:00am"))?.observedAt, "2026-07-04T04:00:00.000Z");
  for (const date of ["", "01/13 04:08pm", "1/13/2027 00:08pm", "2/29/2027 07:45am", "3/8/2026 2:05am", "11/1/2026 1:35am"]) {
    assert.equal(parse(gunstock.replace("1/13/2027 04:08pm", date)), null, date);
  }
  assert.equal(parse(gunstock.replace(gunstockDate, gunstockDate + gunstockDate)), null);
  assert.equal(parse(gunstock.replace("snowConditions", "weather")), null);
  for (const value of ['7 - 3"', '0-4"', "7 - 12", "7-12 cm", '9 cm - 11"', '3.5-4"', '601"', "N/A"]) {
    assert.equal(parse(gunstock.replace("10 - 24&quot;", value)), null, value);
  }
});

test("Ragged isolates Current Base from recent and seasonal snowfall", () => {
  const parse = source("ragged-mountain").parse;
  assert.deepEqual(parse(ragged), { minIn: 17, maxIn: 36, observedAt: "2027-01-13T12:00:00.000Z", label: "Base" });
  assert.equal(parse(ragged.replace("Current Base", "Last 48 hrs.")), null);
  assert.equal(parse(ragged.replace("title-date", "weather-date")), null);
  assert.equal(parse(ragged.replace("17-36”", "20&#8243;"))?.maxIn, 20);
});

test("Wachusett requires a matching local weekday and clock close to the article edit", () => {
  const parse = source("wachusett").parse;
  assert.deepEqual(parse(wachusett), { minIn: 5, maxIn: 9, observedAt: "2027-01-13T18:30:00.000Z", label: "Base" });
  assert.equal(parse(wachusett.replace("Wednesday", "WEDNESDAY"))?.minIn, 5);
  for (const bad of [
    wachusett.replace("Wednesday", "Thursday"), wachusett.replace("1:30 PM", "1:41 PM"),
    wachusett.replace(modified, ""), wachusett.replace(modified, modified + modified),
    wachusett.replace("+00:00", ""), wachusett.replace("Base Depth", "Last 24 Hours"),
    wachusett.replace("2027-01-13T18:25:36", "2027-01-14T05:05:00").replace("1:30 PM", "11:55 PM"),
  ]) assert.equal(parse(bad), null);
});

test("Wachusett never dates Wednesday's base from the fetch or the UTC weekday of a Tuesday edit", () => {
  const parse = source("wachusett").parse;
  const report = wachusett.replace("2027-01-13T18:25:36", "2026-12-29T18:25:36")
    .replace("1:30 PM", "9:50 AM").replace("5-9”", "4-6”");
  for (const fetched of ["2026-12-30T15:30:00Z", "2027-01-06T15:30:00Z"]) {
    assert.equal(parse(report, new Date(fetched)), null);
  }
  const lateTuesday = report.replace("2026-12-29T18:25:36", "2026-12-30T02:50:00").replace("9:50 AM", "9:50 PM");
  assert.equal(parse(lateTuesday, new Date("2026-12-31T02:55:00Z")), null);
  assert.deepEqual(parse(report.replace("2026-12-29T18:25:36", "2026-12-30T14:50:00")), {
    minIn: 4, maxIn: 6, observedAt: "2026-12-30T14:50:00.000Z", label: "Base",
  });
});

test("HoliMont preserves the average designation and anchors its dated report to local midnight", () => {
  const parse = source("holimont").parse;
  assert.deepEqual(parse(holimont), { minIn: 6, maxIn: 12, observedAt: "2027-01-13T05:00:00.000Z", label: "Average base (date only)" });
  assert.equal(parse(holimont.replace("Wednesday", "Sunday")), null);
  assert.equal(parse(holimont.replace("January 13th, 2027", "January 13th")), null);
  assert.equal(parse(holimont.replace("Average Base", "Summit Base")), null);
});

test("Kissing Bridge keeps the report day and dry-run sync rejects stale or future readings", async () => {
  const report = source("kissing-bridge");
  assert.deepEqual(report.parse(kissing), { minIn: 14, maxIn: 14, observedAt: "2026-12-26T05:00:00.000Z", label: "Base (date only)" });
  assert.equal(report.parse(kissing.replace("Saturday, ", "")), null);
  assert.equal(report.parse(kissing.replace("Base Depth", "Season Total")), null);
  const check = (now: string) => syncOfficialDepths({
    sources: [report], dryRun: true, domainDelayMs: 0, now: () => new Date(now), log() {},
    fetchImpl: async url => String(url).endsWith("/robots.txt")
      ? new Response("User-agent: *\nAllow: /", { headers: { "Content-Type": "text/plain" } })
      : new Response(kissing, { headers: { "Content-Type": "text/html" } }),
  });
  assert.equal((await check("2026-12-27T17:00:00Z")).dryRunOk, 1);
  assert.equal((await check("2026-12-27T17:00:01Z")).failuresByReason.stale, 1);
  assert.equal((await check("2026-12-25T17:00:00Z")).failuresByReason.invalid_data, 1);
});

test("HTML sources reject cross-resort pages, duplicate measures, hidden reports and oversized input", () => {
  for (const [slug, html] of Object.entries({ gunstock, "ragged-mountain": ragged, holimont, wachusett, "kissing-bridge": kissing })) {
    const parse = source(slug).parse;
    assert.equal(parse(html.replace(/<title>.*?<\/title>/, "<title>Other Mountain</title>")), null, slug);
    assert.equal(parse(html.replace("</body>", "<p>Current Base Depth 99”</p></body>")), null, slug);
    assert.equal(parse("<!--" + html + "-->"), null, slug);
    assert.equal(parse("<script>" + html + "</script>"), null, slug);
    assert.equal(parse(html + " ".repeat(1_000_000)), null, slug);
  }
});

test("Pats Peak uses the report UTC timestamp, never a lift clock or new snow field", () => {
  const parse = source("pats-peak").parse;
  const make = (changes: Record<string, unknown> = {}) => JSON.stringify({
    Lifts: [{ Name: "Hurricane Quad Chair", UpdatedOn: "2027-01-13T17:06:13Z" }],
    Report: { Status: "Open", DepthMin: 7, DepthMax: 20, NewSnowPast24HoursMax: 2, UpdatedOn: "2027-01-12T16:36:56.2770192", ...changes },
  });
  assert.deepEqual(parse(make()), { minIn: 7, maxIn: 20, observedAt: "2027-01-12T16:36:56.277Z", label: "Base" });
  assert.equal(parse(make({ UpdatedOn: "2027-01-12T11:36:56-05:00" }))?.observedAt, "2027-01-12T16:36:56.000Z");
  assert.equal(parse(make({ Content: "x".repeat(1_000_001) })), null);
  for (const override of [
    { DepthMin: 0 }, { DepthMax: "24" }, { DepthMin: 21 }, { DepthMax: 9.5 },
    { Status: "Closed" }, { UpdatedOn: null }, { UpdatedOn: "2027-02-29T08:00:00" },
  ]) assert.equal(parse(make(override)), null);
  assert.equal(parse(make().replace("Hurricane Quad Chair", "Other Lift")), null);
  assert.equal(parse("{"), null);
});

test("Sunday River only accepts its own open, consistent ReportPal location", () => {
  const parse = source("sunday-river").parse;
  const loc = {
    name: "SUNDAY RIVER", baseLabel: "Base Depth", baseMinLabel: "Base Depth", baseMaxLabel: "Base Depth",
    base: { inches: "21" }, baseMin: { inches: "21" }, baseMax: { inches: "21" },
  };
  const make = (changes = {}) => JSON.stringify({
    name: "Sunday River", units: "USC", updated: "2027-01-13T12:30:00Z", operations: { resortStatus: "OPEN" },
    currentConditions: { resortLocations: { location: [{ ...loc, ...changes }] } },
  });
  assert.deepEqual(parse(make()), { minIn: 21, maxIn: 21, observedAt: "2027-01-13T12:30:00Z", label: "Base" });
  assert.equal(parse(make({ name: "Summit" })), null);
  assert.equal(parse(make({ baseMin: { inches: "0" } })), null);
  assert.equal(parse(make({ baseMax: { inches: "40" } })), null);
  assert.equal(parse(make().replace("OPEN", "Closed")), null);
  assert.equal(parse(make().replace("USC", "metric")), null);
});
