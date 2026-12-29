import { parseBoyne, type BoyneConfig } from "./boyne";
import { localReportTime, parseRange, reportText } from "./parse";
import { normalizeStrictIsoTimestamp, parseStrictIsoTimestamp } from "./public";
import type { DepthSource, ParsedDepth } from "./types";

const EASTERN = "America/New_York";
const MAX_BODY_CHARS = 1_000_000;
const MAX_DEPTH_IN = 600;

function only(text: string, re: RegExp) {
  const matches = text.matchAll(re);
  const first = matches.next();
  return !first.done && matches.next().done ? first.value : null;
}

function contents(html: string, start: RegExp, end: RegExp) {
  const open = only(html, start);
  const close = only(html, end);
  if (!open || !close || close.index <= open.index) return null;
  return html.slice(open.index + open[0].length, close.index);
}

function reportPage(html: string, title: RegExp, label: RegExp) {
  if (typeof html !== "string" || !html || html.length > MAX_BODY_CHARS) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const head = contents(clean, /<head\b[^<>]*>/gi, /<\/head>/gi);
  const body = contents(clean, /<body\b[^<>]*>/gi, /<\/body>/gi);
  if (!head || !body) return null;
  const name = only(head, /<title\b[^<>]*>([^<>]+)<\/title>/gi)?.[1];
  if (!name || !title.test(reportText(name)) || !only(reportText(body), label)) return null;
  return { head, body };
}

function inchDepth(raw: string | undefined, observedAt: string | null, label = "Base"): ParsedDepth | null {
  if (!raw || !observedAt) return null;
  const text = reportText(raw).replace(/”/g, '"');
  if (!/["″]$/.test(text)) return null;
  const single = /^([1-9]\d{0,2})\s*["″]$/.exec(text);
  const range = single ? { minIn: Number(single[1]), maxIn: Number(single[1]) } : parseRange(text);
  return range && range.maxIn <= MAX_DEPTH_IN ? { ...range, observedAt, label } : null;
}

function easternClock(raw?: string) {
  const m = raw && /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})\s*(am|pm)$/i.exec(reportText(raw));
  if (!m || +m[4] < 1 || +m[4] > 12) return null;
  const hour = +m[4] % 12 + (m[6].toLowerCase() === "pm" ? 12 : 0);
  const two = (value: string | number) => String(value).padStart(2, "0");
  const day = [m[3], two(m[1]), two(m[2])].join("-");
  return localReportTime(day + " " + two(hour) + ":" + m[5], EASTERN);
}

function gunstock(html: string) {
  const page = reportPage(html, /^(?:Daily Trail and Lift Conditions and )?Snow Report \| Gunstock$/i, /\bBase Depth\b/gi);
  if (!page) return null;
  const clock = only(page.body, /<dl class="date-info d-flex">\s*<dt\b[^<>]*>Updated<\/dt>\s*<dd>([^<>]+)<\/dd>\s*<\/dl>/gi);
  const conditions = only(page.body, /<section id="snowConditions"[^<>]*>([\s\S]{1,12000}?)<\/section>/gi);
  const depth = conditions && only(conditions[1], /<dt>Base Depth<\/dt>\s*<dd>([^<>]+)<\/dd>/gi);
  return inchDepth(depth?.[1], easternClock(clock?.[1]));
}

function ragged(html: string) {
  const page = reportPage(html, /^Mountain Report\b.*Ragged Mountain Resort$/i, /\bCurrent Base\b/gi);
  if (!page) return null;
  const clock = only(page.body, /<div class="title-date">\s*<h5\b[^<>]*>[^<>]*<\/h5>\s*<span>([^<>]+)<\/span>\s*<\/div>/gi);
  const depth = only(page.body, /<div class="snow-text">\s*<h6>Current Base<\/h6>\s*<h3>([^<>]+)<\/h3>\s*<\/div>/gi);
  return inchDepth(depth?.[1], easternClock(clock?.[1]));
}

// This report displays only the weekday and time. Use its article revision for the calendar
// date only when the weekday agrees and the report clock is within 15 minutes of the revision.
const easternDate = new Intl.DateTimeFormat("en-US", {
  timeZone: EASTERN, weekday: "long", month: "long", day: "numeric", year: "numeric",
});
function wachusett(html: string) {
  const page = reportPage(html, /^Snow Report - Wachusett Mountain$/i, /\bBase Depth\b/gi);
  if (!page) return null;
  const revision = only(page.head, /<meta property="article:modified_time" content="([^"<>]+)"\s*\/?>/gi);
  const ms = parseStrictIsoTimestamp(revision?.[1]);
  const updated = only(page.body, /<p class="snowreportpage__hero-section__lastupdated">([\s\S]{1,240}?)<\/p>/gi);
  if (ms === null || !updated) return null;
  const clock = /^LAST UPDATED: ([a-z]+), (\d{1,2}:\d{2} [ap]m)$/i.exec(reportText(updated[1]));
  const date = easternDate.format(ms);
  if (!clock || !date.toLowerCase().startsWith(clock[1].toLowerCase() + ",")) return null;
  const observedAt = localReportTime(date + " " + clock[2], EASTERN);
  if (!observedAt || Math.abs(Date.parse(observedAt) - ms) > 15 * 60_000) return null;
  const depth = only(page.body, /<div class="snowreportpage__hero-section__conditions__item">\s*<div>\s*<strong>([^<>]+)<\/strong>\s*<\/div>\s*<div>\s*Base Depth\s*<\/div>\s*<\/div>/gi);
  return inchDepth(depth?.[1], observedAt);
}

// Date-only reports start aging at local midnight, even if published later that day.
// The normal 36-hour cutoff in sync and freshOfficialDepth applies to this earlier instant.
function startOfReportDay(date: string) {
  return localReportTime(date + " 12:00 AM", EASTERN);
}

function holimont(html: string) {
  const page = reportPage(html, /^HoliMont Slope Report\b/i, /\bBase Depth\b/gi);
  if (!page) return null;
  const heading = only(page.body, /<h2\b[^<>]*>([a-z]+, [a-z]+ \d{1,2}(?:st|nd|rd|th)?, \d{4}) (?:&#8211;|&ndash;|–|-) Day \d+<\/h2>/gi);
  const depth = only(page.body, /<p\b[^<>]*>Average Base Depth:\s*([^<>]+)<\/p>/gi);
  if (!heading) return null;
  const date = heading[1].replace(/(\d)(?:st|nd|rd|th),/i, "$1,");
  return inchDepth(depth?.[1], startOfReportDay(date), "Average base (date only)");
}

function kissingBridge(html: string) {
  const page = reportPage(html, /^Slope Conditions \| Kissing Bridge Resort$/i, /\bBase Depth\b/gi);
  if (!page) return null;
  const heading = only(page.body, /<h5><strong>([a-z]+, [a-z]+ \d{1,2}, \d{4})<\/strong><\/h5>/gi);
  const depth = /\bSnowfall Last 24 Hours \d{1,3} " Base Depth (\d{1,3} "\s*[-–]\s*\d{1,3} ") ([a-z]+, [a-z]+ \d{1,2}, \d{4})\b/i.exec(reportText(page.body));
  return heading && depth && heading[1] === depth[2]
    ? inchDepth(depth[1], startOfReportDay(heading[1]), "Base (date only)")
    : null;
}

const record = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v);

// Pats Peak's default.js renders Report.DepthMin/Max with inch marks. It interprets the
// unzoned UpdatedOn with moment.utc(). Lift and trail UpdatedOn values are unrelated.
function patsPeak(body: string): ParsedDepth | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY_CHARS) return null;
  let data: unknown;
  try { data = JSON.parse(body); } catch { return null; }
  if (!record(data) || !record(data.Report) || data.Report.Status !== "Open") return null;
  if (!Array.isArray(data.Lifts) || !data.Lifts.some(lift => record(lift) && lift.Name === "Hurricane Quad Chair")) return null;
  const { DepthMin: minIn, DepthMax: maxIn, UpdatedOn: time } = data.Report;
  if (typeof minIn !== "number" || typeof maxIn !== "number" || typeof time !== "string" ||
      !Number.isInteger(minIn) || !Number.isInteger(maxIn) || minIn < 1 || maxIn < minIn || maxIn > MAX_DEPTH_IN) return null;
  const observedAt = normalizeStrictIsoTimestamp(time) ?? normalizeStrictIsoTimestamp(time + "Z");
  return observedAt ? { minIn, maxIn, observedAt, label: "Base" } : null;
}

const sundayRiver: BoyneConfig = {
  slug: "sunday-river", url: "https://www.sundayriver.com/mountain-report",
  feedUrl: "https://www.sundayriver.com/api/reportpal?resortName=sr&useReportPal=true",
  resortName: "Sunday River", location: "SUNDAY RIVER", label: "Base",
};

export const northeastSources: DepthSource[] = [
  { slug: "gunstock", url: "https://www.gunstock.com/winter/snow-report/", parse: gunstock },
  { slug: "ragged-mountain", url: "https://www.raggedmountainresort.com/mountain-report-cams/", parse: ragged },
  { slug: "wachusett", url: "https://www.wachusett.com/the-mountain/your-visit/snow-report/", parse: wachusett },
  { slug: "holimont", url: "https://holimont.com/slope-report/", parse: holimont },
  { slug: "kissing-bridge", url: "https://www.kissingbridge.com/on-the-slopes/slope-conditions", parse: kissingBridge },
  {
    slug: "pats-peak", url: "https://www.patspeak.com/the-mountain/mountain-info/snow-report/",
    feedUrl: "https://wp-api.patspeak.com/api/SnowReport/Status?v=0", parse: patsPeak,
  },
  { slug: sundayRiver.slug, url: sundayRiver.url, feedUrl: sundayRiver.feedUrl, parse: body => parseBoyne(body, sundayRiver) },
];
