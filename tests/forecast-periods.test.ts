import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ForecastTable } from "@/components/resort/ForecastTable";
import { applyBlendToPeriods, bucketIntoPeriods } from "@/lib/weather";
import type { ForecastPeriod } from "@/lib/types";

const evening: ForecastPeriod = {
  day: "Thu", date: "2026-12-31", period: "evening",
  condition: "light-snow", highTemp: 23, lowTemp: 12, feelsLike: -5,
  windSpeed: 13, windGust: 25, windDirection: "NW", snowInches: 1.5,
  precipProbability: 70, shortForecast: "Light snow becoming heavy later in the evening",
};

test("weather periods show the local dates, units and full outlook without JavaScript", () => {
  const html = renderToStaticMarkup(createElement(ForecastTable, { periods: [
    evening,
    { ...evening, day: "Fri", date: "2027-01-01", period: "morning" },
    { ...evening, day: "Fri", date: "2027-01-01", period: "afternoon" },
  ] }));
  for (const [date, label] of [["2026-12-31", "Dec 31"], ["2027-01-01", "Jan 1"]]) {
    const times = html.match(new RegExp(`<time[^>]*datetime="${date}">${label}</time>`, "gi"));
    assert.equal(times?.length, 2, "one date per day in each layout");
  }
  assert.match(html, /scope="rowgroup" rowSpan="2"/i);
  assert.match(html, /High \/ feels like \(°F\)/);
  assert.match(html, /23°F/);
  assert.match(html, /Wind from NW/);
  assert.match(html, /13 mph/);
  assert.match(html, /up to 25 mph/);
  assert.ok(html.includes(evening.shortForecast));
  assert.doesNotMatch(html, /<button|line-clamp|gusting/);
});

test("calm periods and undated legacy rows don't acquire a direction or a guessed date", () => {
  const html = renderToStaticMarkup(createElement(ForecastTable, { periods: [
    { ...evening, date: undefined, windSpeed: 0, windGust: 0, windDirection: "" },
  ] }));
  assert.match(html, /0 mph/);
  assert.doesNotMatch(html, /<time|Wind from|up to|Invalid Date/);
});

test("one remaining evening does not claim a whole day's snow as still to come", () => {
  const periods = applyBlendToPeriods([evening], { "2026-12-31": 11.6 });
  const html = renderToStaticMarkup(createElement(ForecastTable, { periods }));
  assert.equal((html.match(/11\.6″/g) ?? []).length, 2, "one daily total per layout");
  assert.equal((html.match(/full day/gi) ?? []).length, 2);
  assert.doesNotMatch(html, /width:100%/);
});

test("period estimates need all three complete buckets and a timing signal", () => {
  const hours = Array.from({ length: 18 }, (_, i) => ({
    time: `2026-12-31T${String(i + 6).padStart(2, "0")}:00:00-07:00`,
    temperature: 28, feelsLike: 17, windSpeed: 8, windDirection: "N",
    condition: "light-snow", shortForecast: "Snow", snowInches: i < 6 ? 1 : 0,
    precipProbability: 60,
  }));
  const outlook = (rows: typeof hours) => applyBlendToPeriods(bucketIntoPeriods(rows), { "2026-12-31": 9.5 });
  const complete = outlook(hours);
  assert.deepEqual(complete.map(p => p.snowInches), [9.5, 0, 0]);
  assert.ok(complete.every(p => p.dailySnowInches == null));
  for (const rows of [hours.slice(1), hours.slice(0, -1), hours.map(h => ({ ...h, snowInches: 0 }))]) {
    const partial = outlook(rows);
    assert.ok(partial.every(p => p.dailySnowInches === 9.5));
    const html = renderToStaticMarkup(createElement(ForecastTable, { periods: partial }));
    assert.match(html, /<td rowSpan="3"[^>]*>.*?9\.5″/i);
    assert.equal((html.match(/9\.5″/g) ?? []).length, 2, "the daily amount is not repeated in each period");
    assert.doesNotMatch(html, /3\.[12]″/);
  }
});
