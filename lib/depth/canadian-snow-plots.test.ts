import test from "node:test";
import assert from "node:assert/strict";
import { canadianSnowPlots } from "./canadian-snow-plots";

const [marmot, whitewater] = canadianSnowPlots;
function page(title: string, canonical: string, body: string) {
  return '<html><head><title>' + title + '</title><meta property="og:url" content="' + canonical + '"></head><body>' + body + '</body></html>';
}

test("Marmot uses the snow clock and centimeters independently of the temperature refresh", () => {
  const body = "Snow Report Updated <br> Dec. 29, 2026, 6:33 a.m. Last 24 Hours Trace 12 days 19 cm Snow Base 60 cm Season Total 126 cm Temp Report Updated every 10 minutes";
  const html = page("On Hill Weather Conditions | Marmot Basin Ski Resort", "//www.skimarmot.com/mountain/weather-conditions/", body);
  assert.deepEqual(marmot.parse(html), { minIn: 24, maxIn: 24, label: "Snow base", observedAt: "2026-12-29T12:33:00.000Z" });
  for (const bad of ["www.skimarmot.com", "Snow Report Updated", "6:33", "60 cm", "Last 24 Hours"]) {
    assert.equal(marmot.parse(html.replace(bad, "other")), null);
  }
  assert.equal(marmot.parse(html.replace("60 cm", "0 cm")), null);
  assert.equal(marmot.parse(html.replace("60 cm", "60 cm Snow Base 32 cm")), null);
});

test("Whitewater distinguishes the summit plot from snowfall and the plot clearing time", () => {
  const body = "Updated on Dec 29, 2026 at 05:49 The daily snow report is taken at the Summit weather plot at 1950m. Cleared at 3:30pm. 315 CM Total Snowfall 148 CM Current Base Snow report is taken at the 1950m Summit weather plot.";
  const html = page("Current Weather Conditions | Whitewater Mountain Resort", "https://whitewatermountainresort.com/conditions/", body);
  assert.deepEqual(whitewater.parse(html), {minIn: 58, maxIn: 58, label: "Summit plot (1950 m)", observedAt:"2026-12-29T12:49:00.000Z"});
  assert.equal(whitewater.parse(html.replace("05:49", "17:12"))?.observedAt, "2026-12-30T00:12:00.000Z");
  for (const bad of ["whitewatermountainresort.com", "1950m", "05:49", "148 CM", "Current Base"]) {
    assert.equal(whitewater.parse(html.replace(bad, "other")), null);
  }
});
