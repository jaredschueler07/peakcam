import type { WeatherPeriod, HourlyWeather, ForecastPeriod } from "./types";

// ─────────────────────────────────────────────────────────────
// National Weather Service API helpers
// Free — no API key required.
// All fetches MUST be server-side. NWS rate-limits aggressively.
// ─────────────────────────────────────────────────────────────

import { unstable_cache } from "next/cache";
import { NWS_TIMEOUT_MS, NWS_USER_AGENT } from "./nws-config";
import {
  NWS_FORECAST_REVALIDATE_SECONDS,
  NWS_ORIGIN,
  NWS_POINTS_REVALIDATE_SECONDS,
  createNwsClient,
  formatNwsError,
  isNwsBuildEnv,
  parseNwsUrl,
} from "./weather-nws";

export { NWS_TIMEOUT_MS, NWS_USER_AGENT };

/** Snow-related keywords in NWS short forecast strings. */
export const SNOW_KEYWORDS = [
  "snow", "blizzard", "flurr", "wintry", "sleet", "freezing",
];

/** Rough snow-inch estimate from NWS forecast string.
 *  NWS doesn't provide a structured snow amount in the basic forecast —
 *  this is a heuristic until we wire up the detailed hourly forecast. */
export function estimateSnow(shortForecast: string): number {
  const lower = shortForecast.toLowerCase();
  if (lower.includes("blizzard") || lower.includes("heavy snow")) return 8;
  if (lower.includes("snow")) return 3;
  if (lower.includes("flurr") || lower.includes("wintry mix")) return 1;
  return 0;
}

/** Map NWS shortForecast string to a condition key for WeatherIcon. */
export function forecastToCondition(shortForecast: string): string {
  const lower = shortForecast.toLowerCase();
  if (lower.includes("blizzard")) return "blizzard";
  if (lower.includes("heavy snow")) return "heavy-snow";
  if (lower.includes("snow") && lower.includes("rain")) return "mixed";
  if (lower.includes("wintry mix") || lower.includes("sleet")) return "mixed";
  if (lower.includes("snow") || lower.includes("flurr")) return "light-snow";
  if (lower.includes("freezing rain") || lower.includes("freezing drizzle")) return "freezing-rain";
  if (lower.includes("rain") || lower.includes("shower") || lower.includes("drizzle")) return "rain";
  if (lower.includes("thunder")) return "rain";
  if (lower.includes("fog") || lower.includes("haze") || lower.includes("mist")) return "fog";
  if (lower.includes("wind")) return "wind";
  if (lower.includes("partly") || lower.includes("mostly cloud")) return "partly-cloudy";
  if (lower.includes("cloud") || lower.includes("overcast")) return "cloudy";
  if (lower.includes("sunny") || lower.includes("clear")) return "clear";
  return "partly-cloudy";
}

/** Wind chill formula (NWS standard).
 *  Returns feelsLike temp in °F. */
export function windChill(tempF: number, windMph: number): number {
  if (tempF <= 50 && windMph >= 3) {
    return Math.round(
      35.74 +
        0.6215 * tempF -
        35.75 * Math.pow(windMph, 0.16) +
        0.4275 * tempF * Math.pow(windMph, 0.16)
    );
  }
  return tempF;
}

/** Parse wind speed string like "15 mph" or "10 to 20 mph" into a number. */
function parseWindSpeed(windStr: string): number {
  const matches = windStr.match(/(\d+)/g);
  if (!matches) return 0;
  const nums = matches.map(Number);
  // For ranges like "10 to 20 mph", take the higher value
  return Math.max(...nums);
}

interface NWSPeriod {
  name: string;
  /** ISO with the point's own offset, e.g. "2026-11-02T06:00:00-07:00". */
  startTime?: string;
  temperature: number;
  temperatureUnit: string;
  shortForecast: string;
  isDaytime: boolean;
  windSpeed?: string;
  windDirection?: string;
  probabilityOfPrecipitation?: { value: number | null };
}

// Pass the build timeout budget explicitly so standalone callers and runtime
// requests stay on the 6.5s / 10s caps.
const nwsClient = createNwsClient({ isBuild: isNwsBuildEnv(process.env) });

// The socket-level transport bypasses Next's fetch cache. Keep 24h reuse for
// static /points lookups and hourly reuse for forecast/hourly/grid across ISR
// requests, while letting standalone syncs run outside Next. Wrap nwsClient.load
// directly (it always throws on failure) so unstable_cache never caches null
// and Next keeps serving stale entries on revalidation error.
const getNwsPointsCached = process.env.NEXT_RUNTIME === "nodejs"
  ? unstable_cache(nwsClient.load, ["peakcam:nws:points:v1"], { revalidate: NWS_POINTS_REVALIDATE_SECONDS })
  : nwsClient.load;

const getNwsForecastCached = process.env.NEXT_RUNTIME === "nodejs"
  ? unstable_cache(nwsClient.load, ["peakcam:nws:v1"], { revalidate: NWS_FORECAST_REVALIDATE_SECONDS })
  : nwsClient.load;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function getNwsDocument(href: string): Promise<any> {
  const url = parseNwsUrl(href);
  return (url.pathname.startsWith("/points/") ? getNwsPointsCached : getNwsForecastCached)(url.href);
}

function logNwsFallback(endpoint: "forecast" | "hourly", lat: number, lng: number, err: unknown): void {
  const coords = Number.isFinite(lat) && Number.isFinite(lng) ? `${lat.toFixed(4)},${lng.toFixed(4)}` : "invalid";
  console.warn(`[PeakCam] NWS ${endpoint} unavailable for ${coords}: ${formatNwsError(err)}`);
}

/** Use only the office and integer grid coordinates, never response URLs. */
export async function resolveGridPoint(lat: number, lng: number) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) return null;
  const data = await getNwsDocument(`${NWS_ORIGIN}/points/${lat.toFixed(4)},${lng.toFixed(4)}`);
  const { gridId: office, gridX, gridY } = data?.properties ?? {};
  if (typeof office !== "string" || !/^[A-Z0-9]{3}$/.test(office) ||
    ![gridX, gridY].every((n) => Number.isInteger(n) && n >= 0 && n <= 9999)) return null;
  const base = `${NWS_ORIGIN}/gridpoints/${office}/${gridX},${gridY}`;
  return {
    office, gridX, gridY,
    forecastUrl: base + "/forecast",
    forecastHourlyUrl: base + "/forecast/hourly",
    forecastGridDataUrl: base,
  };
}

/**
 * Daily snowfall in inches keyed by YYYY-MM-DD (resort-local), from the stored
 * multi-model blend (lib/forecast/blend.ts via lib/public-api/forecast.ts).
 * When a caller passes one, the NWS periods take their snow amounts from it
 * and keep the NWS wording for the narrative; without one the keyword
 * heuristic stands in and the period says so in `snowSource`.
 */
export type SnowByDateInches = Record<string, number>;

/**
 * Collapse NWS day/night periods into daily forecast cards.
 * Preserves a leading nighttime period ("Tonight") so overnight snow/lows are
 * not lost after ~6pm local, and derives weekday abbreviations from
 * `startTime` instead of truncating NWS holiday names ("Thanksgiving Day").
 */
export function parseNwsForecastPeriods(
  periods: readonly NWSPeriod[],
  blendByDate?: SnowByDateInches | null,
): WeatherPeriod[] {
  const days: WeatherPeriod[] = [];
  let i = 0;
  while (i < periods.length && days.length < 5) {
    const p = periods[i];
    const next = periods[i + 1];

    if (i === 0 && !p.isDaytime) {
      const ws = p.windSpeed ? parseWindSpeed(p.windSpeed) : null;
      const temp = p.temperature;
      const date = p.startTime ? parseLocalParts(p.startTime)?.dateKey : undefined;
      const blended = date != null ? blendByDate?.[date] : undefined;
      const dow = p.name.toLowerCase().includes("overnight") ? "Overnight" : "Tonight";
      days.push({
        date,
        dow,
        condition: forecastToCondition(p.shortForecast),
        // A night period has a low, not a high.
        high: null,
        low: temp,
        snowInches: blended != null ? blended : estimateSnow(p.shortForecast),
        snowSource: blended != null ? "blend" : "nws_keyword",
        shortForecast: p.shortForecast,
        windSpeed: ws,
        windDirection: p.windDirection ?? null,
        windGust: null,
        precipProbability: p.probabilityOfPrecipitation?.value ?? null,
        feelsLike: ws != null ? windChill(temp, ws) : null,
      });
      i++;
      continue;
    }

    if (p.isDaytime) {
      const low = next && !next.isDaytime ? next.temperature : null;
      const ws = p.windSpeed ? parseWindSpeed(p.windSpeed) : null;
      const high = p.temperature;
      const parts = p.startTime ? parseLocalParts(p.startTime) : null;
      const date = parts?.dateKey;
      const blended = date != null ? blendByDate?.[date] : undefined;
      const keyword = Math.max(
        estimateSnow(p.shortForecast),
        low != null ? estimateSnow(next?.shortForecast ?? "") : 0
      );
      const dow = days.length === 0 ? "Today" : parts ? DAY_NAMES[parts.weekday] : p.name.substring(0, 3);
      days.push({
        date,
        dow,
        condition: forecastToCondition(p.shortForecast),
        high,
        low,
        snowInches: blended != null ? blended : keyword,
        snowSource: blended != null ? "blend" : "nws_keyword",
        shortForecast: p.shortForecast,
        windSpeed: ws,
        windDirection: p.windDirection ?? null,
        windGust: null, // Not available in basic forecast
        precipProbability: p.probabilityOfPrecipitation?.value ?? null,
        feelsLike: ws != null ? windChill(high, ws) : null,
      });
      i += next && !next.isDaytime ? 2 : 1;
    } else {
      i++;
    }
  }
  return days;
}

/**
 * Fetch 5-day forecast for a given lat/lng from the NWS API.
 * Returns null if NWS is unreachable — always handle gracefully.
 */
export async function getWeatherForecast(
  lat: number,
  lng: number,
  blendByDate?: SnowByDateInches | null,
): Promise<WeatherPeriod[] | null> {
  try {
    const grid = await resolveGridPoint(lat, lng);
    if (!grid?.forecastUrl) return null;

    const forecastData = await getNwsDocument(grid.forecastUrl);
    const periods: NWSPeriod[] = forecastData?.properties?.periods ?? [];
    const days = parseNwsForecastPeriods(periods, blendByDate);

    return days.length > 0 ? days : null;
  } catch (err) {
    logNwsFallback("forecast", lat, lng, err);
    return null;
  }
}

/**
 * Fetch 48-hour hourly forecast from NWS.
 * Returns null if NWS is unreachable.
 */
/**
 * `estimateSnow()` reads NWS wording as a per-period amount (NWS forecast
 * periods are 6 to 12 hours), so an hourly row gets a sixth of it: the six
 * hourly rows `bucketIntoPeriods()` sums into a morning/afternoon/evening
 * bucket then add back up to one period's estimate instead of six.
 * HourlyTimeline scales its bars for these per-hour values.
 */
export const NWS_KEYWORD_PERIOD_HOURS = 6;

export async function getHourlyForecast(
  lat: number,
  lng: number
): Promise<HourlyWeather[] | null> {
  try {
    const grid = await resolveGridPoint(lat, lng);
    if (!grid?.forecastHourlyUrl) return null;

    const data = await getNwsDocument(grid.forecastHourlyUrl);
    const periods = data?.properties?.periods ?? [];

    const hourly: HourlyWeather[] = periods.slice(0, 48).map(
      (p: {
        startTime: string;
        temperature: number;
        windSpeed: string;
        windDirection: string;
        shortForecast: string;
        probabilityOfPrecipitation?: { value: number | null };
      }) => {
        const ws = parseWindSpeed(p.windSpeed);
        const temp = p.temperature;
        return {
          time: p.startTime,
          temperature: temp,
          windSpeed: ws,
          windDirection: p.windDirection,
          shortForecast: p.shortForecast,
          condition: forecastToCondition(p.shortForecast),
          snowInches: Math.round((estimateSnow(p.shortForecast) / NWS_KEYWORD_PERIOD_HOURS) * 10) / 10,
          precipProbability: (p.probabilityOfPrecipitation?.value ?? null) as unknown as number,
          feelsLike: windChill(temp, ws),
        };
      }
    );

    return hourly.length > 0 ? hourly : null;
  } catch (err) {
    logNwsFallback("hourly", lat, lng, err);
    return null;
  }
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

// ── Local wall-clock parsing ──────────────────────────────────
// Hourly series arrive as ISO strings that already carry the resort's own UTC
// offset: NWS `startTime` ("2026-11-02T06:00:00-07:00") and, via
// lib/open-meteo.ts hourlyTime(), Open-Meteo ("2026-07-12T12:00:00-03:00").
// The wall clock written in the string IS the resort's local time. Going
// through `new Date()` and reading getHours() / toISOString() / getDay()
// re-expresses that instant in the *server's* zone — UTC on Vercel — so a
// Colorado "6am–noon" morning bucket held 23:00–05:00 local and the evening
// bucket slid under the next day's label (code review P1-7). Read the parts
// straight from the string instead; never convert.

export interface LocalParts {
  /** 0–23 on the wall clock the string was written in. */
  hour: number;
  /** "YYYY-MM-DD" on that same wall clock. */
  dateKey: string;
  /** 0 (Sun) – 6 (Sat) for `dateKey`. */
  weekday: number;
}

// Date, "T", hh:mm, optional :ss(.fraction), optional zone designator. The
// zone is matched only so the string validates — its value is deliberately
// not used, because the wall clock is what we want.
const ISO_LOCAL_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}(?::?\d{2})?)?$/;

/**
 * Local hour / date / weekday of an ISO timestamp, taken from the string's
 * own offset without ever converting to the server zone. A string with no
 * zone designator (or "Z") is read as written. Returns null for anything
 * that is not a well-formed timestamp.
 */
export function parseLocalParts(iso: string): LocalParts | null {
  const m = ISO_LOCAL_RE.exec(iso.trim());
  if (!m) return null;
  const [, y, mo, d, h, mi] = m;
  const month = Number(mo);
  const day = Number(d);
  const hour = Number(h);
  if (month < 1 || month > 12 || day < 1 || hour > 23 || Number(mi) > 59) return null;
  // Date.UTC on the civil date alone: a calendar date's weekday does not
  // depend on any zone, and staying in UTC keeps the server zone out of it.
  const civil = new Date(Date.UTC(Number(y), month - 1, day));
  if (civil.getUTCDate() !== day) return null; // "2026-02-30" would have rolled over
  return { hour, dateKey: `${y}-${mo}-${d}`, weekday: civil.getUTCDay() };
}

/** Bucket hourly data into morning/afternoon/evening periods per resort-local day. */
export function bucketIntoPeriods(hourly: HourlyWeather[]): ForecastPeriod[] {
  type Bucket = { period: "morning" | "afternoon" | "evening"; day: string; date: string; items: HourlyWeather[] };
  const buckets = new Map<string, Bucket>();

  for (const h of hourly) {
    const local = parseLocalParts(h.time);
    if (!local) continue; // malformed timestamp — nothing to file it under
    const { hour, dateKey, weekday } = local;
    const dow = DAY_NAMES[weekday];

    let period: "morning" | "afternoon" | "evening";
    if (hour >= 6 && hour < 12) period = "morning";
    else if (hour >= 12 && hour < 18) period = "afternoon";
    else if (hour >= 18 && hour < 24) period = "evening";
    else continue; // skip overnight (0-6)

    const key = `${dateKey}-${period}`;
    if (!buckets.has(key)) {
      buckets.set(key, { period, day: dow, date: dateKey, items: [] });
    }
    buckets.get(key)!.items.push(h);
  }

  const results: ForecastPeriod[] = [];

  for (const bucket of buckets.values()) {
    const { items, day, date, period } = bucket;
    if (items.length === 0) continue;

    // Dominant condition: most frequent
    const condCount = new Map<string, number>();
    for (const it of items) {
      condCount.set(it.condition, (condCount.get(it.condition) ?? 0) + 1);
    }
    let dominantCondition = items[0].condition;
    let maxCount = 0;
    for (const [cond, count] of condCount) {
      if (count > maxCount) {
        dominantCondition = cond;
        maxCount = count;
      }
    }

    // Dominant wind direction: most frequent
    const dirCount = new Map<string, number>();
    for (const it of items) {
      dirCount.set(it.windDirection, (dirCount.get(it.windDirection) ?? 0) + 1);
    }
    let dominantDir = items[0].windDirection;
    let maxDirCount = 0;
    for (const [dir, count] of dirCount) {
      if (count > maxDirCount) {
        dominantDir = dir;
        maxDirCount = count;
      }
    }

    // Most representative shortForecast: from the item with dominant condition
    const representative = items.find((it) => it.condition === dominantCondition) ?? items[0];

      const pops = items
        .map((it) => it.precipProbability)
        .filter((v): v is number => typeof v === "number" && Number.isFinite(v));
      results.push({
      day,
      date,
      period,
      hoursCovered: new Set(items.map(it => it.time.trim().slice(0, 13))).size,
      condition: dominantCondition,
      highTemp: Math.max(...items.map((it) => it.temperature)),
      lowTemp: Math.min(...items.map((it) => it.temperature)),
      feelsLike: Math.min(...items.map((it) => it.feelsLike)),
      windSpeed: Math.round(items.reduce((sum, it) => sum + it.windSpeed, 0) / items.length),
      windGust: Math.max(...items.map((it) => it.windSpeed)),
      windDirection: dominantDir,
      // Re-round after summing: the per-hour values are rounded to 0.1", but
      // adding them accumulates binary float error (0.3+0.3+0.3 renders as
      // "0.8999999999999999" without this).
      snowInches: Math.round(items.reduce((sum, it) => sum + it.snowInches, 0) * 10) / 10,
      precipProbability: pops.length ? Math.max(...pops) : (null as unknown as number),
      shortForecast: representative.shortForecast,
    });
  }

  return results;
}

/**
 * Re-scale each day's period snow totals so they add up to the blended daily
 * amount: in proportion to the keyword weights the hourly wording gave, or
 * evenly across the day's periods when the wording named no snow. Days the
 * blend does not cover keep their keyword values. Pure; the resort page
 * calls it after bucketIntoPeriods.
 */
export function applyBlendToPeriods(periods: ForecastPeriod[], blendByDate: SnowByDateInches | null | undefined): ForecastPeriod[] {
  if (!blendByDate) return periods;
  const byDate = new Map<string, ForecastPeriod[]>();
  for (const p of periods) {
    if (!p.date) continue;
    if (!byDate.has(p.date)) byDate.set(p.date, []);
    byDate.get(p.date)!.push(p);
  }
  const scaled = new Map<ForecastPeriod, ForecastPeriod>();
  for (const [date, group] of byDate) {
    const target = blendByDate[date];
    if (target == null || !Number.isFinite(target)) continue;
    const keywordTotal = group.reduce((s, p) => s + p.snowInches, 0);
    const targetTenths = Math.round(target * 10);
    // Keep the existing additive split for calculations. A partial day
    // (often just tonight) or a day with no timing evidence cannot support
    // attributing the full daily amount to the periods still visible.
    const timed = keywordTotal > 0 && new Set(group.map(p => p.period)).size === 3 &&
      group.every(p => p.hoursCovered === 6);
    const dailySnowInches = !timed && targetTenths > 0 ? targetTenths / 10 : undefined;
    const exactTenths = group.map((p) => {
      const share = keywordTotal > 0 ? p.snowInches / keywordTotal : 1 / group.length;
      return targetTenths * share;
    });
    const tenths = exactTenths.map((v) => Math.floor(v + 1e-9));
    let remainder = targetTenths - tenths.reduce((a, b) => a + b, 0);
    if (remainder > 0) {
      const order = exactTenths
        .map((v, idx) => ({ idx, frac: v - tenths[idx] }))
        .sort((a, b) => b.frac - a.frac || a.idx - b.idx);
      for (let k = 0; k < order.length && remainder > 0; k++, remainder--) {
        tenths[order[k].idx] += 1;
      }
    }
    group.forEach((p, idx) => scaled.set(p, { ...p, snowInches: tenths[idx] / 10, dailySnowInches }));
  }
  return periods.map(p => scaled.get(p) ?? p);
}
