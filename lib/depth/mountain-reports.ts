import { localReportTime, reportText } from "./parse";
import { MAX_BODY, only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const MONTHS: Record<string, number> = {
  january: 1, jan: 1, february: 2, feb: 2, march: 3, mar: 3, april: 4, apr: 4,
  may: 5, june: 6, jun: 6, july: 7, jul: 7, august: 8, aug: 8,
  september: 9, sep: 9, sept: 9, october: 10, oct: 10, november: 11, nov: 11, december: 12, dec: 12,
};
const DAYS: Record<string, number> = {
  sunday: 0, sun: 0, monday: 1, mon: 1, tuesday: 2, tue: 2, tues: 2,
  wednesday: 3, wed: 3, thursday: 4, thu: 4, thur: 4, thurs: 4, friday: 5, fri: 5, saturday: 6, sat: 6,
};

const INCH = `(?:&rdquo;|["”″])`;
const TZ_OPT = `(?:\\s+(UTC|GMT|Z|(?:AK|H|P|M|C|E)[SD]T|(?:AK|H|P|M|C|E)T))?(?=\\s|$)`;
const BAD_PREV = /^(?:to|or|and|between|around|approx|approximately|about|over|under|up)$/i;

const TAMARACK_URL = "https://tamarackidaho.com/the-mountain/snow-report";
const TAMARACK_TITLE = "Tamarack Idaho Snow Report | Live Ski Conditions, Grooming Report & Weather Updates";
const BEAVER_URL = "https://www.skithebeav.com/mountain/conditions/";
const BEAVER_TITLE = "Conditions - Beaver Mountain Ski Resort";
const TAHOE_URL = "https://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/";
const TAHOE_OG_URL = "http://www.tahoedonner.com/amenities/amenities/downhill-ski/trails-conditions/snow-weather/";
const TAHOE_TITLE = "Snow + Weather | Tahoe Donner";
const SNOWBASIN_URL = "https://www.snowbasin.com/the-mountain/mountain-report/";
const SNOWBASIN_CANONICAL = "https://www.snowbasin.com/the-mountain/mountain-report";
const SNOWBASIN_TITLE = "Mountain Report";

const TAMARACK_STAMP_RE = new RegExp(`^Last update:\\s*(\\d{1,2})\\s+([A-Za-z]{3,9})\\s+(\\d{4})\\s+at\\s+(\\d{1,2}:\\d{2}\\s*[ap]m)${TZ_OPT}`, "i");
const TAHOE_SECTION_RE = new RegExp(`\\bSnow Report\\s+([^|]{1,120}?)\\s+Report updated:\\s*([A-Za-z]{3,9})\\.?\\s+([A-Za-z]{3,9})\\.?\\s+(\\d{1,2})\\s*\\|\\s*(\\d{1,2}:\\d{2}\\s*[ap]m)${TZ_OPT}`, "gi");
const SNOWBASIN_RE = new RegExp(`\\bLast Updated:\\s*([A-Za-z]{3,9})\\.?\\s+(\\d{1,2})\\s+(\\d{1,2}:\\d{2}\\s*[ap]m)\\s+MT\\s+Snow Report\\s+Overnight\\s+\\d{1,3}(?:[-–—−]\\d{1,3}|\\.\\d{1,2})?${INCH}\\s+Base\\s+(\\d{1,3})${INCH}(?!\\S|\\s*(?:[-–—−/~+]|to\\b|cm\\b|ft\\b|m\\b))`, "gi");
const BEAVER_DATE_RE = /\bMountain Conditions\s+(\d{1,2})\/(\d{1,2})\/(\d{4})(?!\S|\s*(?:[-–—−/]|to\b|\d{1,2}:\d{2}))/gi;
const BEAVER_DEPTH_RE = new RegExp(`^\\s+(\\d{1,3})${INCH}(?!\\S|\\s*(?:[-–—−/~+]|to\\b|cm\\b|ft\\b|m\\b))`, "i");

const own = <T>(map: Record<string, T>, key: string): T | undefined =>
  Object.hasOwn(map, key) ? map[key] : undefined;

const result = (depth: number, observedAt: string | null, label: string): ParsedDepth | null =>
  observedAt ? { minIn: depth, maxIn: depth, observedAt, label } : null;

function cleanDepth(raw: string, prev?: string): number | null {
  if (prev && (BAD_PREV.test(prev) || /[\d"”″'`~+\-–—−/<>]/.test(prev))) return null;
  if (!/^\d{1,3}$/.test(raw)) return null;
  const n = Number(raw);
  return n >= 1 ? n : null;
}

function attr(tag: string, name: string): string | null {
  const m = only(tag, new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"'=<>\`]+))`, "gi"));
  return m ? (m[1] ?? m[2] ?? m[3] ?? null) : null;
}

function pinnedBody(html: string, title: string, canonical: string, ogUrl = canonical): string | null {
  if (typeof html !== "string" || !html || html.length > MAX_BODY) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
  const open = only(clean, /<head\b[^<>]*>/gi);
  const close = only(clean, /<\/head>/gi);
  const start = only(clean, /<body\b[^<>]*>/gi);
  const end = only(clean, /<\/body>/gi);
  if (!open || !close || !start || !end || open.index + open[0].length > close.index || close.index >= start.index || start.index + start[0].length > end.index) return null;
  const head = clean.slice(open.index + open[0].length, close.index);
  const name = only(head, /<title>([^<>]+)<\/title>/gi)?.[1];
  if (!name || !only(head, /<title\b/gi) || reportText(name) !== title) return null;
  let seen = 0;
  for (const m of head.matchAll(/<link\b[^<>]*>/gi)) {
    const tag = m[0];
    if (/\srel\s*=\s*(?:["'][^"']*\bcanonical\b[^"']*["']|canonical(?=[\s/>]))/i.test(tag)) {
      if (attr(tag, "rel")?.toLowerCase() !== "canonical" || attr(tag, "href") !== canonical) return null;
      seen++;
    }
  }
  if (!seen) return null;
  for (const m of head.matchAll(/<meta\b[^<>]*>/gi)) {
    const tag = m[0];
    if (/\s(?:property|name)\s*=\s*(?:["'][^"']*\bog:url\b[^"']*["']|og:url(?=[\s/>]))/i.test(tag)) {
      const prop = attr(tag, "property"), metaName = attr(tag, "name");
      if ((prop && metaName) || (prop ?? metaName)?.toLowerCase() !== "og:url" || attr(tag, "content") !== ogUrl) return null;
    }
  }
  return clean.slice(start.index + start[0].length, end.index);
}

function localParts(fetchedAt: Date | undefined, timeZone: string) {
  if (!(fetchedAt instanceof Date) || !Number.isFinite(fetchedAt.getTime())) return null;
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone, year: "numeric", month: "numeric", day: "numeric", weekday: "short",
  }).formatToParts(fetchedAt)) p[part.type] = part.value;
  const wd = own(DAYS, (p.weekday ?? "").toLowerCase());
  const year = Number(p.year), month = Number(p.month), day = Number(p.day);
  if (wd === undefined || !Number.isSafeInteger(year) || !Number.isSafeInteger(month) || !Number.isSafeInteger(day)) return null;
  return { year, month, day, wd };
}

export const mountainReportSources: DepthSource[] = [
  {
    slug: "tamarack",
    url: TAMARACK_URL,
    parse(body) {
      if (typeof body !== "string" || body.length > MAX_BODY) return null;
      // The resort sometimes emits a tracking-only head before its actual document.
      // Accept just that prefix. Never discard an earlier title, URL or body.
      const clean = body.replace(/<!--[\s\S]*?(?:-->|$)|<script\b[^<>]*>[\s\S]*?(?:<\/script\s*>|$)/gi, " ");
      const document = clean.replace(/^\s*<!doctype html>\s*<html lang="en">\s*<head>\s*<meta charset="utf-8"\s*\/?>\s*(?=<!doctype html>)/i, "");
      const html = reportBody(document, TAMARACK_URL, TAMARACK_TITLE);
      if (!html) return null;
      // Lift, trail and uphill clocks are distinct from the snow observation.
      const text = reportText(html).replace(/\b(?:Chair Lifts|Uphill|Trails) Status Last update: \d{4}\/\d{2}\/\d{2} \d{2}:\d{2}\b/gi, " ");
      const rawStamp = only(text, /\bLast update:/gi);
      if (!rawStamp || !/\bSnow Report\s+$/i.test(text.slice(0, rawStamp.index))) return null;
      const stamp = TAMARACK_STAMP_RE.exec(text.slice(rawStamp.index));
      const base = only(text, /(?:^|\s)(?:(\S{1,16})\s+)?(\S{1,16})\s+Mid Base Depth\b/gi);
      const dm = base?.[2] ? /^(\d{1,3})["″]$/.exec(base[2]) : null;
      const depth = dm?.[1] ? cleanDepth(dm[1], base?.[1]) : null;
      if (!stamp?.[1] || !stamp[2] || !stamp[3] || !stamp[4] || depth === null) return null;
      const tz = stamp[5] ? ` ${stamp[5]}` : "";
      return result(depth, localReportTime(`${stamp[2]} ${stamp[1]}, ${stamp[3]} ${stamp[4]}${tz}`, "America/Boise"), "Mid Base Depth");
    },
  },
  {
    slug: "beaver-mountain",
    url: BEAVER_URL,
    parse(body) {
      const html = reportBody(body, BEAVER_URL, BEAVER_TITLE);
      if (!html) return null;
      const text = reportText(html);
      const stamp = only(text, BEAVER_DATE_RE);
      if (!stamp?.[1] || !stamp[2] || !stamp[3]) return null;
      let depth: number | null = null;
      for (const hit of text.matchAll(/\bCurrent Depth\b/gi)) {
        const m = BEAVER_DEPTH_RE.exec(text.slice(hit.index + hit[0].length));
        const val = m?.[1] ? cleanDepth(m[1]) : null;
        if (val === null || (depth !== null && val !== depth)) return null;
        depth = val;
      }
      if (depth === null) return null;
      const day = `${stamp[3]}-${stamp[1].padStart(2, "0")}-${stamp[2].padStart(2, "0")} 00:00`;
      return result(depth, localReportTime(day, "America/Denver"), "Current depth (date only)");
    },
  },
  {
    slug: "tahoe-donner",
    url: TAHOE_URL,
    parse(body, fetchedAt) {
      const html = pinnedBody(body, TAHOE_TITLE, TAHOE_URL, TAHOE_OG_URL);
      const fetched = localParts(fetchedAt, "America/Los_Angeles");
      if (!html || !fetched) return null;
      const text = reportText(html);
      const section = only(text, TAHOE_SECTION_RE);
      if (!only(text, /\bReport updated:/gi) || !section?.[1] || !section[2] || !section[3] || !section[4] || !section[5]) return null;
      const wd = own(DAYS, section[2].toLowerCase()), month = own(MONTHS, section[3].toLowerCase()), day = Number(section[4]);
      if (wd !== fetched.wd || month !== fetched.month || day !== fetched.day) return null;
      const base = only(section[1], /\bBASE\b/gi) ? only(section[1], /(?:^|\s)(?:(\S{1,16})\s+)?(\S{1,16})\s+inch(?:es)?\s+BASE\b/gi) : null;
      const depth = base?.[2] ? cleanDepth(base[2], base[1]) : null;
      if (depth === null) return null;
      const tz = section[6] ? ` ${section[6]}` : "";
      return result(depth, localReportTime(`${section[2]} ${section[3]} ${day}, ${fetched.year} ${section[5]}${tz}`, "America/Los_Angeles"), "Downhill Base");
    },
  },
  {
    slug: "snowbasin",
    url: SNOWBASIN_URL,
    parse(body, fetchedAt) {
      const html = pinnedBody(body, SNOWBASIN_TITLE, SNOWBASIN_CANONICAL);
      const fetched = localParts(fetchedAt, "America/Denver");
      if (!html || !fetched) return null;
      const m = only(reportText(html), SNOWBASIN_RE);
      if (!m?.[1] || !m[2] || !m[3] || !m[4]) return null;
      const month = own(MONTHS, m[1].toLowerCase()), day = Number(m[2]);
      const depth = cleanDepth(m[4]);
      if (month !== fetched.month || day !== fetched.day || depth === null) return null;
      return result(depth, localReportTime(`${m[1]} ${day}, ${fetched.year} ${m[3]}`, "America/Denver"), "Base");
    },
  },
];
