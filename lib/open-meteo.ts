import type { WeatherPeriod, HourlyWeather } from "./types";
import { parseLocalParts, windChill } from "./weather";
import { hasCurrentSnowForecast } from "./snow-forecast";
import { describeHttpFailure, describeThrownFailure, readFailureBody, type OpenMeteoFailureHandler } from "./open-meteo-failure";
import { classifyProviderErrorReason } from "./open-meteo-retry";

// ─────────────────────────────────────────────────────────────
// Open-Meteo API helpers — free, keyless, global weather model.
// Used for resorts with no SNOTEL station (South America + any
// other non-US/CA resort). All fetches MUST be server-side.
// ─────────────────────────────────────────────────────────────

const OPEN_METEO_BASE = "https://api.open-meteo.com/v1/forecast";
// See lib/weather.ts's NWS_TIMEOUT_MS for why: caps a hung upstream call so
// it can't hang the page render; the existing try/catch below turns the
// abort into the same `null` result as any other Open-Meteo failure.
const OPEN_METEO_TIMEOUT_MS = 5_000;
const PAST_DAYS = 2;
const NOW_IDX = PAST_DAYS * 24; // legacy fallback index when parseHourly is called without nowMs
const HOUR_MS = 3600_000;
// Documented real-world IANA UTC offset bounds (UTC-12:00 through UTC+14:00).
const MIN_UTC_OFFSET_SECONDS = -12 * 3600;
const MAX_UTC_OFFSET_SECONDS = 14 * 3600;

export const EXPECTED_HOURLY_UNITS: Record<string, string> = {
  time: "iso8601",
  snowfall: "cm",
  snow_depth: "m",
  temperature_2m: "°C",
  wind_gusts_10m: "km/h",
  cloud_cover: "%",
  freezing_level_height: "m",
  precipitation_probability: "%",
};

const REQUIRED_HOURLY_ARRAYS = [
  "time",
  "snowfall",
  "snow_depth",
  "temperature_2m",
  "wind_gusts_10m",
  "cloud_cover",
  "freezing_level_height",
  "weathercode",
  "precipitation_probability",
] as const;

const REQUIRED_FOR_HOURLY_ARRAYS = [
  "time",
  "snowfall",
  "temperature_2m",
  "wind_speed_10m",
  "wind_direction_10m",
  "weathercode",
  "precipitation_probability",
] as const;

type OpenMeteoValidationMode = "forecast" | "hourly" | "snapshot";

export interface OpenMeteoFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  nowMs?: number;
  now?: () => Date;
}

// ── Unit conversions ──────────────────────────────────────────

export function cmToInches(cm: number): number {
  return cm / 2.54;
}

export function metersToInches(m: number): number {
  return m * 39.3701;
}

export function metersToFeet(m: number): number {
  return m * 3.28084;
}

export function feetToMeters(ft: number): number {
  return ft / 3.28084;
}

export function celsiusToFahrenheit(c: number): number {
  return (c * 9) / 5 + 32;
}

export function kmhToMph(kmh: number): number {
  return kmh * 0.621371;
}

// ── Weather code mapping (WMO codes → PeakCam condition slugs) ─
// Slugs match forecastToCondition() in lib/weather.ts so the same
// WeatherIcon set renders regardless of data source.

const WEATHER_CODE_CONDITION: Record<number, string> = {
  0: "clear", 1: "partly-cloudy", 2: "partly-cloudy", 3: "cloudy",
  45: "fog", 48: "fog",
  51: "rain", 53: "rain", 55: "rain",
  56: "freezing-rain", 57: "freezing-rain",
  61: "rain", 63: "rain", 65: "rain",
  66: "freezing-rain", 67: "freezing-rain",
  71: "light-snow", 73: "light-snow", 75: "heavy-snow", 77: "light-snow",
  80: "rain", 81: "rain", 82: "rain",
  85: "light-snow", 86: "heavy-snow",
  95: "rain", 96: "rain", 99: "rain",
};

export function weatherCodeToCondition(code: number): string {
  return WEATHER_CODE_CONDITION[code] ?? "partly-cloudy";
}

const WEATHER_CODE_LABEL: Record<number, string> = {
  0: "Clear", 1: "Mostly Clear", 2: "Partly Cloudy", 3: "Overcast",
  45: "Fog", 48: "Freezing Fog",
  51: "Light Drizzle", 53: "Drizzle", 55: "Heavy Drizzle",
  56: "Freezing Drizzle", 57: "Freezing Drizzle",
  61: "Light Rain", 63: "Rain", 65: "Heavy Rain",
  66: "Freezing Rain", 67: "Freezing Rain",
  71: "Light Snow", 73: "Snow", 75: "Heavy Snow", 77: "Snow Grains",
  80: "Rain Showers", 81: "Rain Showers", 82: "Violent Rain Showers",
  85: "Snow Showers", 86: "Heavy Snow Showers",
  95: "Thunderstorm", 96: "Thunderstorm", 99: "Thunderstorm",
};

export function weatherCodeToLabel(code: number): string {
  return WEATHER_CODE_LABEL[code] ?? "Variable";
}

const COMPASS_POINTS = [
  "N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE",
  "S", "SSW", "SW", "WSW", "W", "WNW", "NW", "NNW",
];

export function degreesToCompass(deg: number): string {
  const idx = Math.round((deg % 360) / 22.5) % 16;
  return COMPASS_POINTS[idx];
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ── Raw API response shape (subset we use) ────────────────────

interface OpenMeteoHourlyBlock {
  time: string[];
  snowfall: Array<number | null>;
  snow_depth: Array<number | null>;
  temperature_2m: Array<number | null>;
  wind_gusts_10m: Array<number | null>;
  wind_speed_10m: Array<number | null>;
  wind_direction_10m: Array<number | null>;
  cloud_cover: Array<number | null>;
  freezing_level_height: Array<number | null>;
  weathercode: Array<number | null>;
  precipitation_probability: Array<number | null>;
}

interface OpenMeteoDailyBlock {
  time: string[];
  weathercode: number[];
  temperature_2m_max: number[];
  temperature_2m_min: number[];
  snowfall_sum: number[];
  precipitation_probability_max: number[];
  wind_gusts_10m_max: number[];
  wind_direction_10m_dominant: number[];
}

export interface OpenMeteoResponse {
  utc_offset_seconds?: number;
  hourly_units?: Partial<Record<string, string>>;
  elevation: number;
  hourly: OpenMeteoHourlyBlock;
  daily: OpenMeteoDailyBlock;
}

// ── Fetch ──────────────────────────────────────────────────────

function isValidUtcOffsetSeconds(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value % 60 === 0 &&
    value >= MIN_UTC_OFFSET_SECONDS &&
    value <= MAX_UTC_OFFSET_SECONDS
  );
}

function hasInvalidUtcOffset(data: OpenMeteoResponse): boolean {
  return data.utc_offset_seconds !== undefined && !isValidUtcOffsetSeconds(data.utc_offset_seconds);
}

function validatePayload(payload: unknown, mode: OpenMeteoValidationMode): { errorEnvelope: string | null; reason: string | null } {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { errorEnvelope: null, reason: "malformed Open-Meteo response: expected JSON object" };
  }
  const obj = payload as Record<string, unknown>;
  if (obj.error === true) {
    return { errorEnvelope: JSON.stringify(payload), reason: null };
  }
  if (mode === "forecast") {
    if (obj.utc_offset_seconds !== undefined && !isValidUtcOffsetSeconds(obj.utc_offset_seconds)) {
      return { errorEnvelope: null, reason: "malformed Open-Meteo response: missing or invalid utc_offset_seconds" };
    }
    return { errorEnvelope: null, reason: null };
  }
  if (!isValidUtcOffsetSeconds(obj.utc_offset_seconds)) {
    return { errorEnvelope: null, reason: "malformed Open-Meteo response: missing or invalid utc_offset_seconds" };
  }
  if (!obj.hourly || typeof obj.hourly !== "object" || Array.isArray(obj.hourly)) {
    return { errorEnvelope: null, reason: "malformed Open-Meteo response: missing hourly block" };
  }
  const hourly = obj.hourly as Record<string, unknown>;
  const requiredArrays = mode === "snapshot" ? REQUIRED_HOURLY_ARRAYS : REQUIRED_FOR_HOURLY_ARRAYS;
  for (const key of requiredArrays) {
    if (!Array.isArray(hourly[key])) {
      return { errorEnvelope: null, reason: `malformed Open-Meteo response: hourly.${key} is not an array` };
    }
  }
  if (!(hourly.time as unknown[]).every((entry) => typeof entry === "string")) {
    return { errorEnvelope: null, reason: "malformed Open-Meteo response: hourly.time contains non-string entry" };
  }
  if (obj.hourly_units != null) {
    if (typeof obj.hourly_units !== "object" || Array.isArray(obj.hourly_units)) {
      return { errorEnvelope: null, reason: "malformed Open-Meteo response: hourly_units is not an object" };
    }
    const units = obj.hourly_units as Record<string, unknown>;
    for (const [key, expected] of Object.entries(EXPECTED_HOURLY_UNITS)) {
      const actual = units[key];
      if (typeof actual === "string" && actual !== "" && actual !== "undefined" && actual !== expected) {
        return { errorEnvelope: null, reason: `unexpected Open-Meteo unit for hourly.${key}: got ${actual}, expected ${expected}` };
      }
    }
  }
  return { errorEnvelope: null, reason: null };
}

async function fetchOpenMeteo(
  lat: number,
  lng: number,
  elevationFt?: number | null,
  // model-sync passes this to log why a resort failed; the result is unchanged.
  onFailure?: OpenMeteoFailureHandler,
  options?: OpenMeteoFetchOptions,
  mode: OpenMeteoValidationMode = "forecast",
): Promise<OpenMeteoResponse | null> {
  // The model job parses eight hourly series. Open-Meteo supplies time
  // automatically and charges extra for requests over ten variables.
  // Keep the shared forecast + hourly URL stable for the resort page cache.
  const fields: Record<string, string> = mode === "snapshot" ? {
    hourly: REQUIRED_HOURLY_ARRAYS.filter((key) => key !== "time").join(","),
  } : {
    hourly:
      "snowfall,snow_depth,temperature_2m,wind_gusts_10m,wind_speed_10m,wind_direction_10m,cloud_cover,freezing_level_height,weathercode,precipitation_probability",
    daily:
      "weathercode,temperature_2m_max,temperature_2m_min,snowfall_sum,precipitation_probability_max,wind_gusts_10m_max,wind_direction_10m_dominant",
  };
  const params = new URLSearchParams({
    latitude: lat.toFixed(4),
    longitude: lng.toFixed(4),
    ...fields,
    past_days: String(PAST_DAYS),
    forecast_days: "7",
    timezone: "auto",
  });
  if (elevationFt != null) {
    params.set("elevation", String(Math.round(feetToMeters(elevationFt))));
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const timeoutMs = options?.timeoutMs ?? OPEN_METEO_TIMEOUT_MS;
  const getNow = options?.now ?? (() => new Date());

  try {
    const res = await fetchImpl(`${OPEN_METEO_BASE}?${params}`, {
      next: { revalidate: 3600 },
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      if (onFailure) onFailure(describeHttpFailure(res, await readFailureBody(res), getNow()));
      return null;
    }
    const payload: unknown = await res.json();
    const check = validatePayload(payload, mode);
    if (check.errorEnvelope != null) {
      if (onFailure) {
        const failure = describeHttpFailure(res, check.errorEnvelope, getNow());
        if (failure.kind === "other" && res.status === 200) {
          failure.kind = classifyProviderErrorReason(failure.reason);
        }
        onFailure(failure);
      }
      return null;
    }
    if (check.reason != null) {
      onFailure?.({
        at: getNow().toISOString(),
        kind: "other",
        status: res.status,
        retryAfter: null,
        rateLimit: {},
        reason: check.reason,
        error: null,
      });
      return null;
    }
    return payload as OpenMeteoResponse;
  } catch (err) {
    onFailure?.(describeThrownFailure(err, getNow()));
    return null;
  }
}

// ── Windowed aggregation helpers ───────────────────────────────

function round1(value: number): number {
  return Math.round(value * 10) / 10;
}

function finiteAt(arr: readonly (number | null | undefined)[] | undefined, idx: number): number | null {
  if (!arr || idx < 0 || idx >= arr.length) return null;
  const value = arr[idx];
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function completeWindowValues(
  data: OpenMeteoResponse,
  arr: readonly (number | null | undefined)[] | undefined,
  currentIdx: number,
  anchorStartMs: number,
  start: number,
  count: number,
): number[] | null {
  if (!arr || count <= 0 || start < 0) return null;
  if (start + count > arr.length || start + count > data.hourly.time.length) return null;
  const values: number[] = [];
  for (let i = start; i < start + count; i++) {
    const expectedMs = anchorStartMs + (i - currentIdx) * HOUR_MS;
    if (parseHourStartMs(data, data.hourly.time[i]) !== expectedMs) return null;
    const value = arr[i];
    if (typeof value !== "number" || !Number.isFinite(value)) return null;
    values.push(value);
  }
  return values;
}

function sumWindow(
  data: OpenMeteoResponse,
  arr: readonly (number | null | undefined)[] | undefined,
  currentIdx: number,
  anchorStartMs: number,
  start: number,
  count: number,
): number | null {
  const values = completeWindowValues(data, arr, currentIdx, anchorStartMs, start, count);
  if (!values) return null;
  return values.reduce((total, value) => total + value, 0);
}

function maxWindow(
  data: OpenMeteoResponse,
  arr: readonly (number | null | undefined)[] | undefined,
  currentIdx: number,
  anchorStartMs: number,
  start: number,
  count: number,
): number | null {
  const values = completeWindowValues(data, arr, currentIdx, anchorStartMs, start, count);
  if (!values) return null;
  let max = -Infinity;
  for (const value of values) max = Math.max(max, value);
  return max;
}

function avgWindow(
  data: OpenMeteoResponse,
  arr: readonly (number | null | undefined)[] | undefined,
  currentIdx: number,
  anchorStartMs: number,
  start: number,
  count: number,
): number | null {
  const values = completeWindowValues(data, arr, currentIdx, anchorStartMs, start, count);
  if (!values) return null;
  return values.reduce((total, value) => total + value, 0) / values.length;
}

/** "+HH:MM" / "-HH:MM" zone designator for a UTC offset in seconds (`utc_offset_seconds`). */
export function formatUtcOffset(seconds: number): string {
  const sign = seconds < 0 ? "-" : "+";
  const abs = Math.abs(Math.trunc(seconds));
  const hh = String(Math.floor(abs / 3600)).padStart(2, "0");
  const mm = String(Math.floor((abs % 3600) / 60)).padStart(2, "0");
  return `${sign}${hh}:${mm}`;
}

const HAS_ZONE_RE = /(?:Z|[+-]\d{2}:?\d{2})$/;
const MINUTE_PRECISION_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/**
 * Open-Meteo (requested with timezone=auto) returns resort-local wall times
 * with no zone designator ("2026-07-12T12:00") and reports the offset once as
 * `utc_offset_seconds`. Re-attach that offset so the string is at the same
 * time an exact instant (Date.parse, for hasCurrentSnowForecast and
 * findCurrentHourIndex) and the resort's own wall clock (lib/weather.ts
 * parseLocalParts, for bucketIntoPeriods). Never parse these in the server
 * timezone, and never emit them as UTC "Z" — that threw the local hour away
 * and mislabelled the forecast table's periods (code review P1-7).
 */
function hourlyTime(data: OpenMeteoResponse, time: string): string {
  if (HAS_ZONE_RE.test(time)) return time;
  const withSeconds = MINUTE_PRECISION_RE.test(time) ? `${time}:00` : time;
  return `${withSeconds}${formatUtcOffset(data.utc_offset_seconds ?? 0)}`;
}

function parseHourStartMs(data: OpenMeteoResponse, time: string): number {
  if (typeof time !== "string") return NaN;
  const stamped = hourlyTime(data, time);
  // Reject rolled civil dates (e.g. Feb 30) that V8's Date.parse would silently normalize.
  if (!parseLocalParts(stamped)) return NaN;
  return Date.parse(stamped);
}

/** Only a unique interval containing now qualifies; never pick a stale, future, or duplicate hour. */
function findCurrentHourIndex(data: OpenMeteoResponse, nowMs: number): number {
  if (!Number.isFinite(nowMs)) return -1;
  let match = -1;
  for (let i = 0; i < data.hourly.time.length; i++) {
    const start = parseHourStartMs(data, data.hourly.time[i]);
    if (start <= nowMs && nowMs < start + HOUR_MS) {
      if (match >= 0) return -1;
      match = i;
    }
  }
  return match;
}

// ── Snapshot (current conditions, for the conditions engine) ──

export interface OpenMeteoSnapshot {
  snowDepthIn: number | null;
  newSnow24hIn: number | null;
  newSnow48hIn: number | null;
  forecastSnow48hIn: number | null;
  maxHighTemp48hF: number | null;
  skyCoverAvg: number | null;
  windGustMaxMph: number | null;
  freezingLevelFt: number | null;
  tempF: number | null;
  snowingNow: boolean;
  /** Resort-local ISO timestamp (with UTC offset) that anchored this snapshot, or null if missing. */
  currentHour: string | null;
}

function emptySnapshot(): OpenMeteoSnapshot {
  return {
    snowDepthIn: null,
    newSnow24hIn: null,
    newSnow48hIn: null,
    forecastSnow48hIn: null,
    maxHighTemp48hF: null,
    skyCoverAvg: null,
    windGustMaxMph: null,
    freezingLevelFt: null,
    tempF: null,
    snowingNow: false,
    currentHour: null,
  };
}

export function parseSnapshot(data: OpenMeteoResponse, nowMs = Date.now()): OpenMeteoSnapshot {
  if (!Number.isFinite(nowMs) || hasInvalidUtcOffset(data)) return emptySnapshot();
  const h = data.hourly;
  const currentIdx = findCurrentHourIndex(data, nowMs);

  // Never anchor depth or rolling windows on a fixed midnight index or last
  // array entry when the provider's current local hour is missing.
  if (currentIdx < 0) return emptySnapshot();

  const anchorStartMs = parseHourStartMs(data, h.time[currentIdx]);
  // Per https://open-meteo.com/en/docs hourly variable table: snow_depth is
  // instantaneous meters while snowfall is the sum of the PRECEDING hour (cm).
  // Complete prior 24h/48h settled windows therefore end at currentIdx inclusive
  // (currentIdx - 23..currentIdx, currentIdx - 47..currentIdx), and the future
  // 48h forecast starts at currentIdx + 1 with no overlap.
  const snowDepthM = finiteAt(h.snow_depth, currentIdx);
  const newSnow24hCm = sumWindow(data, h.snowfall, currentIdx, anchorStartMs, currentIdx - 23, 24);
  const newSnow48hCm = sumWindow(data, h.snowfall, currentIdx, anchorStartMs, currentIdx - 47, 48);
  const forecastSnowCm = sumWindow(data, h.snowfall, currentIdx, anchorStartMs, currentIdx + 1, 48);
  const maxHighC = maxWindow(data, h.temperature_2m, currentIdx, anchorStartMs, currentIdx, 48);
  const skyCover = avgWindow(data, h.cloud_cover, currentIdx, anchorStartMs, currentIdx, 24);
  const windGustKmh = maxWindow(data, h.wind_gusts_10m, currentIdx, anchorStartMs, currentIdx, 24);
  const freezingLevelM = finiteAt(h.freezing_level_height, currentIdx);
  const tempC = finiteAt(h.temperature_2m, currentIdx);

  const currentHour = hourlyTime(data, h.time[currentIdx]);
  const currentSnowfall = finiteAt(h.snowfall, currentIdx);
  const currentCode = finiteAt(h.weathercode, currentIdx);
  const currentPrecipProb = finiteAt(h.precipitation_probability, currentIdx);
  const snowingNow = currentSnowfall != null && currentSnowfall > 0 && currentCode != null
    && hasCurrentSnowForecast([{
      time: currentHour,
      shortForecast: weatherCodeToLabel(currentCode),
      precipProbability: currentPrecipProb ?? 0,
    }], nowMs);

  return {
    snowDepthIn: snowDepthM != null ? round1(metersToInches(snowDepthM)) : null,
    newSnow24hIn: newSnow24hCm != null ? round1(cmToInches(newSnow24hCm)) : null,
    newSnow48hIn: newSnow48hCm != null ? round1(cmToInches(newSnow48hCm)) : null,
    forecastSnow48hIn: forecastSnowCm != null ? round1(cmToInches(forecastSnowCm)) : null,
    maxHighTemp48hF: maxHighC != null ? Math.round(celsiusToFahrenheit(maxHighC)) : null,
    skyCoverAvg: skyCover != null ? Math.round(skyCover) : null,
    windGustMaxMph: windGustKmh != null ? Math.round(kmhToMph(windGustKmh)) : null,
    freezingLevelFt: freezingLevelM != null ? Math.round(metersToFeet(freezingLevelM)) : null,
    tempF: tempC != null ? Math.round(celsiusToFahrenheit(tempC)) : null,
    snowingNow,
    currentHour,
  };
}

// ── Forecast (7-day) ────────────────────────────────────────────

export function parseForecast(data: OpenMeteoResponse): WeatherPeriod[] {
  const d = data.daily;
  const days: WeatherPeriod[] = [];

  for (let i = PAST_DAYS; i < d.time.length && days.length < 7; i++) {
    const code = d.weathercode[i];
    const high = Math.round(celsiusToFahrenheit(d.temperature_2m_max[i]));
    const low = Math.round(celsiusToFahrenheit(d.temperature_2m_min[i]));
    const windSpeed = Math.round(kmhToMph(d.wind_gusts_10m_max[i]));

    days.push({
      date: d.time[i],
      dow: days.length === 0 ? "Today" : DAY_NAMES[new Date(d.time[i]).getUTCDay()],
      condition: weatherCodeToCondition(code),
      high,
      low,
      snowInches: Math.round(cmToInches(d.snowfall_sum[i]) * 10) / 10,
      shortForecast: weatherCodeToLabel(code),
      windSpeed,
      windDirection: degreesToCompass(d.wind_direction_10m_dominant[i]),
      windGust: windSpeed,
      precipProbability: d.precipitation_probability_max[i] ?? null,
      feelsLike: windChill(high, windSpeed),
    });
  }

  return days;
}

// ── Hourly (next 48h) ────────────────────────────────────────────

/**
 * Next 48 hours starting at the resort-local hour containing `nowMs` when
 * supplied (used by `getOpenMeteoHourly`); omitting `nowMs` keeps the legacy
 * `NOW_IDX` midnight start for clock-less fixture tests.
 */
export function parseHourly(data: OpenMeteoResponse, nowMs?: number): HourlyWeather[] {
  const h = data.hourly;
  if (hasInvalidUtcOffset(data) || !Array.isArray(h.time) || h.time.length === 0) return [];
  let startIdx: number;
  if (nowMs !== undefined) {
    startIdx = findCurrentHourIndex(data, nowMs);
    if (startIdx < 0) return [];
  } else {
    startIdx = Math.min(NOW_IDX, h.time.length - 1);
  }
  const hourly: HourlyWeather[] = [];

  for (let i = startIdx; i < startIdx + 48 && i < h.time.length; i++) {
    const temp = Math.round(celsiusToFahrenheit(h.temperature_2m[i] ?? 0));
    const windSpeed = Math.round(kmhToMph(h.wind_speed_10m[i] ?? 0));
    const code = h.weathercode[i] ?? 0;

    hourly.push({
      time: hourlyTime(data, h.time[i]),
      temperature: temp,
      windSpeed,
      windDirection: degreesToCompass(h.wind_direction_10m[i] ?? 0),
      shortForecast: weatherCodeToLabel(code),
      condition: weatherCodeToCondition(code),
      snowInches: round1(cmToInches(h.snowfall[i] ?? 0)),
      precipProbability: h.precipitation_probability[i] ?? 0,
      feelsLike: windChill(temp, windSpeed),
    });
  }

  return hourly;
}

// ── Public API (fetch + parse) ──────────────────────────────────

export async function getOpenMeteoSnapshot(
  lat: number,
  lng: number,
  elevationFt?: number | null,
  onFailure?: OpenMeteoFailureHandler,
  options?: OpenMeteoFetchOptions,
): Promise<OpenMeteoSnapshot | null> {
  const nowMs = options?.nowMs ?? options?.now?.().getTime() ?? Date.now();
  const data = await fetchOpenMeteo(lat, lng, elevationFt, onFailure, options, "snapshot");
  return data ? parseSnapshot(data, nowMs) : null;
}

export async function getOpenMeteoForecast(
  lat: number,
  lng: number,
  elevationFt?: number | null,
): Promise<WeatherPeriod[] | null> {
  const data = await fetchOpenMeteo(lat, lng, elevationFt, undefined, undefined, "forecast");
  if (!data) return null;
  const days = parseForecast(data);
  return days.length > 0 ? days : null;
}

export async function getOpenMeteoHourly(
  lat: number,
  lng: number,
  elevationFt?: number | null,
  options?: OpenMeteoFetchOptions,
): Promise<HourlyWeather[] | null> {
  const nowMs = options?.nowMs ?? options?.now?.().getTime() ?? Date.now();
  const data = await fetchOpenMeteo(lat, lng, elevationFt, undefined, options, "hourly");
  if (!data) return null;
  const hourly = parseHourly(data, nowMs);
  return hourly.length > 0 ? hourly : null;
}
