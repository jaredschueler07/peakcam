import assert from "node:assert/strict";
import test from "node:test";
import { albertaSources } from "./alberta";

const lakeUrl = "https://www.skilouise.com/snow-conditions/";
const banffUrl = "https://www.skibanff.com/the-mountain/mountain-report/current-conditions";
const now = new Date("2026-12-29T22:05:00Z");

function source(slug: string) {
  const found = albertaSources.find((s) => s.slug === slug);
  assert.ok(found, slug);
  return found;
}

const lake = `<html><head><title>Conditions &amp; Weather | Ski Louise</title>
  <link rel="canonical" href="${lakeUrl}"></head><body>
  <header>Base 140 cm</header>
  <section><h2>Upper Mountain Snowfall</h2><p>December 28, 2026 | 8:30 am</p>
  <ul><li>1 cm 0.39 in Overnight</li><li>2 cm 0.79 in Last 24 Hours</li><li>3 cm 1.18 in Last 48 Hours</li>
  <li>22 cm 8.66 in Last 7 days</li><li>82 cm 32.28 in Base</li><li>210 cm 82.68 in This Season</li></ul></section>
  <section><h2>Mid Mountain Snowfall</h2><p>December 29, 2026 | 9:47 am</p>
  <ul><li>0 cm 0.00 in Overnight</li><li>0 cm 0.00 in Last 24 Hours</li><li>0 cm 0.00 in Last 48 Hours</li>
  <li>19 cm 7.48 in Last 7 days</li><li>68 cm 26.77 in Base</li><li>191 cm 75.20 in This Season</li></ul></section>
  </body></html>`;

const banff = `<html><head><title>Current Conditions | Banff Sunshine Village Ski &amp; Snowboard Resort</title>
  <link rel="canonical" href="${banffUrl}"></head><body>
  <header>Base 200 cm</header>
  <p>Current Conditions Updated: Tuesday, December 29th, 2026 7:37 AM</p>
  <a href="/alerts">Sign up for Powder Alerts</a>
  <p>Weather updated: Monday, December 28th, 2026 6:00 PM</p>
  <h2>Upper Mountain Snow Report</h2><dl><dt>7 Day</dt><dd>45 cm 1 ft 6 in</dd>
  <dt>Base</dt><dd>129 cm 4 ft 3 in</dd><dt>Cumulative</dt><dd>253 cm 8 ft 4 in</dd></dl>
  <h2>Mid Mountain Snow Report</h2><dl><dt>7 Days</dt><dd>36 cm 1 ft 2 in</dd>
  <dt>Settled Base</dt><dd>95 cm 3 ft 1 in</dd><dt>Cumulative</dt><dd>237 cm 7 ft 9 in</dd></dl>
  <h2>Extended Forecast</h2><p>Forecast updated: Tuesday, December 29th, 2026 5:00 AM</p>
  </body></html>`;

test("Alberta sources map only verified official reports and reject conflicting identities", () => {
  assert.deepEqual(albertaSources.map(({ slug, url, feedUrl }) => [slug, url, feedUrl]), [
    ["lake-louise", lakeUrl, undefined],
    ["banff-sunshine", banffUrl, undefined],
  ]);
  for (const [slug, html, url] of [["lake-louise", lake, lakeUrl], ["banff-sunshine", banff, banffUrl]]) {
    const { parse } = source(slug);
    for (const bad of [
      html.replace(url, "https://example.com/"),
      html.replace("<title>", "<title>Other "),
      html.replace("</head>", '<meta property="og:url" content="https://example.com/"></head>'),
      "<!--" + html + "-->",
      "<script>" + html + "</script>",
      "<noscript>" + html + "</noscript>",
      "<template>" + html + "</template>",
      html + html,
      html + " ".repeat(1_000_000),
    ]) assert.equal(parse(bad, now), null, slug);
  }
});

test("Lake Louise uses only mid-mountain base with consistent imperial pairs and Edmonton time", () => {
  const { parse } = source("lake-louise");
  const expected = { minIn: 27, maxIn: 27, observedAt: "2026-12-29T15:47:00.000Z", label: "Mid-mountain" };
  assert.deepEqual(parse(lake, now), expected);
  assert.deepEqual(parse(lake), expected);
  assert.deepEqual(parse(lake.replace("68 cm 26.77 in", "1525 cm 600.39 in"), now), { ...expected, minIn: 600, maxIn: 600 });
  assert.deepEqual(parse(lake.replace("68 cm 26.77 in", "2 cm 0.79 in"), now), { ...expected, minIn: 1, maxIn: 1 });
  assert.equal(parse(lake, new Date("2026-12-29T15:46:59Z")), null);
  assert.equal(parse(lake, new Date("invalid")), null);
  for (const [old, replacement] of [
    ["Mid Mountain Snowfall", "Upper Mountain Snowfall"],
    ["</body>", "<section>Mid Mountain Snowfall</section></body>"],
    ["26.77 in Base", "26.77 in Summit"],
    ["75.20 in This Season", "75.20 in"],
    ["68 cm 26.77 in", "68 cm 27.77 in"],
    ["0 cm 0.00 in Overnight", "0 cm 0.01 in Overnight"],
    ["68 cm 26.77 in", "68 cm 26.77 cm"],
    ["68 cm 26.77 in", "68 in 26.77 in"],
    ["68 cm 26.77 in", "68 cm"],
    ["68 cm 26.77 in", "68.5 cm 26.97 in"],
    ["68 cm 26.77 in", "0 cm 0.00 in"],
    ["68 cm 26.77 in", "1 cm 0.39 in"],
    ["68 cm 26.77 in", "1526 cm 600.79 in"],
    ["December 29, 2026", "February 30, 2026"],
    ["December 29, 2026", "December 32, 2026"],
    ["9:47 am", "13:47 pm"],
    ["9:47 am", "0:47 am"],
    ["9:47 am", "9:60 am"],
    ["9:47 am", "9:47"],
    ["2026 | 9:47", "2026 9:47"],
    ["December 29, 2026 | 9:47 am", "March 8, 2026 | 2:30 am"],
    ["December 29, 2026 | 9:47 am", "November 2, 2025 | 1:30 am"],
  ]) assert.equal(parse(lake.replace(old, replacement), now), null, replacement);
});

test("Banff Sunshine uses only mid-mountain settled base, handles 0 in, and validates weekday/suffix/clock", () => {
  const { parse } = source("banff-sunshine");
  const expected = { minIn: 37, maxIn: 37, observedAt: "2026-12-29T13:37:00.000Z", label: "Mid-mountain" };
  assert.deepEqual(parse(banff, now), expected);
  assert.deepEqual(parse(banff), expected);
  assert.deepEqual(parse(banff.replace("36 cm 1 ft 2 in", "0 cm 0 in"), now), expected);
  assert.deepEqual(parse(banff.replace("36 cm 1 ft 2 in", "15 cm 6 in"), now), expected);
  assert.deepEqual(parse(banff.replace("95 cm 3 ft 1 in", "25 cm 10 in"), now), { ...expected, minIn: 10, maxIn: 10 });
  assert.deepEqual(parse(banff.replace("95 cm 3 ft 1 in", "30 cm 1 ft 0 in"), now), { ...expected, minIn: 12, maxIn: 12 });
  assert.deepEqual(parse(banff.replace("95 cm 3 ft 1 in", "1525 cm 50 ft 0 in"), now), { ...expected, minIn: 600, maxIn: 600 });
  assert.deepEqual(parse(banff.replace("95 cm 3 ft 1 in", "2 cm 1 in"), now), { ...expected, minIn: 1, maxIn: 1 });
  assert.equal(parse(banff, new Date("2026-12-29T13:36:59Z")), null);
  assert.equal(parse(banff, new Date("invalid")), null);

  const stampAfterSection = banff
    .replace("<p>Current Conditions Updated: Tuesday, December 29th, 2026 7:37 AM</p>\n  <a href=\"/alerts\">Sign up for Powder Alerts</a>", "")
    .replace("</body>", "<p>Current Conditions Updated: Tuesday, December 29th, 2026 7:37 AM</p><a href=\"/alerts\">Sign up for Powder Alerts</a></body>");
  assert.equal(parse(stampAfterSection, now), null);

  for (const [old, replacement] of [
    ["Mid Mountain Snow Report", "Upper Mountain Snow Report"],
    ["</body>", "<h2>Mid Mountain Snow Report</h2></body>"],
    ["Current Conditions Updated:", "Forecast updated:"],
    ["</body>", "<p>Current Conditions Updated:</p></body>"],
    ["Sign up for Powder Alerts", "Powder Alerts"],
    ["Settled Base", "Base"],
    ["7 Days", "7 Day"],
    ["95 cm 3 ft 1 in", "95 cm 3 ft 2 in"],
    ["95 cm 3 ft 1 in", "95 cm 3 ft 12 in"],
    ["95 cm 3 ft 1 in", "95 cm 37 in"],
    ["95 cm 3 ft 1 in", "95 cm 0 ft 37 in"],
    ["36 cm 1 ft 2 in", "15 cm 0 ft 6 in"],
    ["36 cm 1 ft 2 in", "36 cm 1 ft 3 in"],
    ["237 cm 7 ft 9 in", "237 cm 7 ft 10 in"],
    ["95 cm 3 ft 1 in", "95 in 3 ft 1 in"],
    ["95 cm 3 ft 1 in", "95 cm 3 ft 1 cm"],
    ["95 cm 3 ft 1 in", "0 cm 0 in"],
    ["95 cm 3 ft 1 in", "1 cm 0 in"],
    ["95 cm 3 ft 1 in", "1526 cm 50 ft 1 in"],
    ["Tuesday", "Monday"],
    ["29th", "29st"],
    ["29th", "29nd"],
    ["29th", "29"],
    ["December 29th", "February 30th"],
    ["7:37 AM", "13:37 PM"],
    ["7:37 AM", "0:37 AM"],
    ["7:37 AM", "7:60 AM"],
    ["7:37 AM", "7:37"],
    ["Tuesday, December 29th, 2026 7:37 AM", "Sunday, March 8th, 2026 2:30 AM"],
    ["Tuesday, December 29th, 2026 7:37 AM", "Sunday, November 2nd, 2025 1:30 AM"],
  ]) assert.equal(parse(banff.replace(old, replacement), now), null, replacement);
});
