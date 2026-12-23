import { test } from "node:test";
import assert from "node:assert/strict";
import type { HourlyWeather } from "./types";
import { SNOW_KEYWORDS, applyBlendToPeriods, bucketIntoPeriods, estimateSnow, forecastToCondition, parseLocalParts, parseNwsForecastPeriods, windChill } from "./weather";

// ── parseLocalParts ───────────────────────────────────────────
// The whole point: read the wall clock the string was written in, never the
// server's. NWS hourly `startTime` carries the resort offset; Open-Meteo hours
// get one attached by lib/open-meteo.ts hourlyTime().

test("parseLocalParts reads hour, date and weekday from the string's own offset", () => {
  // 2026-11-02 is a Monday.
  assert.deepEqual(parseLocalParts("2026-11-02T06:00:00-07:00"), { hour: 6, dateKey: "2026-11-02", weekday: 1 });
  // 23:00 local is 06:00Z the next day — the UTC view must not leak in.
  assert.deepEqual(parseLocalParts("2026-11-02T23:00:00-07:00"), { hour: 23, dateKey: "2026-11-02", weekday: 1 });
  // Positive and half-hour offsets, seconds with a fraction, compact offset.
  assert.deepEqual(parseLocalParts("2026-01-01T00:00:00+05:30"), { hour: 0, dateKey: "2026-01-01", weekday: 4 });
  assert.deepEqual(parseLocalParts("2026-07-12T12:00:00.000-03:00"), { hour: 12, dateKey: "2026-07-12", weekday: 0 });
  assert.deepEqual(parseLocalParts("2026-07-12T18:00:00-0300"), { hour: 18, dateKey: "2026-07-12", weekday: 0 });
});

test("parseLocalParts takes zone-less and Z strings as written", () => {
  assert.deepEqual(parseLocalParts("2026-07-12T12:00"), { hour: 12, dateKey: "2026-07-12", weekday: 0 });
  assert.deepEqual(parseLocalParts("2026-11-03T01:00:00Z"), { hour: 1, dateKey: "2026-11-03", weekday: 2 });
  assert.deepEqual(parseLocalParts(" 2026-11-03T01:00:00Z "), { hour: 1, dateKey: "2026-11-03", weekday: 2 });
});

test("parseLocalParts rejects malformed and impossible timestamps", () => {
  for (const bad of [
    "",
    "garbage",
    "2026-11-02",                 // date only
    "2026-11-02 06:00:00-07:00",  // no T
    "2026-13-01T00:00:00Z",       // month 13
    "2026-02-30T10:00:00Z",       // Feb 30 rolls over in Date.UTC
    "2026-11-02T24:00:00Z",       // hour 24
    "2026-11-02T06:60:00Z",       // minute 60
    "1762066800000",              // epoch millis
  ]) {
    assert.equal(parseLocalParts(bad), null, bad);
  }
});

// ── bucketIntoPeriods ─────────────────────────────────────────

function hour(time: string, over: Partial<HourlyWeather> = {}): HourlyWeather {
  return {
    time,
    temperature: 20,
    windSpeed: 5,
    windDirection: "W",
    shortForecast: "Sunny",
    condition: "clear",
    snowInches: 0,
    precipProbability: 0,
    feelsLike: 14,
    ...over,
  };
}

/**
 * A -07:00 NWS-style series that crosses local midnight: Monday 2026-11-02
 * 16:00 through Tuesday 2026-11-03 13:00, 22 hourly rows. In UTC that is
 * 23:00Z Monday → 20:00Z Tuesday, so bucketing in server UTC would have filed
 * Monday 17:00–23:00 local under Tuesday (or dropped it as "overnight") and
 * put Monday 23:00 local (06:00Z) into Tuesday morning.
 */
function mountainSeries(): HourlyWeather[] {
  const rows: HourlyWeather[] = [];
  for (let h = 16; h <= 23; h++) {
    rows.push(hour(`2026-11-02T${String(h).padStart(2, "0")}:00:00-07:00`, {
      snowInches: h >= 18 ? 0.5 : 0,
      temperature: h === 23 ? 1 : 20,
      condition: h >= 18 ? "light-snow" : "clear",
      shortForecast: h >= 18 ? "Light Snow" : "Sunny",
    }));
  }
  for (let h = 0; h <= 13; h++) {
    rows.push(hour(`2026-11-03T${String(h).padStart(2, "0")}:00:00-07:00`, {
      temperature: h < 6 ? -10 : 25,
    }));
  }
  return rows;
}

test("bucketIntoPeriods files a -07:00 series by resort-local hour and day across midnight", () => {
  const periods = bucketIntoPeriods(mountainSeries());
  assert.deepEqual(
    periods.map((p) => `${p.day} ${p.period}`),
    ["Mon afternoon", "Mon evening", "Tue morning", "Tue afternoon"],
  );

  const [monAfternoon, monEvening, tueMorning, tueAfternoon] = periods;
  // 16:00 + 17:00 local → afternoon; no snow yet.
  assert.equal(monAfternoon.snowInches, 0);
  // 18:00–23:00 local → six evening hours at 0.5" each, still on Monday.
  assert.equal(monEvening.snowInches, 3);
  assert.equal(monEvening.condition, "light-snow");
  assert.equal(monEvening.shortForecast, "Light Snow");
  // The 23:00 local row (06:00Z Tuesday) stays in Monday's evening…
  assert.equal(monEvening.lowTemp, 1);
  // …and Tuesday morning holds only 06:00–11:00 local, so the overnight -10°
  // rows (00:00–05:00 local) never appear anywhere.
  assert.equal(tueMorning.lowTemp, 25);
  assert.equal(tueMorning.highTemp, 25);
  assert.equal(tueAfternoon.highTemp, 25);
  for (const p of periods) assert.notEqual(p.lowTemp, -10);
});

test("bucketIntoPeriods is independent of the server timezone", () => {
  const previous = process.env.TZ;
  const results: string[] = [];
  try {
    for (const tz of ["UTC", "America/Denver", "Asia/Kolkata", "Pacific/Auckland"]) {
      process.env.TZ = tz;
      results.push(JSON.stringify(bucketIntoPeriods(mountainSeries())));
    }
  } finally {
    if (previous === undefined) delete process.env.TZ;
    else process.env.TZ = previous;
  }
  for (const r of results) assert.equal(r, results[0]);
});

test("bucketIntoPeriods skips overnight and malformed rows and keeps day order", () => {
  const periods = bucketIntoPeriods([
    hour("2026-07-12T03:00:00-03:00"),  // overnight — dropped
    hour("not a timestamp"),            // malformed — dropped
    hour("2026-07-12T09:00:00-03:00", { temperature: 30 }),
    hour("2026-07-12T10:00:00-03:00", { temperature: 40, windSpeed: 15 }),
  ]);
  assert.equal(periods.length, 1);
  assert.equal(periods[0].day, "Sun");
  assert.equal(periods[0].period, "morning");
  assert.equal(periods[0].highTemp, 40);
  assert.equal(periods[0].lowTemp, 30);
  assert.equal(periods[0].windSpeed, 10); // mean of 5 and 15
  assert.equal(periods[0].windGust, 15);  // max
  assert.equal(bucketIntoPeriods([]).length, 0);
});

// ── Small pure helpers already exported from this module ──────

test("forecastToCondition maps NWS short forecasts to icon keys", () => {
  assert.equal(forecastToCondition("Blizzard"), "blizzard");
  assert.equal(forecastToCondition("Heavy Snow"), "heavy-snow");
  assert.equal(forecastToCondition("Rain And Snow"), "mixed");
  assert.equal(forecastToCondition("Light Snow"), "light-snow");
  assert.equal(forecastToCondition("Freezing Rain"), "freezing-rain");
  assert.equal(forecastToCondition("Chance Rain Showers"), "rain");
  assert.equal(forecastToCondition("Patchy Fog"), "fog");
  assert.equal(forecastToCondition("Mostly Cloudy"), "partly-cloudy");
  assert.equal(forecastToCondition("Sunny"), "clear");
  assert.equal(forecastToCondition(""), "partly-cloudy");
});

test("windChill applies the NWS formula only when it is cold and windy", () => {
  assert.equal(windChill(60, 20), 60);   // too warm
  assert.equal(windChill(20, 2), 20);    // not enough wind
  assert.equal(windChill(20, 15), 6);    // NWS table: 20°F @ 15 mph → 6°F
  assert.equal(windChill(0, 25), -24);   // NWS table: 0°F @ 25 mph → -24°F
});

// ─── estimateSnow / SNOW_KEYWORDS (from fix/audit-bugs) ───

test("estimateSnow scores the heavy tier at 8 inches", () => {
  assert.strictEqual(estimateSnow("Blizzard Conditions"), 8);
  assert.strictEqual(estimateSnow("Heavy Snow Likely"), 8);
});

test("estimateSnow scores plain snow forecasts at 3 inches", () => {
  assert.strictEqual(estimateSnow("Snow Showers"), 3);
  assert.strictEqual(estimateSnow("Chance of Snow"), 3);
  assert.strictEqual(estimateSnow("Snow Likely then Cloudy"), 3);
});

test("estimateSnow scores flurries and wintry mix at 1 inch", () => {
  assert.strictEqual(estimateSnow("Flurries"), 1);
  assert.strictEqual(estimateSnow("Areas of Blowing Flurries"), 1);
  assert.strictEqual(estimateSnow("Wintry Mix"), 1);
  assert.strictEqual(estimateSnow("Chance Wintry Mix"), 1);
});

// The ladder is ordered, not scored: the "snow" branch is checked before the
// flurries/wintry branch, so any string containing "snow" lands on 3 even when
// it also says "flurries".
test("estimateSnow prefers the snow tier when a string says both", () => {
  assert.strictEqual(estimateSnow("Snow Flurries"), 3);
});

test("estimateSnow scores non-snow forecasts at 0", () => {
  assert.strictEqual(estimateSnow("Sunny"), 0);
  assert.strictEqual(estimateSnow("Mostly Cloudy"), 0);
  assert.strictEqual(estimateSnow("Rain Showers"), 0);
  assert.strictEqual(estimateSnow(""), 0);
});

test("estimateSnow is case-insensitive", () => {
  assert.strictEqual(estimateSnow("HEAVY SNOW"), 8);
  assert.strictEqual(estimateSnow("wintry mix"), 1);
  assert.strictEqual(estimateSnow("SUNNY"), 0);
});

test("heavy snow outranks the plain snow tier regardless of order", () => {
  assert.strictEqual(estimateSnow("Areas of Heavy Snow"), 8);
  assert.strictEqual(estimateSnow("Snow, then Heavy Snow"), 8);
});

test("SNOW_KEYWORDS matches the wintry strings estimateSnow scores above zero", () => {
  const wintry = ["Snow Showers", "Blizzard Conditions", "Snow Flurries", "Wintry Mix", "Freezing Rain", "Sleet"];
  for (const s of wintry) {
    const lower = s.toLowerCase();
    assert.ok(
      SNOW_KEYWORDS.some((kw) => lower.includes(kw)),
      `expected SNOW_KEYWORDS to match "${s}"`,
    );
  }
  const dry = ["Sunny", "Mostly Cloudy", "Rain Showers"];
  for (const s of dry) {
    const lower = s.toLowerCase();
    assert.ok(
      !SNOW_KEYWORDS.some((kw) => lower.includes(kw)),
      `expected SNOW_KEYWORDS not to match "${s}"`,
    );
  }
});

test("forecastToCondition agrees with estimateSnow on wintry mix", () => {
  assert.strictEqual(forecastToCondition("Wintry Mix"), "mixed");
  assert.strictEqual(forecastToCondition("Blizzard"), "blizzard");
  assert.strictEqual(forecastToCondition("Sunny"), "clear");
});

// ── applyBlendToPeriods (P4) ─────────────────────────────────

test("applyBlendToPeriods rescales a day's periods to the blended total, in proportion to the keyword weights", async () => {
  const { applyBlendToPeriods } = await import("./weather");
  const period = (date: string, p: "morning" | "afternoon" | "evening", snowInches: number) => ({
    day: "Mon", date, period: p, condition: "light-snow", highTemp: 20, lowTemp: 10, feelsLike: 5, windSpeed: 10, windGust: 15, windDirection: "W", snowInches, precipProbability: 60, shortForecast: "Snow",
  });
  const periods = [period("2026-12-01", "morning", 3), period("2026-12-01", "afternoon", 1), period("2026-12-02", "morning", 0), period("2026-12-02", "evening", 0), period("2026-12-03", "morning", 2)];
  const out = applyBlendToPeriods(periods, { "2026-12-01": 8, "2026-12-02": 5 });
  assert.deepEqual(out.map((p) => p.snowInches), [6, 2, 2.5, 2.5, 2], "proportional on day 1, even split on a day the wording named no snow, untouched when the blend has no date");
  assert.deepEqual(applyBlendToPeriods(periods, null).map((p) => p.snowInches), [3, 1, 0, 0, 2]);
});

test("applyBlendToPeriods preserves fractional tenths via largest-remainder rounding", () => {
  const p = (period: "morning" | "afternoon" | "evening") => ({
    day: "Mon", date: "2026-12-01", period, condition: "light-snow" as const,
    highTemp: 20, lowTemp: 10, feelsLike: 5, windSpeed: 10, windGust: 15,
    windDirection: "W", snowInches: 0, precipProbability: 60, shortForecast: "Snow",
  });
  const tiny = applyBlendToPeriods([p("morning"), p("afternoon"), p("evening")], { "2026-12-01": 0.1 });
  assert.deepEqual(tiny.map((x) => x.snowInches), [0.1, 0, 0]);
  const half = applyBlendToPeriods([p("morning"), p("afternoon"), p("evening")], { "2026-12-01": 0.5 });
  assert.deepEqual(half.map((x) => x.snowInches), [0.2, 0.2, 0.1]);
});

test("parseNwsForecastPeriods keeps leading Tonight and resolves holiday names from startTime", () => {
  const periods = [
    {
      name: "Tonight",
      startTime: "2026-11-25T18:00:00-07:00",
      isDaytime: false,
      temperature: 14,
      temperatureUnit: "F",
      windSpeed: "10 mph",
      windDirection: "W",
      shortForecast: "Snow Showers",
      detailedForecast: "2 inches possible.",
      probabilityOfPrecipitation: { value: 70 },
    },
    {
      name: "Thanksgiving Day",
      startTime: "2026-11-26T06:00:00-07:00",
      isDaytime: true,
      temperature: 28,
      temperatureUnit: "F",
      windSpeed: "12 mph",
      windDirection: "NW",
      shortForecast: "Sunny",
      detailedForecast: "Sunny and cold.",
      probabilityOfPrecipitation: { value: null },
    },
    {
      name: "Thursday Night",
      startTime: "2026-11-26T18:00:00-07:00",
      isDaytime: false,
      temperature: 11,
      temperatureUnit: "F",
      windSpeed: "8 mph",
      windDirection: "NW",
      shortForecast: "Clear",
      detailedForecast: "Clear.",
      probabilityOfPrecipitation: { value: 0 },
    },
  ];
  const out = parseNwsForecastPeriods(periods);
  assert.equal(out.length, 2);
  assert.equal(out[0].dow, "Tonight");
  // A night period carries a low, never a high.
  assert.equal(out[0].high, null);
  assert.equal(out[0].low, 14);
  assert.equal(out[0].snowInches, 3);
  assert.equal(out[1].dow, "Thu");
  assert.equal(out[1].high, 28);
  assert.equal(out[1].low, 11);
  assert.equal(out[1].precipProbability, null);
});

test("bucketIntoPeriods leaves precipProbability null when all bucket hours are null", () => {
  const out = bucketIntoPeriods([
    hour("2026-07-12T09:00:00-06:00", { precipProbability: null as unknown as number }),
    hour("2026-07-12T10:00:00-06:00", { precipProbability: null as unknown as number }),
  ]);
  assert.equal(out.length, 1);
  assert.equal(out[0].precipProbability, null);
});

test("NWS forecast destinations are built from grid coordinates, never point-response URLs", async (t) => {
  const { publicHttps } = await import("./public-https");
  const { resolveGridPoint, getNwsDocument, getWeatherForecast, getHourlyForecast } = await import("./weather");
  const calls: string[] = [];
  const properties = {
    gridId: "BOU", gridX: 5, gridY: 12,
    forecast: "https://elsewhere.example", forecastHourly: "https://elsewhere.example/hourly",
    forecastGridData: "https://elsewhere.example/grid",
  };
  t.mock.method(publicHttps, "request", async (url: URL) => {
    calls.push(url.href);
    return { status: url.pathname.startsWith("/points/") ? 200 : 302, text: JSON.stringify({ properties }) };
  });
  const points = "https://api.weather.gov/points/39.7000,-105.8000";
  const grid = "https://api.weather.gov/gridpoints/BOU/5,12";
  assert.equal((await resolveGridPoint(39.7, -105.8))?.forecastGridDataUrl, grid);
  assert.equal(await getWeatherForecast(39.7, -105.8), null);
  assert.equal(await getHourlyForecast(39.7, -105.8), null);
  assert.deepEqual(calls, [points, points, grid + "/forecast", points, grid + "/forecast/hourly"]);
  for (const bad of [grid + "?x=1", grid.replace("gov", "gov:8123"), grid.replace("api.", "user@api."), "https://elsewhere.example"]) {
    await assert.rejects(getNwsDocument(bad), /Invalid NWS/);
  }
  properties.gridId = "invalid";
  assert.equal(await resolveGridPoint(39.7, -105.8), null);
  assert.equal(calls.length, 6);
});

test("getWeatherForecast and getHourlyForecast retry transient failures and log permanent failures concisely", async (t) => {
  const { publicHttps } = await import("./public-https");
  const { getWeatherForecast, getHourlyForecast } = await import("./weather");
  const warnings: string[] = [];
  t.mock.method(console, "warn", (...args: unknown[]) => {
    warnings.push(args.map(String).join(" "));
  });

  const pointsBody = JSON.stringify({ properties: { gridId: "BOU", gridX: 5, gridY: 12 } });
  const forecastBody = JSON.stringify({
    properties: {
      periods: [{
        name: "Today",
        startTime: "2026-12-23T06:00:00-07:00",
        isDaytime: true,
        temperature: 26,
        temperatureUnit: "F",
        shortForecast: "Snow Showers",
        windSpeed: "10 mph",
        windDirection: "W",
        probabilityOfPrecipitation: { value: 60 },
      }],
    },
  });
  const hourlyBody = JSON.stringify({
    properties: {
      periods: [{
        startTime: "2026-12-23T09:00:00-07:00",
        temperature: 22,
        windSpeed: "12 mph",
        windDirection: "NW",
        shortForecast: "Light Snow",
        probabilityOfPrecipitation: { value: 50 },
      }],
    },
  });

  let forecastAttempts = 0;
  let hourlyAttempts = 0;
  let pointsAttempts = 0;
  let mode: "recover" | "404" = "recover";

  t.mock.method(publicHttps, "request", async (url: URL) => {
    if (url.pathname.startsWith("/points/")) {
      pointsAttempts += 1;
      if (mode === "recover" && pointsAttempts === 1) return { status: 502, text: "" };
      return { status: 200, text: pointsBody };
    }
    if (url.pathname.endsWith("/forecast/hourly")) {
      hourlyAttempts += 1;
      if (mode === "404") return { status: 404, text: "" };
      if (hourlyAttempts === 1) {
        const err = new Error("timed out");
        err.name = "TimeoutError";
        throw err;
      }
      return { status: 200, text: hourlyBody };
    }
    if (url.pathname.endsWith("/forecast")) {
      forecastAttempts += 1;
      if (mode === "404") return { status: 404, text: "" };
      if (forecastAttempts === 1) return { status: 503, text: "" };
      return { status: 200, text: forecastBody };
    }
    return { status: 404, text: "" };
  });

  const forecast = await getWeatherForecast(39.7, -105.8, { "2026-12-23": 4 });
  assert.equal(forecast?.length, 1);
  assert.equal(forecast?.[0].snowInches, 4);
  assert.equal(forecast?.[0].snowSource, "blend");
  assert.equal(pointsAttempts, 2, "transient 502 on /points retries once");
  assert.equal(forecastAttempts, 2, "transient 503 on /forecast retries once");

  const hourly = await getHourlyForecast(39.7, -105.8);
  assert.equal(hourly?.length, 1);
  assert.equal(hourly?.[0].temperature, 22);
  assert.equal(hourlyAttempts, 2, "transient timeout on /forecast/hourly retries once");
  assert.equal(warnings.length, 0, "recovered retries should not emit warnings");

  mode = "404";
  const forecastBefore = forecastAttempts;
  const hourlyBefore = hourlyAttempts;
  assert.equal(await getWeatherForecast(39.7, -105.8), null);
  assert.equal(await getHourlyForecast(39.7, -105.8), null);
  assert.equal(forecastAttempts, forecastBefore + 1, "permanent 404 must not retry");
  assert.equal(hourlyAttempts, hourlyBefore + 1, "permanent 404 must not retry");
  assert.equal(warnings.length, 2);
  assert.match(warnings[0], /404/);
  assert.match(warnings[1], /404/);
});
