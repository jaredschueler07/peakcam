import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { ForecastTable } from "@/components/resort/ForecastTable";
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
