import { test } from "node:test";
import assert from "node:assert";
import {
  cmToInches,
  metersToInches,
  metersToFeet,
  feetToMeters,
  celsiusToFahrenheit,
  kmhToMph,
  weatherCodeToCondition,
  weatherCodeToLabel,
  degreesToCompass,
  parseSnapshot,
  parseForecast,
  parseHourly,
  formatUtcOffset,
  type OpenMeteoResponse,
  getOpenMeteoSnapshot,
  getOpenMeteoHourly,
} from "./open-meteo";
import { withOpenMeteoRetry } from "./open-meteo-retry";
import { bucketIntoPeriods } from "./weather";

// ── Unit conversions ──────────────────────────────────────────

test("cmToInches converts centimeters to inches", () => {
  assert.strictEqual(cmToInches(2.54), 1);
  assert.strictEqual(cmToInches(0), 0);
});

test("metersToInches and metersToFeet convert meters", () => {
  assert.ok(Math.abs(metersToInches(1) - 39.3701) < 0.001);
  assert.ok(Math.abs(metersToFeet(1) - 3.28084) < 0.001);
});

test("feetToMeters is the inverse of metersToFeet", () => {
  assert.ok(Math.abs(feetToMeters(metersToFeet(100)) - 100) < 0.01);
});

test("celsiusToFahrenheit converts known reference points", () => {
  assert.strictEqual(celsiusToFahrenheit(0), 32);
  assert.strictEqual(celsiusToFahrenheit(100), 212);
  assert.strictEqual(celsiusToFahrenheit(-40), -40);
});

test("kmhToMph converts km/h to mph", () => {
  assert.ok(Math.abs(kmhToMph(100) - 62.1371) < 0.001);
});

// ── Weather code mapping ──────────────────────────────────────

test("weatherCodeToCondition maps known WMO codes", () => {
  assert.strictEqual(weatherCodeToCondition(0), "clear");
  assert.strictEqual(weatherCodeToCondition(3), "cloudy");
  assert.strictEqual(weatherCodeToCondition(45), "fog");
  assert.strictEqual(weatherCodeToCondition(61), "rain");
  assert.strictEqual(weatherCodeToCondition(56), "freezing-rain");
  assert.strictEqual(weatherCodeToCondition(71), "light-snow");
  assert.strictEqual(weatherCodeToCondition(75), "heavy-snow");
});

test("weatherCodeToCondition falls back to partly-cloudy for unknown codes", () => {
  assert.strictEqual(weatherCodeToCondition(999), "partly-cloudy");
});

test("weatherCodeToLabel maps known codes to human labels", () => {
  assert.strictEqual(weatherCodeToLabel(0), "Clear");
  assert.strictEqual(weatherCodeToLabel(75), "Heavy Snow");
});

test("degreesToCompass maps compass points including wrap-around", () => {
  assert.strictEqual(degreesToCompass(0), "N");
  assert.strictEqual(degreesToCompass(90), "E");
  assert.strictEqual(degreesToCompass(180), "S");
  assert.strictEqual(degreesToCompass(270), "W");
  assert.strictEqual(degreesToCompass(45), "NE");
  assert.strictEqual(degreesToCompass(359), "N");
});

// ── Parsers, against a synthetic fixture ──────────────────────
// Build 120 hourly entries (5 days from UTC midnight) so every 48h window
// (past and future) around 2026-07-12T12:30Z is fully populated regardless of
// the host timezone.

function buildFixture(): OpenMeteoResponse {
  const hourlyTimes: string[] = [];
  const snowfall: number[] = [];
  const snowDepth: number[] = [];
  const temp: number[] = [];
  const windGust: number[] = [];
  const windSpeed: number[] = [];
  const windDir: number[] = [];
  const cloudCover: number[] = [];
  const freezingLevel: number[] = [];
  const weathercode: number[] = [];
  const precipProb: number[] = [];

  const startMs = Date.UTC(2026, 6, 10, 0);
  for (let i = 0; i < 120; i++) {
    const t = new Date(startMs + i * 3600_000);
    hourlyTimes.push(t.toISOString().slice(0, 16));
    snowfall.push(1); // 1cm every hour → 24h window = 24cm, 48h window = 48cm
    snowDepth.push(0.5); // constant 0.5m depth (~19.7in) — snow_depth is in METERS, not cm
    temp.push(-5); // constant -5C (=23F)
    windGust.push(20); // constant 20km/h
    windSpeed.push(10);
    windDir.push(90); // due east
    cloudCover.push(40); // constant 40%
    freezingLevel.push(2000); // constant 2000m (~6562ft)
    weathercode.push(71); // light snow
    precipProb.push(60);
  }

  const dailyTimes = ["2026-07-08", "2026-07-09", "2026-07-10", "2026-07-11", "2026-07-12"];

  return {
    elevation: 2500,
    hourly: {
      time: hourlyTimes,
      snowfall,
      snow_depth: snowDepth,
      temperature_2m: temp,
      wind_gusts_10m: windGust,
      wind_speed_10m: windSpeed,
      wind_direction_10m: windDir,
      cloud_cover: cloudCover,
      freezing_level_height: freezingLevel,
      weathercode,
      precipitation_probability: precipProb,
    },
    daily: {
      time: dailyTimes,
      weathercode: [71, 71, 71, 73, 0],
      temperature_2m_max: [-3, -3, -3, -2, 5],
      temperature_2m_min: [-8, -8, -8, -7, -1],
      snowfall_sum: [24, 24, 24, 30, 0],
      precipitation_probability_max: [60, 60, 60, 70, 10],
      wind_gusts_10m_max: [25, 25, 25, 30, 10],
      wind_direction_10m_dominant: [90, 90, 90, 180, 270],
    },
  };
}

test("parseSnapshot computes depth, new-snow windows, and grid fields", () => {
  const snap = parseSnapshot(buildFixture(), Date.parse("2026-07-12T12:30:00Z"));
  assert.ok(Math.abs(snap.snowDepthIn! - 19.7) < 0.2); // 50cm ≈ 19.69in
  // All snow-inch fields are rounded to 1 decimal by the implementation
  // (Math.round(x * 10) / 10) — match that rounding in the expected value,
  // not the raw conversion, or these assertions fail even on correct code.
  assert.strictEqual(snap.newSnow24hIn, Math.round(cmToInches(24) * 10) / 10);
  assert.strictEqual(snap.newSnow48hIn, Math.round(cmToInches(48) * 10) / 10);
  assert.strictEqual(snap.forecastSnow48hIn, Math.round(cmToInches(48) * 10) / 10); // next 48h, same constant rate
  assert.strictEqual(snap.maxHighTemp48hF, celsiusToFahrenheit(-5));
  assert.strictEqual(snap.skyCoverAvg, 40);
  assert.ok(Math.abs(snap.windGustMaxMph! - kmhToMph(20)) < 0.5);
  assert.ok(Math.abs(snap.freezingLevelFt! - metersToFeet(2000)) < 5);
  assert.strictEqual(snap.tempF, celsiusToFahrenheit(-5));
  assert.strictEqual(snap.snowingNow, true); // constant 1cm/hr snowfall throughout
});

test("parseForecast shapes available daily WeatherPeriod entries starting with Today", () => {
  const days = parseForecast(buildFixture());
  assert.strictEqual(days.length, 3); // forecast_days beyond past_days: indices 2,3,4
  assert.strictEqual(days[0].dow, "Today");
  assert.strictEqual(days[0].condition, "light-snow");
  // high/low are Math.round()-ed by the implementation — -3C/-8C aren't
  // exact-integer °F conversions, so match the rounded value, not the raw one.
  assert.strictEqual(days[0].high, Math.round(celsiusToFahrenheit(-3)));
  assert.strictEqual(days[0].low, Math.round(celsiusToFahrenheit(-8)));
  assert.strictEqual(days[1].shortForecast, "Snow");
  assert.strictEqual(days[2].condition, "clear");
});

test("parseHourly returns the next 48 hours shaped as HourlyWeather", () => {
  const hourly = parseHourly(buildFixture());
  assert.strictEqual(hourly.length, 48);
  assert.strictEqual(hourly[0].temperature, celsiusToFahrenheit(-5));
  assert.strictEqual(hourly[0].condition, "light-snow");
  assert.strictEqual(hourly[0].windDirection, "E");
  assert.strictEqual(hourly[0].snowInches, Math.round(cmToInches(1) * 10) / 10);
});


test("snow forecast selects the resort-local current hour, not the server hour or nearest future hour", () => {
  const data = buildFixture();
  data.utc_offset_seconds = -7 * 3600;
  data.hourly.time = ["2026-07-12T11:00", "2026-07-12T12:00"];
  data.hourly.snowfall = [0, 1];
  assert.equal(parseSnapshot(data, Date.parse("2026-07-12T18:45:00Z")).snowingNow, false);
  assert.equal(parseSnapshot(data, Date.parse("2026-07-12T19:15:00Z")).snowingNow, true);
  assert.equal(parseSnapshot(data, Date.parse("2026-07-12T20:00:00Z")).snowingNow, false);
  assert.equal(parseSnapshot(data, Date.parse("2026-07-11T18:00:00Z")).snowingNow, false);
  // The emitted string keeps the resort's wall clock AND resolves to the right instant.
  assert.equal(parseHourly(data)[0].time, "2026-07-12T12:00:00-07:00");
  assert.equal(Date.parse(parseHourly(data)[0].time), Date.parse("2026-07-12T19:00:00Z"));
});

// ── Resort-local hourly timestamps (code review P1-7) ─────────

test("formatUtcOffset renders whole-hour, half-hour, zero and negative offsets", () => {
  assert.equal(formatUtcOffset(0), "+00:00");
  assert.equal(formatUtcOffset(-3 * 3600), "-03:00");
  assert.equal(formatUtcOffset(-7 * 3600), "-07:00");
  assert.equal(formatUtcOffset(5.5 * 3600), "+05:30");
  assert.equal(formatUtcOffset(-(9 * 3600 + 30 * 60)), "-09:30");
});

/**
 * 96 resort-local wall times (4 days from local midnight 2026-07-10), written
 * exactly the way Open-Meteo returns them with timezone=auto: no zone
 * designator. Built through Date.UTC so the fixture is identical on every
 * test machine regardless of its TZ. Index 48 is local midnight of "today"
 * (PAST_DAYS=2), matching the parser's NOW_IDX.
 */
function localWallTimes(): string[] {
  const times: string[] = [];
  for (let i = 0; i < 96; i++) {
    times.push(new Date(Date.UTC(2026, 6, 10, i)).toISOString().slice(0, 16));
  }
  return times;
}

test("parseHourly stamps every hour with the response's UTC offset, not Z", () => {
  const data = buildFixture();
  data.utc_offset_seconds = -3 * 3600; // Chile / Argentina (UTC-3)
  data.hourly.time = localWallTimes();
  const hourly = parseHourly(data);
  assert.equal(hourly.length, 48);
  assert.equal(hourly[0].time, "2026-07-12T00:00:00-03:00");
  assert.equal(hourly[47].time, "2026-07-13T23:00:00-03:00");
  // Same instant as the old UTC output (local midnight -03:00 is 03:00Z) …
  assert.equal(Date.parse(hourly[0].time), Date.UTC(2026, 6, 12, 3));
  // … so the current-hour lookup still works off these strings.
  for (const h of hourly) assert.ok(!h.time.endsWith("Z"), h.time);
});

test("bucketIntoPeriods on an Open-Meteo series groups by resort-local hour and date", () => {
  const data = buildFixture();
  data.utc_offset_seconds = -3 * 3600;
  data.hourly.time = localWallTimes();
  const periods = bucketIntoPeriods(parseHourly(data));

  // 2026-07-12 is a Sunday. Two full local days → morning/afternoon/evening
  // each, in order; overnight 00–05 local is skipped. Bucketing in server UTC
  // would have pushed 21:00–23:00 local (00:00–02:00Z) onto the next day and
  // pulled 03:00–05:00 local (06:00–08:00Z) into "morning".
  assert.deepEqual(
    periods.map((p) => `${p.day} ${p.period}`),
    ["Sun morning", "Sun afternoon", "Sun evening", "Mon morning", "Mon afternoon", "Mon evening"],
  );
  // Six hours per bucket at a constant 1 cm/h (0.4" rounded per hour).
  for (const p of periods) assert.equal(p.snowInches, Math.round(6 * (Math.round(cmToInches(1) * 10) / 10) * 10) / 10);
});

test("model snowfall needs a snow weather code and adequate probability", () => {
  const data = buildFixture();
  data.hourly.weathercode.fill(66); // freezing rain is not snow
  const now = Date.parse("2026-07-12T12:30:00Z");
  assert.equal(parseSnapshot(data, now).snowingNow, false);
  data.hourly.weathercode.fill(71);
  data.hourly.precipitation_probability.fill(20);
  assert.equal(parseSnapshot(data, now).snowingNow, false);
});

test("parseForecast returns seven days including today and caps longer responses", () => {
  const fixture = buildFixture();
  for (const values of Object.values(fixture.daily)) {
    while (values.length < 10) (values as Array<string | number>).push(values[values.length - 1]);
  }
  const days = parseForecast(fixture);
  assert.equal(days.length, 7);
  assert.equal(days[0].dow, "Today");
  assert.equal(days[6].snowInches, 0);
});

// ── Task 4a regressions: local current hour, nulls, units ────

function buildZonedFixture(utcOffsetSeconds: number, startLocalIso = "2026-12-21T00:00", hours = 144): OpenMeteoResponse {
  const [datePart, timePart] = startLocalIso.split("T");
  const [y, m, d] = datePart.split("-").map(Number);
  const [hh, mm] = timePart.split(":").map(Number);
  const baseMs = Date.UTC(y, m - 1, d, hh, mm);

  const time: string[] = [];
  for (let i = 0; i < hours; i++) {
    time.push(new Date(baseMs + i * 3600_000).toISOString().slice(0, 16));
  }

  return {
    utc_offset_seconds: utcOffsetSeconds,
    elevation: 2500,
    hourly: {
      time,
      snowfall: new Array(hours).fill(0),
      snow_depth: new Array(hours).fill(0.5),
      temperature_2m: new Array(hours).fill(-5),
      wind_gusts_10m: new Array(hours).fill(20),
      wind_speed_10m: new Array(hours).fill(10),
      wind_direction_10m: new Array(hours).fill(90),
      cloud_cover: new Array(hours).fill(40),
      freezing_level_height: new Array(hours).fill(2000),
      weathercode: new Array(hours).fill(3),
      precipitation_probability: new Array(hours).fill(10),
    },
    daily: {
      time: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"],
      weathercode: [3, 3, 71, 73, 0],
      temperature_2m_max: [-2, -2, -3, -2, 5],
      temperature_2m_min: [-8, -8, -8, -7, -1],
      snowfall_sum: [0, 0, 12, 24, 0],
      precipitation_probability_max: [10, 10, 60, 70, 10],
      wind_gusts_10m_max: [20, 20, 25, 30, 10],
      wind_direction_10m_dominant: [90, 90, 90, 180, 270],
    },
  };
}

test("parseSnapshot anchors on the provider current local hour instead of fixed midnight hour 48", () => {
  // Resort is UTC-7; start is 2026-12-21T00:00 local.
  // Hour 48 = 2026-12-23T00:00-07:00 (07:00Z); hour 62 = 2026-12-23T14:00-07:00 (21:00Z).
  const data = buildZonedFixture(-7 * 3600);
  data.hourly.snow_depth[48] = 0.2;
  data.hourly.snow_depth[62] = 1.0;
  data.hourly.temperature_2m[48] = -20;
  data.hourly.temperature_2m[62] = -2;
  data.hourly.freezing_level_height[48] = 1000;
  data.hourly.freezing_level_height[62] = 2800;
  data.hourly.cloud_cover.fill(10);
  data.hourly.cloud_cover.fill(85, 62, 86);
  data.hourly.wind_gusts_10m.fill(10);
  data.hourly.wind_gusts_10m[65] = 60;
  // Open-Meteo hourly.snowfall sums the preceding hour, so the 24h/48h settled
  // windows end at currentIdx (62) inclusive (39..62 / 15..62) and the future
  // 48h window starts at hour 63 (63..110), with no overlap.
  data.hourly.snowfall.fill(0);
  data.hourly.snowfall[50] = 5.08; // 2 in after hour 48
  data.hourly.snowfall[63] = 7.62; // 3 in in future forecast (hour 63+)
  data.hourly.snowfall[62] = 1.0; // preceding-hour total settled at currentIdx
  data.hourly.weathercode[62] = 71;
  data.hourly.precipitation_probability[62] = 80;

  const snap = parseSnapshot(data, Date.parse("2026-12-23T21:30:00Z"));
  assert.equal(snap.currentHour, "2026-12-23T14:00:00-07:00");
  assert.equal(snap.snowDepthIn, Math.round(metersToInches(1.0) * 10) / 10);
  assert.equal(snap.tempF, Math.round(celsiusToFahrenheit(-2)));
  assert.equal(snap.freezingLevelFt, Math.round(metersToFeet(2800)));
  assert.equal(snap.newSnow24hIn, Math.round(cmToInches(6.08) * 10) / 10);
  assert.equal(snap.newSnow48hIn, Math.round(cmToInches(6.08) * 10) / 10);
  assert.equal(snap.forecastSnow48hIn, 3);
  assert.equal(snap.skyCoverAvg, 85);
  assert.equal(snap.windGustMaxMph, Math.round(kmhToMph(60)));
  assert.equal(snap.snowingNow, true);
});

test("parseSnapshot aligns preceding-hour snowfall windows with no overlap at currentIdx", () => {
  // currentIdx = 60 (2026-12-23T12:00:00+00:00); binary-weighted cm values give
  // every boundary index a unique bit in the summed inch totals.
  const data = buildZonedFixture(0);
  data.hourly.snowfall.fill(0);
  data.hourly.snowfall[12] = 1 * 2.54; // currentIdx - 48: excluded from all windows
  data.hourly.snowfall[13] = 2 * 2.54; // currentIdx - 47: start of prior 48h
  data.hourly.snowfall[36] = 4 * 2.54; // currentIdx - 24: prior 48h only
  data.hourly.snowfall[37] = 8 * 2.54; // currentIdx - 23: start of prior 24h
  data.hourly.snowfall[60] = 16 * 2.54; // currentIdx: end of prior 24h/48h, excluded from forecast
  data.hourly.snowfall[61] = 32 * 2.54; // currentIdx + 1: start of future 48h
  data.hourly.snowfall[108] = 64 * 2.54; // currentIdx + 48: end of future 48h
  data.hourly.snowfall[109] = 128 * 2.54; // currentIdx + 49: excluded from all windows

  const snap = parseSnapshot(data, Date.parse("2026-12-23T12:15:00Z"));
  assert.equal(snap.currentHour, "2026-12-23T12:00:00+00:00");
  assert.equal(snap.newSnow24hIn, 24);
  assert.equal(snap.newSnow48hIn, 30);
  assert.equal(snap.forecastSnow48hIn, 96);
});

test("parseSnapshot picks the right local hour across UTC day boundaries and half-hour offsets", () => {
  const nowMs = Date.parse("2026-12-24T01:30:00Z");
  const cases = [
    { offset: -8 * 3600, start: "2026-12-21T00:00", expectedIdx: 65, expectedHour: "2026-12-23T17:00:00-08:00", depthM: 0.75 },
    { offset: -3 * 3600, start: "2026-12-21T00:00", expectedIdx: 70, expectedHour: "2026-12-23T22:00:00-03:00", depthM: 0.35 },
    { offset: 5.5 * 3600, start: "2026-12-22T00:00", expectedIdx: 55, expectedHour: "2026-12-24T07:00:00+05:30", depthM: 1.25 },
    { offset: 9 * 3600, start: "2026-12-22T00:00", expectedIdx: 58, expectedHour: "2026-12-24T10:00:00+09:00", depthM: 2.0 },
  ];
  for (const c of cases) {
    const data = buildZonedFixture(c.offset, c.start);
    data.hourly.snow_depth.fill(0.1);
    data.hourly.snow_depth[c.expectedIdx] = c.depthM;
    const snap = parseSnapshot(data, nowMs);
    assert.equal(snap.currentHour, c.expectedHour);
    assert.equal(snap.snowDepthIn, Math.round(metersToInches(c.depthM) * 10) / 10);
  }
});

test("parseSnapshot never anchors depth or metrics on hour 48 or the last hour when current local hour is missing", () => {
  const data = buildZonedFixture(-3 * 3600);
  // Remove the current local hour (2026-12-23T12:00-03:00 = 15:00Z) leaving a gap.
  const missingIdx = data.hourly.time.indexOf("2026-12-23T12:00");
  assert.ok(missingIdx > 48);
  data.hourly.time.splice(missingIdx, 1);
  data.hourly.snow_depth.splice(missingIdx, 1);

  const gapSnap = parseSnapshot(data, Date.parse("2026-12-23T15:20:00Z"));
  assert.equal(gapSnap.currentHour, null);
  assert.equal(gapSnap.snowDepthIn, null);
  assert.equal(gapSnap.newSnow24hIn, null);
  assert.equal(gapSnap.newSnow48hIn, null);
  assert.equal(gapSnap.forecastSnow48hIn, null);
  assert.equal(gapSnap.maxHighTemp48hF, null);
  assert.equal(gapSnap.skyCoverAvg, null);
  assert.equal(gapSnap.windGustMaxMph, null);
  assert.equal(gapSnap.freezingLevelFt, null);
  assert.equal(gapSnap.tempF, null);
  assert.equal(gapSnap.snowingNow, false);

  const empty = buildZonedFixture(0);
  empty.hourly.time = [];
  const emptySnap = parseSnapshot(empty, Date.parse("2026-12-23T15:20:00Z"));
  assert.equal(emptySnap.currentHour, null);
  assert.equal(emptySnap.snowDepthIn, null);
  assert.equal(emptySnap.tempF, null);
  assert.equal(emptySnap.snowingNow, false);
});

test("parseSnapshot never coerces null or non-finite values to zero while preserving genuine zeros", () => {
  const data = buildZonedFixture(0);
  const idx = 60; // 2026-12-23T12:00Z
  (data.hourly.snow_depth as Array<number | null>)[idx] = null;
  (data.hourly.temperature_2m as Array<number | null>).fill(null);
  (data.hourly.freezing_level_height as Array<number | null>)[idx] = null;
  (data.hourly.snowfall as Array<number | null>).fill(null);
  (data.hourly.cloud_cover as Array<number | null>).fill(null);
  (data.hourly.wind_gusts_10m as Array<number | null>).fill(null);

  const nullSnap = parseSnapshot(data, Date.parse("2026-12-23T12:15:00Z"));
  assert.equal(nullSnap.currentHour, "2026-12-23T12:00:00+00:00");
  assert.equal(nullSnap.snowDepthIn, null);
  assert.equal(nullSnap.newSnow24hIn, null);
  assert.equal(nullSnap.newSnow48hIn, null);
  assert.equal(nullSnap.forecastSnow48hIn, null);
  assert.equal(nullSnap.maxHighTemp48hF, null);
  assert.equal(nullSnap.skyCoverAvg, null);
  assert.equal(nullSnap.windGustMaxMph, null);
  assert.equal(nullSnap.freezingLevelFt, null);
  assert.equal(nullSnap.tempF, null);
  assert.equal(nullSnap.snowingNow, false);

  // Genuine zeros stay numeric 0, not null.
  const zeroData = buildZonedFixture(0);
  zeroData.hourly.snow_depth[idx] = 0;
  zeroData.hourly.snowfall.fill(0);
  zeroData.hourly.temperature_2m.fill(0);
  zeroData.hourly.cloud_cover.fill(0);
  zeroData.hourly.wind_gusts_10m.fill(0);
  zeroData.hourly.freezing_level_height[idx] = 0;

  const zeroSnap = parseSnapshot(zeroData, Date.parse("2026-12-23T12:15:00Z"));
  assert.equal(zeroSnap.snowDepthIn, 0);
  assert.equal(zeroSnap.newSnow24hIn, 0);
  assert.equal(zeroSnap.newSnow48hIn, 0);
  assert.equal(zeroSnap.forecastSnow48hIn, 0);
  assert.equal(zeroSnap.maxHighTemp48hF, 32);
  assert.equal(zeroSnap.skyCoverAvg, 0);
  assert.equal(zeroSnap.windGustMaxMph, 0);
  assert.equal(zeroSnap.freezingLevelFt, 0);
  assert.equal(zeroSnap.tempF, 32);
});

test("getOpenMeteoSnapshot rejects error envelopes, malformed hourly payloads, and unexpected units as non-retryable other failures", async () => {
  const valid = buildZonedFixture(0);
  const badPayloads: Array<{ name: string; body: unknown }> = [
    { name: "error envelope", body: { error: true, reason: "Invalid coordinate" } },
    { name: "missing hourly", body: { daily: valid.daily } },
    { name: "non-array snow_depth", body: { ...valid, hourly: { ...valid.hourly, snow_depth: "oops" } } },
    { name: "wrong snow_depth unit", body: { ...valid, hourly_units: { snow_depth: "cm", snowfall: "cm" } } },
    { name: "wrong snowfall unit", body: { ...valid, hourly_units: { snow_depth: "m", snowfall: "mm" } } },
  ];

  for (const c of badPayloads) {
    const failures: Array<{ kind: string; status: number | null; reason: string | null }> = [];
    const snap = await getOpenMeteoSnapshot(
      40.5,
      -111.6,
      9000,
      (f) => failures.push({ kind: f.kind, status: f.status, reason: f.reason }),
      {
        fetchImpl: (async () => new Response(JSON.stringify(c.body), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
        now: () => new Date("2026-12-23T12:15:00Z"),
      },
    );
    assert.equal(snap, null, c.name);
    assert.equal(failures.length, 1, c.name);
    assert.equal(failures[0].kind, "other", c.name);
    assert.equal(failures[0].status, 200, c.name);
  }

  // Matching units and "undefined" unit placeholders pass.
  const withUnits = {
    ...valid,
    hourly_units: {
      snow_depth: "m",
      snowfall: "cm",
      temperature_2m: "°C",
      wind_gusts_10m: "km/h",
      wind_speed_10m: "km/h",
      cloud_cover: "%",
      freezing_level_height: "m",
      precipitation_probability: "undefined",
    },
  };
  const okFailures: unknown[] = [];
  const okSnap = await getOpenMeteoSnapshot(
    40.5,
    -111.6,
    9000,
    (f) => okFailures.push(f),
    {
      fetchImpl: (async () => new Response(JSON.stringify(withUnits), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch,
      now: () => new Date("2026-12-23T12:15:00Z"),
    },
  );
  assert.equal(okFailures.length, 0);
  assert.equal(okSnap?.currentHour, "2026-12-23T12:00:00+00:00");
  assert.equal(okSnap?.snowDepthIn, Math.round(metersToInches(0.5) * 10) / 10);

  // Absent current hourly snow_depth (shorter array) stays null, never 0;
  // live-like UTC-8 hourly slice uses hourly_units.snow_depth === "m" and anchors on current local hour.
  const shortDepth = buildZonedFixture(-8 * 3600);
  shortDepth.hourly_units = { time: "iso8601", snow_depth: "m" };
  shortDepth.hourly.snow_depth = shortDepth.hourly.snow_depth.slice(0, 48);
  const shortSnap = parseSnapshot(shortDepth, Date.parse("2026-12-23T20:15:00Z"));
  assert.equal(shortSnap.currentHour, "2026-12-23T12:00:00-08:00");
  assert.equal(shortSnap.snowDepthIn, null);

  const liveSlice = buildZonedFixture(-8 * 3600, "2026-12-21T00:00", 72);
  liveSlice.hourly_units = { time: "iso8601", snow_depth: "m" };
  liveSlice.hourly.snow_depth[48] = 0.15;
  liveSlice.hourly.snow_depth[60] = 0.14;
  const liveSnap = parseSnapshot(liveSlice, Date.parse("2026-12-23T20:15:00Z"));
  assert.equal(liveSnap.currentHour, "2026-12-23T12:00:00-08:00");
  assert.equal(liveSnap.snowDepthIn, 5.5);

  // Snapshot validation should not reject unused wind_speed_10m / wind_direction_10m omissions.
  const minimalHourly = { ...valid, hourly_units: { time: "iso8601", snow_depth: "m" } } as unknown as Record<string, unknown>;
  const { wind_speed_10m: _ws, wind_direction_10m: _wd, ...snapHourly } = valid.hourly;
  minimalHourly.hourly = snapHourly;
  const minFailures: unknown[] = [];
  const minSnap = await getOpenMeteoSnapshot(40.5, -111.6, 9000, (f) => minFailures.push(f), {
    fetchImpl: (async () => new Response(JSON.stringify(minimalHourly), { status: 200 })) as typeof fetch,
    now: () => new Date("2026-12-23T12:15:00Z"),
  });
  assert.equal(minFailures.length, 0);
  assert.equal(minSnap?.snowDepthIn, Math.round(metersToInches(0.5) * 10) / 10);
});

test("model snapshots request only the eight hourly variables they consume", async () => {
  const data = buildZonedFixture(-8 * 3600);
  const nowMs = Date.parse("2026-12-23T20:15:00Z");
  const queries: URLSearchParams[] = [];
  const result = await getOpenMeteoSnapshot(40.5, -111.6, 9000, undefined, {
    nowMs,
    fetchImpl: async (input) => {
      const query = new URL(String(input)).searchParams;
      queries.push(query);
      const names = ["time", ...(query.get("hourly") ?? "").split(",")];
      const hourly = Object.fromEntries(Object.entries(data.hourly).filter(([key]) => names.includes(key)));
      return Response.json({ utc_offset_seconds: data.utc_offset_seconds, hourly });
    },
  });
  assert.equal(queries.length, 1);
  assert.equal(queries[0].has("daily"), false);
  assert.deepEqual(queries[0].get("hourly")?.split(",").sort(), [
    "cloud_cover", "freezing_level_height", "precipitation_probability", "snow_depth",
    "snowfall", "temperature_2m", "weathercode", "wind_gusts_10m",
  ]);
  assert.equal(queries[0].get("timezone"), "auto");
  assert.equal(queries[0].get("elevation"), String(Math.round(feetToMeters(9000))));
  assert.equal(queries[0].get("past_days"), "2");
  assert.equal(queries[0].get("forecast_days"), "7");
  assert.deepEqual(result, parseSnapshot(data, nowMs));
});

// ── Window completeness, offset validation, local hourly start, HTTP 200 error classification ──

test("parseSnapshot returns null for truncated past/future snow and rolling windows", () => {
  // currentIdx = 12 (only 12 past hours; full 48+ future hours)
  const early = buildZonedFixture(-7 * 3600);
  early.hourly.snowfall.fill(1);
  const earlySnap = parseSnapshot(early, Date.parse("2026-12-21T19:30:00Z"));
  assert.equal(earlySnap.currentHour, "2026-12-21T12:00:00-07:00");
  assert.equal(earlySnap.newSnow24hIn, null);
  assert.equal(earlySnap.newSnow48hIn, null);
  assert.equal(earlySnap.forecastSnow48hIn, Math.round(cmToInches(48) * 10) / 10);
  assert.equal(earlySnap.skyCoverAvg, 40);
  assert.equal(earlySnap.windGustMaxMph, Math.round(kmhToMph(20)));

  // currentIdx = 30 (24h past window complete, 48h past window truncated)
  const mid = buildZonedFixture(-7 * 3600);
  mid.hourly.snowfall.fill(1);
  const midSnap = parseSnapshot(mid, Date.parse("2026-12-22T13:30:00Z"));
  assert.equal(midSnap.newSnow24hIn, Math.round(cmToInches(24) * 10) / 10);
  assert.equal(midSnap.newSnow48hIn, null);

  // hours = 72, currentIdx = 60 (only 12 future hours; past 24h/48h complete)
  const shortFuture = buildZonedFixture(-8 * 3600, "2026-12-21T00:00", 72);
  shortFuture.hourly.snowfall.fill(1);
  const shortFutureSnap = parseSnapshot(shortFuture, Date.parse("2026-12-23T20:15:00Z"));
  assert.equal(shortFutureSnap.newSnow24hIn, Math.round(cmToInches(24) * 10) / 10);
  assert.equal(shortFutureSnap.newSnow48hIn, Math.round(cmToInches(48) * 10) / 10);
  assert.equal(shortFutureSnap.forecastSnow48hIn, null);
  assert.equal(shortFutureSnap.maxHighTemp48hF, null);
  assert.equal(shortFutureSnap.skyCoverAvg, null);
  assert.equal(shortFutureSnap.windGustMaxMph, null);

  // hours = 84, currentIdx = 60 (24 future hours complete, 48 future hours truncated)
  const dayFuture = buildZonedFixture(-8 * 3600, "2026-12-21T00:00", 84);
  dayFuture.hourly.snowfall.fill(1);
  const dayFutureSnap = parseSnapshot(dayFuture, Date.parse("2026-12-23T20:15:00Z"));
  assert.equal(dayFutureSnap.skyCoverAvg, 40);
  assert.equal(dayFutureSnap.windGustMaxMph, Math.round(kmhToMph(20)));
  assert.equal(dayFutureSnap.forecastSnow48hIn, null);
  assert.equal(dayFutureSnap.maxHighTemp48hF, null);

  // Shorter snowfall array truncates only the forecast window.
  const shortArr = buildZonedFixture(0);
  shortArr.hourly.snowfall = new Array(80).fill(1);
  const shortArrSnap = parseSnapshot(shortArr, Date.parse("2026-12-23T12:15:00Z"));
  assert.equal(shortArrSnap.newSnow24hIn, Math.round(cmToInches(24) * 10) / 10);
  assert.equal(shortArrSnap.newSnow48hIn, Math.round(cmToInches(48) * 10) / 10);
  assert.equal(shortArrSnap.forecastSnow48hIn, null);
});

test("parseSnapshot returns null for rolling windows with null, NaN, Infinity, gaps, duplicates, or rolled dates", () => {
  const nowMs = Date.parse("2026-12-23T12:15:00Z"); // idx 60

  // Single null in past 24h invalidates both 24h and 48h past snow totals.
  const nullPast = buildZonedFixture(0);
  nullPast.hourly.snowfall.fill(1);
  nullPast.hourly.snowfall[50] = null;
  const nullPastSnap = parseSnapshot(nullPast, nowMs);
  assert.equal(nullPastSnap.newSnow24hIn, null);
  assert.equal(nullPastSnap.newSnow48hIn, null);
  assert.equal(nullPastSnap.forecastSnow48hIn, Math.round(cmToInches(48) * 10) / 10);

  // Non-finite values in any rolling window never get skipped to invent partial results.
  const nonFinite = buildZonedFixture(0);
  nonFinite.hourly.snowfall.fill(1);
  nonFinite.hourly.snowfall[70] = Number.NaN;
  nonFinite.hourly.temperature_2m[75] = Number.POSITIVE_INFINITY;
  nonFinite.hourly.cloud_cover[65] = null;
  nonFinite.hourly.wind_gusts_10m[68] = Number.NaN;
  const nfSnap = parseSnapshot(nonFinite, nowMs);
  assert.equal(nfSnap.newSnow24hIn, Math.round(cmToInches(24) * 10) / 10);
  assert.equal(nfSnap.forecastSnow48hIn, null);
  assert.equal(nfSnap.maxHighTemp48hF, null);
  assert.equal(nfSnap.skyCoverAvg, null);
  assert.equal(nfSnap.windGustMaxMph, null);

  // Timestamp gap inside past 24h (index 50 dropped) must not aggregate 25 hours as 24h.
  const gapped = buildZonedFixture(0);
  gapped.hourly.snowfall.fill(1);
  for (const values of Object.values(gapped.hourly)) {
    (values as Array<string | number | null>).splice(50, 1);
  }
  const gappedSnap = parseSnapshot(gapped, nowMs);
  assert.equal(gappedSnap.currentHour, "2026-12-23T12:00:00+00:00");
  assert.equal(gappedSnap.newSnow24hIn, null);
  assert.equal(gappedSnap.newSnow48hIn, null);
  assert.equal(gappedSnap.forecastSnow48hIn, Math.round(cmToInches(48) * 10) / 10);

  // Duplicate current hour fails closed instead of picking an arbitrary copy.
  const dup = buildZonedFixture(0);
  dup.hourly.time.splice(60, 0, dup.hourly.time[60]);
  dup.hourly.snow_depth.splice(60, 0, 2.5);
  const dupSnap = parseSnapshot(dup, nowMs);
  assert.equal(dupSnap.currentHour, null);
  assert.equal(dupSnap.snowDepthIn, null);
  assert.equal(dupSnap.snowingNow, false);

  // Rolled calendar date ("2026-02-30T12:00") must not match 2026-03-02T12:15Z.
  const rolled = buildZonedFixture(0, "2026-02-27T00:00", 120);
  rolled.hourly.time = ["2026-02-30T12:00"];
  rolled.hourly.snow_depth = [1.0];
  const rolledSnap = parseSnapshot(rolled, Date.parse("2026-03-02T12:15:00Z"));
  assert.equal(rolledSnap.currentHour, null);
  assert.equal(rolledSnap.snowDepthIn, null);
});

test("live snapshot and hourly fetches validate utc_offset_seconds while preserving valid boundaries and fixture calls", async () => {
  const invalidOffsets: unknown[] = [undefined, null, "-07:00", Number.NaN, 1800.5, 1830, -13 * 3600, 15 * 3600];
  for (const offset of invalidOffsets) {
    const body = { ...buildZonedFixture(0), utc_offset_seconds: offset };
    if (offset === undefined) delete (body as Record<string, unknown>).utc_offset_seconds;
    const failures: Array<{ kind: string; status: number | null; reason: string | null }> = [];
    const snap = await getOpenMeteoSnapshot(
      40.5,
      -111.6,
      9000,
      (f) => failures.push({ kind: f.kind, status: f.status, reason: f.reason }),
      {
        fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch,
        now: () => new Date("2026-12-23T12:15:00Z"),
      },
    );
    assert.equal(snap, null, `offset=${String(offset)}`);
    assert.equal(failures.length, 1, `offset=${String(offset)}`);
    assert.equal(failures[0].kind, "other", `offset=${String(offset)}`);
    assert.equal(failures[0].status, 200, `offset=${String(offset)}`);
    assert.match(failures[0].reason ?? "", /utc_offset_seconds/);

    const hourly = await getOpenMeteoHourly(40.5, -111.6, 9000, {
      fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch,
      now: () => new Date("2026-12-23T12:15:00Z"),
    });
    assert.equal(hourly, null, `hourly offset=${String(offset)}`);
  }

  // Documented boundary and quarter-hour offsets pass live validation.
  const validCases = [
    { offset: -12 * 3600, start: "2026-12-21T00:00", now: "2026-12-24T00:15:00Z", expected: "2026-12-23T12:00:00-12:00" },
    { offset: 0, start: "2026-12-21T00:00", now: "2026-12-23T12:15:00Z", expected: "2026-12-23T12:00:00+00:00" },
    { offset: 20700, start: "2026-12-21T00:00", now: "2026-12-23T06:30:00Z", expected: "2026-12-23T12:00:00+05:45" },
    { offset: 14 * 3600, start: "2026-12-21T00:00", now: "2026-12-22T22:15:00Z", expected: "2026-12-23T12:00:00+14:00" },
  ];
  for (const c of validCases) {
    const body = buildZonedFixture(c.offset, c.start);
    const snap = await getOpenMeteoSnapshot(40.5, -111.6, 9000, undefined, {
      fetchImpl: (async () => new Response(JSON.stringify(body), { status: 200 })) as typeof fetch,
      now: () => new Date(c.now),
    });
    assert.equal(snap?.currentHour, c.expected);
  }

  // Direct parseSnapshot rejects invalid present utc_offset_seconds.
  const badDirect = buildZonedFixture(0);
  badDirect.utc_offset_seconds = 15 * 3600;
  assert.equal(parseSnapshot(badDirect, Date.parse("2026-12-23T12:15:00Z")).currentHour, null);
});

test("parseHourly and getOpenMeteoHourly start from the actual resort-local current hour and guard empty or missing hours", async () => {
  const data = buildZonedFixture(-7 * 3600);
  const nowMs = Date.parse("2026-12-23T21:30:00Z"); // 2026-12-23T14:30:00-07:00 (idx 62)

  const hourly = parseHourly(data, nowMs);
  assert.equal(hourly.length, 48);
  assert.equal(hourly[0].time, "2026-12-23T14:00:00-07:00");
  assert.equal(hourly[47].time, "2026-12-25T13:00:00-07:00");

  const liveHourly = await getOpenMeteoHourly(40.5, -111.6, 9000, {
    fetchImpl: (async () => new Response(JSON.stringify(data), { status: 200 })) as typeof fetch,
    nowMs,
  });
  assert.equal(liveHourly?.length, 48);
  assert.equal(liveHourly?.[0].time, "2026-12-23T14:00:00-07:00");

  // Missing current hour with explicit nowMs yields [] / null instead of midnight or last entry.
  assert.deepEqual(parseHourly(data, Date.parse("2027-01-10T00:00:00Z")), []);
  const liveMissing = await getOpenMeteoHourly(40.5, -111.6, 9000, {
    fetchImpl: (async () => new Response(JSON.stringify(data), { status: 200 })) as typeof fetch,
    nowMs: Date.parse("2027-01-10T00:00:00Z"),
  });
  assert.equal(liveMissing, null);

  // Empty hourly.time must never emit "undefined+00:00".
  const empty = buildZonedFixture(0);
  empty.hourly.time = [];
  assert.deepEqual(parseHourly(empty), []);

  // Daily slices remain aligned with local midnight (PAST_DAYS = 2).
  assert.equal(parseForecast(data)[0].date, "2026-12-23");
  assert.equal(parseForecast(data)[0].dow, "Today");
});

test("getOpenMeteoSnapshot classifies HTTP 200 error:true rate-limit and transient responses for bounded retry", async () => {
  const valid = buildZonedFixture(0);
  const now = new Date("2026-12-23T12:15:00Z");

  // Minutely HTTP 200 error:true is classified as 429 and recovered on retry.
  let rateCalls = 0;
  const waits: number[] = [];
  const rateResult = await withOpenMeteoRetry(
    (onFailure) => getOpenMeteoSnapshot(40.5, -111.6, 9000, onFailure, {
      fetchImpl: (async () => {
        rateCalls++;
        if (rateCalls === 1) {
          return new Response(JSON.stringify({ error: true, reason: "Minutely API request limit exceeded. Please try again in one minute." }), { status: 200 });
        }
        return new Response(JSON.stringify(valid), { status: 200 });
      }) as typeof fetch,
      now: () => now,
    }),
    { sleep: async (ms) => void waits.push(ms), now: () => now },
  );
  assert.equal(rateCalls, 2);
  assert.equal(rateResult.failures[0].kind, "429");
  assert.equal(rateResult.failures[0].status, 200);
  assert.deepEqual(waits, [60_000]);
  assert.equal(rateResult.value?.currentHour, "2026-12-23T12:00:00+00:00");

  // Transient HTTP 200 error:true is classified as 5xx and recovered on retry.
  let tempCalls = 0;
  const tempWaits: number[] = [];
  const tempResult = await withOpenMeteoRetry(
    (onFailure) => getOpenMeteoSnapshot(40.5, -111.6, 9000, onFailure, {
      fetchImpl: (async () => {
        tempCalls++;
        if (tempCalls === 1) {
          return new Response(JSON.stringify({ error: true, reason: "Temporarily unavailable. Please try again later." }), { status: 200 });
        }
        return new Response(JSON.stringify(valid), { status: 200 });
      }) as typeof fetch,
      now: () => now,
    }),
    { sleep: async (ms) => void tempWaits.push(ms), now: () => now },
  );
  assert.equal(tempCalls, 2);
  assert.equal(tempResult.failures[0].kind, "5xx");
  assert.equal(tempResult.failures[0].status, 200);
  assert.deepEqual(tempWaits, [2_000]);
  assert.ok(tempResult.value);

  // HTTP 200 timeout envelope is classified as timeout and retried.
  let timeoutCalls = 0;
  const timeoutResult = await withOpenMeteoRetry(
    (onFailure) => getOpenMeteoSnapshot(40.5, -111.6, 9000, onFailure, {
      fetchImpl: (async () => {
        timeoutCalls++;
        if (timeoutCalls === 1) {
          return new Response(JSON.stringify({ error: true, reason: "Request timed out" }), { status: 200 });
        }
        return new Response(JSON.stringify(valid), { status: 200 });
      }) as typeof fetch,
      now: () => now,
    }),
    { sleep: async () => {}, now: () => now },
  );
  assert.equal(timeoutCalls, 2);
  assert.equal(timeoutResult.failures[0].kind, "timeout");
  assert.equal(timeoutResult.failures[0].status, 200);

  // Daily limit and invalid input on HTTP 200 stop after 1 attempt.
  for (const c of [
    { reason: "Daily API request limit exceeded. Please try again tomorrow.", kind: "429" },
    { reason: "Invalid coordinate", kind: "other" },
    { reason: "Latitude must be in range of -90 to 90°.", kind: "other" },
  ]) {
    let calls = 0;
    const r = await withOpenMeteoRetry(
      (onFailure) => getOpenMeteoSnapshot(40.5, -111.6, 9000, onFailure, {
        fetchImpl: (async () => {
          calls++;
          return new Response(JSON.stringify({ error: true, reason: c.reason }), { status: 200 });
        }) as typeof fetch,
        now: () => now,
      }),
      { sleep: async () => {}, now: () => now },
    );
    assert.equal(calls, 1, c.reason);
    assert.equal(r.value, null, c.reason);
    assert.equal(r.failures[0].kind, c.kind, c.reason);
    assert.equal(r.failures[0].status, 200, c.reason);
  }
});
