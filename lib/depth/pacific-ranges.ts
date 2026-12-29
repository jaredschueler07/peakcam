import { localReportTime, reportText } from "./parse";
import { MAX_BODY, only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const ZONE = "America/Los_Angeles";
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const TZ_OPT = `(?:\\s+((?:AK|H|P|M|C|E)[SD]?T|UTC|GMT|Z))?`;
const CLEAN_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

const URL_49N = "https://www.ski49n.com/mountain-info/expanded-conditions";
const CANON_49N = "https://www.ski49n.com/index.php/mountain-info/expanded-conditions";
const TITLE_49N = "Mountain Conditions | 49 North";
const DEPTH_49N_RE =
  /\bNew Snow Base(?:\s+(?:12|24|48|72)\s+Hours\s+(?:\d{1,3}(?:\.\d{1,2})?\s*["″]|Trace)){1,4}\s+Snow Depth\s+([1-9]\d{0,2})\s*["″](?!\s*[-–—−]\s*\d)(?=\s+(?:Summit\b|Weather\b)|$)/g;
const TIME_49N_RE = new RegExp(
  `\\bLast updated:\\s*(\\d{1,2})/(\\d{1,2})/(\\d{2}|\\d{4})\\s+at\\s+(\\d{1,2}:\\d{2}\\s*(?:am|pm))${TZ_OPT}(?=\\s|$)(?!\\s*[-–—−]\\s*\\d)`,
  "gi",
);

const URL_MT_SPOKANE = "https://www.mtspokane.com/conditions";
const TITLE_MT_SPOKANE = "Weather & Conditions";
const DEPTH_MT_SPOKANE_RE =
  /\bConditions Base Depth ([1-9]\d{0,2})\s*["″](?!\s*[-–—−]\s*\d)\s+Summit Depth \d{1,3}\s*["″](?!\s*[-–—−]\s*\d)(?=\s+New Snow in Last 24 Hours\b|$)/g;
const TIME_MT_SPOKANE_ALL_RE =
  /\b(?:January|February|March|April|May|June|July|August|September|October|November|December)\s+\d{1,2},?\s+\d{4}\s*\|\s*(?=\d)/gi;
const TIME_MT_SPOKANE_RE = new RegExp(
  `\\b((?:(?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday),?\\s+)?(?:January|February|March|April|May|June|July|August|September|October|November|December)\\s+\\d{1,2},?\\s+\\d{4})\\s*\\|\\s*(\\d{1,2})(?::(\\d{2}))?\\s*(am|pm)${TZ_OPT}(?=\\s|$)(?!\\s*[-–—−]\\s*\\d)`,
  "gi",
);

const URL_SIERRA = "https://sierraattahoe.com/weather-snow-report/";
const TITLE_SIERRA = "Weather + SNOW Report - Sierra-at-Tahoe";
const DEPTH_SIERRA_RE =
  /\bSummit Base(?:\s+(?:12 Hour|24 Hour|48 Hour|7-Day)(?:\s+(?:\d{1,3}(?:\.\d{1,2})?\s*["″]|Trace)){2}){1,4}\s+Depth\s+\d{1,3}\s*["″](?!\s*[-–—−]\s*\d)\s+([1-9]\d{0,2})\s*["″](?!\s*[-–—−]\s*\d)(?=\s+YTD\b|$)/g;
const TIME_SIERRA_RE = new RegExp(
  `\\b((?:(?:Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\\.?,?\\s+)?(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec|January|February|March|April|June|July|August|September|October|November|December)\\.?\\s+\\d{1,2},?\\s+\\d{4}\\s+\\d{1,2}:\\d{2}\\s*(?:am|pm)${TZ_OPT})(?=\\s|$)(?!\\s*[-–—−]\\s*\\d)`,
  "gi",
);

const URL_SUGAR_BOWL = "https://www.sugarbowl.com/conditions";
const TITLE_SUGAR_BOWL = "Sugar Bowl Snow Report & Mountain Conditions | Daily Weather, Lifts, Grooming & Uphill Travel";
const DEPTH_SUGAR_BOWL_RE = /\bBase 6,?887\s*['′]\s+([1-9]\d{0,2})\s*["″](?!\s*[-–—−]\s*\d)\s+Base Depth\b/g;
const TIME_SUGAR_BOWL_RE = new RegExp(
  `\\bLast Updated:\\s*(\\d{1,2})/(\\d{1,2})/(\\d{4})\\s+(\\d{1,2}:\\d{2}\\s*(?:am|pm))${TZ_OPT}(?=\\s|$)(?!\\s*[-–—−]\\s*\\d)`,
  "gi",
);

function ogBody(html: string, url: string, title: string, escaped = false): string | null {
  if (typeof html !== "string" || !html || html.length > MAX_BODY) return null;
  const clean = html.replace(CLEAN_RE, " ");
  const open = only(clean, /<head\b[^<>]*>/gi);
  const close = only(clean, /<\/head>/gi);
  const start = only(clean, /<body\b[^<>]*>/gi);
  const end = only(clean, /<\/body>/gi);
  if (!open || !close || !start || !end || open.index + open[0].length > close.index || close.index >= start.index || start.index + start[0].length > end.index) return null;
  const head = clean.slice(open.index + open[0].length, close.index);
  const name = only(head, /<title>([^<>]+)<\/title>/gi)?.[1];
  if (!name || reportText(name) !== title) return null;
  const q = escaped ? `(?:\\\\"|["'])` : `["']`;
  const og = only(head, new RegExp(`<meta\\b[^<>]*\\sproperty=(${q})og:url\\1[^<>]*>`, "gi"));
  if (!og || new RegExp(`\\scontent=(${q})([^"'\\\\]+)\\1`, "i").exec(og[0])?.[2] !== url) return null;
  const canon = [...head.matchAll(new RegExp(`<link\\b[^<>]*\\srel=(${q})canonical\\1[^<>]*>`, "gi"))];
  if (canon.length > 1) return null;
  if (canon[0] && new RegExp(`\\shref=(${q})([^"'\\\\]+)\\1`, "i").exec(canon[0][0])?.[2] !== url) return null;
  return clean.slice(start.index + start[0].length, end.index);
}

function mdyTime(month = "", day = "", year = "", time = "", tz?: string): string | null {
  const name = MONTHS[Number(month) - 1];
  if (!name || !day || !year || !time) return null;
  const fullYear = year.length === 2 ? 2000 + Number(year) : Number(year);
  return localReportTime(`${name} ${Number(day)}, ${fullYear} ${time.replace(/\s+/g, " ").trim()}${tz ? ` ${tz}` : ""}`, ZONE);
}

function uniqueIso(values: (string | null)[]): string | null {
  const first = values[0];
  return first && values.every((v) => v === first) ? first : null;
}

function depthResult(raw: string | undefined, observedAt: string | null, label = "Base"): ParsedDepth | null {
  const value = Number(raw);
  return observedAt && raw && Number.isSafeInteger(value) && value >= 1 && value <= 999
    ? { minIn: value, maxIn: value, observedAt, label }
    : null;
}

function parse49N(html: string): ParsedDepth | null {
  const body = reportBody(html, CANON_49N, TITLE_49N);
  if (!body) return null;
  const text = reportText(body);
  const depth = only(text, DEPTH_49N_RE);
  if (!depth) return null;
  const before = text.slice(0, depth.index);
  const stamps = [...before.matchAll(/\bLast updated:/gi)];
  const matches = [...before.matchAll(TIME_49N_RE)];
  if (!matches.length || stamps.length !== matches.length) return null;
  return depthResult(depth[1], uniqueIso(matches.map((m) => mdyTime(m[1], m[2], m[3], m[4], m[5]))));
}

function parseMtSpokane(html: string): ParsedDepth | null {
  if (html.length > MAX_BODY) return null;
  // The public conditions endpoint can serve a page fragment as JSON.
  // Discard its other widgets and metadata before reading the snow table.
  if (html.trimStart().startsWith("{")) {
    let page;
    try { page = JSON.parse(html); } catch { return null; }
    if (page?.alias !== "conditions" || page.uuid !== "872ac009b27b422c88c1a58024684460" ||
        page.page_title !== TITLE_MT_SPOKANE || typeof page.headsection !== "string" ||
        typeof page.content !== "string") return null;
    html = "<head>" + page.headsection + "</head><body>" + page.content + "</body>";
  }
  const body = ogBody(html, URL_MT_SPOKANE, TITLE_MT_SPOKANE, true);
  if (!body) return null;
  const text = reportText(body).replace(/(?:\\[nrt])+/g, " ").replace(/\s+/g, " ").trim();
  const depth = only(text, DEPTH_MT_SPOKANE_RE);
  if (!depth) return null;
  const before = text.slice(0, depth.index);
  const all = [...before.matchAll(TIME_MT_SPOKANE_ALL_RE)];
  const matches = [...before.matchAll(TIME_MT_SPOKANE_RE)];
  if (!matches.length || all.length !== matches.length) return null;
  const observedAt = uniqueIso(
    matches.map((m) => localReportTime(`${m[1]} ${m[2]}:${m[3] ?? "00"} ${m[4]}${m[5] ? ` ${m[5]}` : ""}`, ZONE)),
  );
  return depthResult(depth[1], observedAt);
}

function parseSierra(html: string): ParsedDepth | null {
  if (html.length > MAX_BODY) return null;
  // The resort repeats the same title in its head. Normalize only that
  // exact pair. Conflicting titles or canonical URLs must still fail.
  const title = "<title>" + TITLE_SIERRA + "</title>";
  const end = html.indexOf("</head>");
  if (end > 0 && html.slice(0, end).split(title).length === 3) html = html.replace(title, "");
  const body = reportBody(html, URL_SIERRA, TITLE_SIERRA);
  if (!body) return null;
  const text = reportText(body);
  const depth = only(text, DEPTH_SIERRA_RE);
  if (!depth) return null;
  const after = text.slice(depth.index + depth[0].length, depth.index + depth[0].length + 260);
  const matches = [...after.matchAll(TIME_SIERRA_RE)];
  return depthResult(depth[1], uniqueIso(matches.map((m) => localReportTime(m[1] ?? "", ZONE))));
}

function parseSugarBowl(html: string): ParsedDepth | null {
  const body = ogBody(html, URL_SUGAR_BOWL, TITLE_SUGAR_BOWL);
  if (!body) return null;
  const text = reportText(body);
  const depth = only(text, DEPTH_SUGAR_BOWL_RE);
  if (!depth) return null;
  const before = text.slice(0, depth.index);
  const stamps = [...before.matchAll(/\bLast Updated:\s*(?=\d)/gi)];
  const matches = [...before.matchAll(TIME_SUGAR_BOWL_RE)];
  if (!matches.length || stamps.length !== matches.length) return null;
  return depthResult(depth[1], uniqueIso(matches.map((m) => mdyTime(m[1], m[2], m[3], m[4], m[5]))), "Base (6,887')");
}

export const pacificRangeSources: DepthSource[] = [
  { slug: "49-degrees-north", url: URL_49N, parse: parse49N },
  { slug: "mt-spokane", url: URL_MT_SPOKANE, parse: parseMtSpokane },
  { slug: "sierra-at-tahoe", url: URL_SIERRA, parse: parseSierra },
  { slug: "sugar-bowl", url: URL_SUGAR_BOWL, parse: parseSugarBowl },
];
