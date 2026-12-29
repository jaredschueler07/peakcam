import { resortClockZone } from "../resort-timezone";
import { MAX_BODY, only, reportBody } from "./report-body";
import { localReportTime, reportText } from "./parse";
import { normalizeStrictIsoTimestamp } from "./public";
import type { DepthSource, ParsedDepth } from "./types";

const SUN_PEAKS = "https://www.sunpeaksresort.com/ski-ride/weather-conditions-cams/weather-snow-report";
const HORSESHOE = "https://horseshoeresort.com/ski-report-trails/";
const BIG_WHITE = "https://www.bigwhite.com/daily-snow-report";
const SEYMOUR = "https://mtseymour.ca/the-mountain/todays-conditions-hours";

export function metricDepth(minCm: number, maxCm: number, observedAt: string | null, label: string): ParsedDepth | null {
  if (!observedAt || !Number.isSafeInteger(minCm) || !Number.isSafeInteger(maxCm) || minCm < 1 || minCm > maxCm) return null;
  const minIn = Math.round(minCm / 2.54);
  const maxIn = Math.round(maxCm / 2.54);
  return minIn > 0 && maxIn <= 600 ? { minIn, maxIn, observedAt, label } : null;
}

function horseshoe(html: string): ParsedDepth | null {
  const body = reportBody(html, HORSESHOE, "Ski Report & Trail Maps - Horseshoe Valley Resort - Barrie Ontario");
  if (!body) return null;
  const updated = only(body, /<div\s+class="updated">([^<>]*)<\/div>/gi);
  const stamp = updated && /^Updated:\s*([a-z]+, [a-z]+ \d{1,2}, \d{4})$/i.exec(updated[1].trim());
  // Nordic and other activities have separate depth fields on this same page.
  const alpine = only(body, /<section\s+class="report report-alpine">\s*<div class="content">\s*<h1>Alpine<\/h1>\s*<dl class="report-list">([\s\S]{1,1400}?)<\/dl>/gi);
  if (!stamp || !alpine || /\bclosed\b/i.test(reportText(alpine[1]))) return null;
  const field = only(alpine[1], /<dt>Base Depth<\/dt>\s*<dd>([^<>]*)<\/dd>/gi);
  const cm = field && /^(\d{1,4})(?:\s*[-–]\s*(\d{1,4}))?\s*cm$/i.exec(field[1].trim());
  if (!cm) return null;
  // The report gives a date only. Age it from the beginning of that day in Ontario.
  const observedAt = localReportTime(stamp[1] + " 12:00 AM", "America/Toronto");
  return metricDepth(+cm[1], +(cm[2] ?? cm[1]), observedAt, "Alpine (date only)");
}

const bcDate = (instant: Date, short = false) => new Intl.DateTimeFormat("en-US", {
  timeZone: resortClockZone(instant, "America/Vancouver"), year: "numeric",
  month: short ? "short" : "long", day: "numeric", ...(short ? { weekday: "short" } : {}),
});

function seymour(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, SEYMOUR, "Today's Conditions & Hours | Vancouver's Mt Seymour");
  if (!body || !fetchedAt || !Number.isFinite(fetchedAt.getTime())) return null;
  const text = reportText(body);
  const at = only(text, /Today's Conditions & Hours Last Updated: (\w{3}) (\w{3}) (\d{1,2}) @ (\d{1,2}:\d{2}[ap]m)\b/gi);
  const base = only(text, /\d{1,4} cm At The Summit (\d{1,4}) cm At The Base \d{1,4} cm This Season\b/gi);
  if (!at || !base || base.index < at.index || base.index - at.index > 600) return null;
  // No year is published. Accept only the resort's current day and weekday.
  const day = Object.fromEntries(bcDate(fetchedAt, true).formatToParts(fetchedAt).map(p => [p.type, p.value]));
  if (day.weekday !== at[1] || day.month !== at[2] || +day.day !== +at[3]) return null;
  const time = localReportTime(bcDate(fetchedAt).format(fetchedAt) + " " + at[4], "America/Vancouver");
  if (!time || Date.parse(time) > fetchedAt.getTime()) return null;
  return metricDepth(+base[1], +base[1], time, "Base");
}

function bigWhite(html: string): ParsedDepth | null {
  // Only the site's canonical metadata still says http. Always fetch and link via HTTPS.
  const title = "Daily Snow Report | Big White Ski Resort Ltd.";
  const body = reportBody(html, BIG_WHITE, title) ?? reportBody(html, BIG_WHITE.replace("https:", "http:"), title);
  if (!body) return null;
  const text = reportText(body);
  const at = only(text, /Last Updated: ([A-Z][a-z]+) (\d{1,2})(st|nd|rd|th), (\d{4}) (\d{1,2}):(\d{2}) (AM|PM) (?:MST|PDT)\b/g);
  const cm = only(text, /Alpine snow Base (\d{1,4}) cm Cumulative snowfall\b/gi);
  const imperial = only(text, /Alpine snow Base (\d{1,4}) in Cumulative snowfall\b/gi);
  if (!at || !cm || !imperial || at.index >= cm.index || cm.index >= imperial.index || imperial.index - at.index > 1400) return null;
  if (Math.round(+cm[1] / 2.54) !== +imperial[1]) return null;
  const d = +at[2], hour = +at[5];
  const suffix = d >= 11 && d <= 13 ? "th" : (["th", "st", "nd", "rd"][d % 10] ?? "th");
  // The operator writes 24-hour times with redundant meridiem, e.g. 15:31 PM MST.
  if (suffix !== at[3] || hour > 23 || (hour >= 13 && at[7] !== "PM") || (!hour && at[7] !== "AM")) return null;
  const clock = String(hour % 12 || 12) + ":" + at[6] + " " + at[7];
  const time = localReportTime(at[1] + " " + d + ", " + at[4] + " " + clock, "Etc/GMT+7");
  return metricDepth(+cm[1], +cm[1], time, "Alpine");
}

function sunPeaks(html: string, fetchedAt?: Date): ParsedDepth | null {
  const body = reportBody(html, SUN_PEAKS, "Weather & Snow Report | Sun Peaks Resort");
  if (!body || !fetchedAt || !Number.isFinite(fetchedAt.getTime())) return null;
  const start = only(body, /<div\s+id="snow-conditions"\s+class="snow-conditions weather">/gi);
  if (!start) return null;
  const section = body.slice(start.index, start.index + 10000);
  const stamp = only(section, /<p class="mice-type">Updated ([a-z]+) (\d{1,2})(st|nd|rd|th) at (\d{1,2}:\d{2}[ap]m)<\/p>/gi);
  const base = only(section, /<h3>Snow Base<\/h3>\s*<ul class="list-snow snow-base">([\s\S]{1,4000}?)<\/ul>/gi);
  if (!base || !stamp || stamp.index >= base.index) return null;
  // These are distinct measuring sites, not a range. Use the mid-mountain station.
  const reading = /^Mid Mountain (\d{1,4}) cm Alpine \d{1,4} cm$/.exec(reportText(base[1]));
  if (!reading) return null;
  // Only supply the omitted year when the operator's month and day are today locally.
  const sunDate = bcDate(fetchedAt);
  const parts = Object.fromEntries(sunDate.formatToParts(fetchedAt).map(({ type, value }) => [type, value]));
  const day = Number(parts.day);
  const suffix = day >= 11 && day <= 13 ? "th" : (["th", "st", "nd", "rd"][day % 10] ?? "th");
  if (parts.month !== stamp[1] || day !== Number(stamp[2]) || suffix !== stamp[3]) return null;
  const observedAt = localReportTime(`${sunDate.format(fetchedAt)} at ${stamp[4]}`, "America/Vancouver");
  if (!observedAt || Date.parse(observedAt) > fetchedAt.getTime()) return null;
  return metricDepth(+reading[1], +reading[1], observedAt, "Mid-mountain");
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function capeSmokey(body: string): ParsedDepth | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  let data: unknown;
  try { data = JSON.parse(body); } catch { return null; }
  if (!record(data) || data.timezone !== "America/Halifax" || !record(data.mountain) || data.mountain.status !== "open") return null;
  if (!record(data.lifts) || !Array.isArray(data.lifts.items) ||
      !data.lifts.items.some((l) => record(l) && l.slug === "atlantic-gondola" && l.name === "Atlantic Gondola")) return null;
  if (!record(data.snow) || typeof data.snow.base !== "number" || typeof data.updated !== "string") return null;
  // "generated" and the current date/time advance on every request. Only "updated" dates the report.
  const observedAt = normalizeStrictIsoTimestamp(data.updated);
  if (!observedAt || localReportTime(data.updated.slice(0, 19), data.timezone) !== observedAt) return null;
  return metricDepth(data.snow.base, data.snow.base, observedAt, "Base");
}

export const canadaSources: DepthSource[] = [
  { slug: "big-white", url: BIG_WHITE, parse: bigWhite },
  { slug: "mt-seymour", url: SEYMOUR, parse: seymour },
  { slug: "horseshoe-resort", url: HORSESHOE, parse: horseshoe },
  { slug: "sun-peaks", url: SUN_PEAKS, parse: sunPeaks },
  { slug: "cape-smokey", url: "https://www.capesmokey.ca/conditions/", feedUrl: "https://www.capesmokey.ca/api/operations.php", parse: capeSmokey },
];
