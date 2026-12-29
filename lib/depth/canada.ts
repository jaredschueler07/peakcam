import { MAX_BODY, only, reportBody } from "./report-body";
import { localReportTime, reportText } from "./parse";
import { normalizeStrictIsoTimestamp } from "./public";
import type { DepthSource, ParsedDepth } from "./types";

const SUN_PEAKS = "https://www.sunpeaksresort.com/ski-ride/weather-conditions-cams/weather-snow-report";
const HORSESHOE = "https://horseshoeresort.com/ski-report-trails/";

function metricDepth(minCm: number, maxCm: number, observedAt: string | null, label: string): ParsedDepth | null {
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

const sunDate = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Vancouver", year: "numeric", month: "long", day: "numeric",
});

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
  { slug: "horseshoe-resort", url: HORSESHOE, parse: horseshoe },
  { slug: "sun-peaks", url: SUN_PEAKS, parse: sunPeaks },
  { slug: "cape-smokey", url: "https://www.capesmokey.ca/conditions/", feedUrl: "https://www.capesmokey.ca/api/operations.php", parse: capeSmokey },
];
