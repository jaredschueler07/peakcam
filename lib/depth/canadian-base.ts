import { resortClockZone } from "../resort-timezone";
import { metricDepth } from "./canada";
import { localReportTime, reportText } from "./parse";
import { normalizeStrictIsoTimestamp } from "./public";
import { MAX_BODY, only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const APEX_URL = "https://apexresort.com/weather/";
const APEX_TITLE = "Mountain Weather Report | Apex Mountain Resort";
const BALDY_URL = "https://baldyresort.com/baldy-weather-cams/";
const BALDY_TITLE = "Baldy Mountain Weather & Cams | Live Conditions And Forecasts";
const NORQUAY_URL = "https://banffnorquay.com/conditions/";
const NORQUAY_TITLE = "Banff Snow Conditions | Mt Norquay Daily Report";

const record = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const ordinal = (day: number) =>
  day >= 11 && day <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");

function parseJson(body: string): Record<string, unknown> | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  try {
    const data: unknown = JSON.parse(body);
    return record(data) ? data : null;
  } catch {
    return null;
  }
}

function apexMountain(html: string): ParsedDepth | null {
  const body = reportBody(html, APEX_URL, APEX_TITLE);
  if (!body) return null;
  const text = reportText(body);
  const header = only(text, /\bApex Mountain Weather Conditions °C °F\b/gi);
  const stamp = header && /^ ([a-z]{3,9}) (\d{1,2})(st|nd|rd|th) (\d{4}) (\d{1,2}:\d{2} [ap]m)\b/i.exec(
    text.slice(header.index + header[0].length, header.index + header[0].length + 60),
  );
  // Both metric readings are rendered side by side before "cm cm Base"; require them to agree.
  const snow = only(
    text,
    /\bSnow Report \d{1,4} \d{1,4} cm cm 12 Hours \d{1,4} \d{1,4} cm cm 24 Hours \d{1,4} \d{1,4} cm cm 48 Hours \d{1,4} \d{1,4} cm cm 7 Days (\d{1,4}) (\d{1,4}) cm cm Base \d{1,4} \d{1,4} cm cm Cumulative\b/gi,
  );
  const baseMentions = only(text, /\b\d{1,4}\s+cm(?:\s+cm)?\s+Base\b/gi);
  if (!header || !stamp || !snow || !baseMentions || header.index >= snow.index || snow.index - header.index > 2000) {
    return null;
  }
  if (stamp[3].toLowerCase() !== ordinal(Number(stamp[2])) || snow[1] !== snow[2]) return null;
  const observedAt = localReportTime(`${stamp[1]} ${stamp[2]}, ${stamp[4]} ${stamp[5]}`, "America/Vancouver");
  return metricDepth(Number(snow[1]), Number(snow[1]), observedAt, "Base");
}

function baldyMountain(html: string): ParsedDepth | null {
  const body = reportBody(html, BALDY_URL, BALDY_TITLE);
  if (!body) return null;
  const text = reportText(body);
  const header = only(text, /\bMOUNTAIN REPORT Weather & Cams Weather Webcams Grooming Report\b/gi);
  const stamp = header && /^ ([a-z]{6,9}, [a-z]{3,9} \d{1,2}, \d{4})\b/i.exec(
    text.slice(header.index + header[0].length, header.index + header[0].length + 50),
  );
  const snow = only(text, /\bWeather Report Snow Report \d{1,4}\s?cm \d{1,4}\s?cm (\d{1,4})\s?cm 24 Hour 7 Days Base\b/gi);
  const labels = only(text, /\b24 Hour 7 Days Base\b/gi);
  if (!header || !stamp || !snow || !labels || header.index >= snow.index || snow.index - header.index > 2500) {
    return null;
  }
  // Date-only operator report: age from local midnight in BC.
  const observedAt = localReportTime(`${stamp[1]} 12:00 AM`, "America/Vancouver");
  return metricDepth(Number(snow[1]), Number(snow[1]), observedAt, "Base (date only)");
}

function mountNorquay(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, NORQUAY_URL, NORQUAY_TITLE);
  if (!body || !fetchedAt || !(fetchedAt instanceof Date) || !Number.isFinite(fetchedAt.getTime())) return null;
  const text = reportText(body);
  const header = only(text, /\bConditions update for\b/gi);
  const stamp = header && /^ ([a-z]{6,9}), ([a-z]{3,9}) (\d{1,2})\./i.exec(
    text.slice(header.index + header[0].length, header.index + header[0].length + 40),
  );
  const lower = only(text, /\bSnow Base [-–—] Lower Mountain\b/gi);
  const base = lower && /^ (\d{1,4})\s?cm Lower Mountain \d{1,4}\s?cm Year to Date Snowfall\b/i.exec(
    text.slice(lower.index + lower[0].length, lower.index + lower[0].length + 80),
  );
  if (!header || !stamp || !lower || !base) return null;
  // The narrative date omits the year and clock time; accept it only on the matching resort calendar day.
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: resortClockZone(fetchedAt, "America/Edmonton"),
      weekday: "long",
      year: "numeric",
      month: "long",
      day: "numeric",
    }).formatToParts(fetchedAt).map(({ type, value }) => [type, value]),
  );
  if (!parts.weekday || !parts.month || !parts.day || !parts.year) return null;
  if (parts.weekday !== stamp[1] || parts.month !== stamp[2] || parts.day !== stamp[3]) return null;
  const observedAt = localReportTime(`${parts.weekday}, ${parts.month} ${parts.day}, ${parts.year} 12:00 AM`, "America/Edmonton");
  if (!observedAt || Date.parse(observedAt) > fetchedAt.getTime()) return null;
  return metricDepth(Number(base[1]), Number(base[1]), observedAt, "Lower (date only)");
}

function redMountain(body: string): ParsedDepth | null {
  const data = parseJson(body);
  if (!data || data.ok !== true || typeof data.observed !== "string" || !record(data.MountainReport)) return null;
  const report = data.MountainReport;
  if (typeof report.DateTime !== "string" || data.observed !== report.DateTime) return null;
  if (
    typeof report.MetricAlpineSnowDepth !== "number" ||
    typeof report.SeasonTotal !== "number" ||
    !Number.isFinite(report.SeasonTotal) ||
    report.SeasonTotal < 0
  ) {
    return null;
  }
  const observedAt = normalizeStrictIsoTimestamp(data.observed);
  return metricDepth(report.MetricAlpineSnowDepth, report.MetricAlpineSnowDepth, observedAt, "Alpine station");
}

function sasquatchMountain(body: string): ParsedDepth | null {
  const data = parseJson(body);
  if (!data || typeof data.date_updated !== "string" || typeof data.alpine_base !== "string") return null;
  if (
    typeof data.past12 !== "string" ||
    typeof data.past24 !== "string" ||
    typeof data.past48 !== "string" ||
    typeof data.season_total !== "string"
  ) {
    return null;
  }
  if (!/^[1-9]\d{0,3}$/.test(data.alpine_base)) return null;
  const stamp = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2}) (am|pm)$/i.exec(data.date_updated);
  if (!stamp) return null;
  const [, rawDay, rawMonth, year, rawHour, minute, mer] = stamp;
  const day = Number(rawDay);
  const month = Number(rawMonth);
  const hour = Number(rawHour);
  if (day < 1 || day > 31 || month < 1 || month > 12 || hour < 1 || hour > 12) return null;
  const hour24 = (hour % 12) + (mer.toLowerCase() === "pm" ? 12 : 0);
  const isoLocal = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")} ${String(hour24).padStart(2, "0")}:${minute}`;
  const observedAt = localReportTime(isoLocal, "America/Vancouver");
  return metricDepth(Number(data.alpine_base), Number(data.alpine_base), observedAt, "Alpine base");
}

export const canadianBaseSources: DepthSource[] = [
  { slug: "apex-mountain", url: APEX_URL, parse: apexMountain },
  { slug: "baldy-mountain", url: BALDY_URL, parse: baldyMountain },
  { slug: "mount-norquay", url: NORQUAY_URL, parse: mountNorquay },
  {
    slug: "red-mountain",
    url: "https://www.redresort.com/report/",
    feedUrl: "https://www.redresort.com/snow-report/station-data",
    parse: redMountain,
  },
  {
    slug: "sasquatch-mountain",
    url: "https://sasquatchmountain.ca/snow-report/",
    feedUrl: "https://sasquatchmountain.ca/wp-json/custom/v1/snow",
    parse: sasquatchMountain,
  },
];
