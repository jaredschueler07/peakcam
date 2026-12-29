import type { DepthSource, ParsedDepth } from "./types";
import { localReportTime, reportText } from "./parse";
import { only, reportBody } from "./report-body";

const HOUR_MS = 3_600_000;
const MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;
const PT = "America/Los_Angeles";
const BOISE = "America/Boise";
const MT = "America/Denver";
const IN = String.raw`["″”]`;
const NO_TAIL = String.raw`(?=[.,;)]|\s|$)(?!\s*(?:[-–—−/]\s*\d|to\s+\d|\(\s*(?:cm|mm|m|ft|feet)\b|(?:cm|mm|m|ft|feet)\b))`;
const TIME_TZ = String.raw`\d{1,2}:\d{2}\s*(?:am|pm|a\.m\.|p\.m\.)(?:\s+(?:AK|H|P|M|C|E)[SD]T)?`;
const NO_UTC = String.raw`(?=[.,;)]|\s|$)(?!\s+(?:UTC|GMT|Z)\b)`;
const DISC_UNIT = String.raw`(?:\s*${IN}|\s+(?:in\.?|inch(?:es)?))?`;
const DISC_BAD_AFTER = String.raw`(?!\s*(?:(?:cm|mm|m|ft|feet)\b|'|′|%|°|\.\d|[-–—−/]\s*\d|to\s+\d))`;

const ANTHONY_ROW_RE = new RegExp(
  String.raw`^Snow Report Last Updated:\s+(\d{1,2})\/(\d{1,2})\/(\d{2})(?:\s+\d{1,3}(?:\.\d{1,2})?${IN}\s+(?:24|48|72)\s+Hour\s+Snowfall){0,3}\s+(\d{1,3})${IN}\s+Base Depth${NO_TAIL}`,
  "i",
);
const BRUNDAGE_STAMP_RE = new RegExp(
  String.raw`\bTrail Conditions Report \(Last Updated\s+(\d{1,2})\/(\d{1,2})\/(\d{2})\s+(${TIME_TZ})\)`,
  "gi",
);
const BRUNDAGE_ROW_RE = new RegExp(
  String.raw`^Snow Depths\s+Base:?\s+(\d{1,3})${IN}(?=\s+(?:Lakeview|Summit):?\s+(?:\d{1,3}(?:\.\d{1,2})?${IN}|—|-|N\/A)(?=[.,;)]|\s|$))`,
  "i",
);
const DISCOVERY_STAMP_RE = new RegExp(String.raw`\bUpdated:\s+([A-Za-z]+\s+\d{1,2},\s+\d{4}\s+at\s+${TIME_TZ})${NO_UTC}`, "gi");
const DISCOVERY_ROW_RE = new RegExp(
  String.raw`^Snow Depth\s*-\s*Bottom\s+(\d{1,3})${DISC_UNIT}(?=\s+Snow Depth\s*-\s*Top\s+\d{1,3}${DISC_UNIT}(?=[.,;)]|\s|$)${DISC_BAD_AFTER})`,
  "i",
);
const DISCOVERY_CARD_RE = /\d(?:\s?(?:["″”]|in\.?|inch(?:es)?|cm|mm|m|ft|feet|'|′))?\s+BASE DEPTH\b/gi;
const DISCOVERY_CARD_OK_RE = /(?:^|[^\d.,/\-–—−])(\d{1,3})(?:\s*["″”]|\s+(?:in\.?|inch(?:es)?))?\s+BASE DEPTH$/i;
const LOST_TRAIL_STAMP_RE = new RegExp(String.raw`\bLost Trail Snow Report for\s+([A-Za-z]+\s+\d{1,2},\s+\d{4}\s+${TIME_TZ})${NO_UTC}`, "gi");
const LOST_TRAIL_ROW_RE = new RegExp(String.raw`^Snow Depth\s*-\s*Bottom\s+(\d{1,3})${IN}${NO_TAIL}`, "i");
const ASHLAND_STAMP_RE = new RegExp(String.raw`\bUpdated\s+([A-Za-z]+\s+\d{1,2},\s+\d{4}\s+at\s+${TIME_TZ})${NO_UTC}`, "gi");
const ASHLAND_ROW_RE = new RegExp(String.raw`^Snow Base\s+(\d{1,3})${IN}\s+Lower Mountain${NO_TAIL}`, "i");
const SKIBOWL_DATE_RE = new RegExp(String.raw`\bDate\s+([A-Za-z]+)\s+(\d{1,2}),\s+(\d{4})\s+Time\s+\d{1,2}:\d{2}\s*(?:am|pm|a\.m\.|p\.m\.)`, "gi");
const SKIBOWL_STAMP_RE = new RegExp(
  String.raw`\bSnow, lift and grooming report updated\s+([A-Za-z]+)\s+(\d{1,2})(?:,\s*(\d{4}))?\s+at\s+(${TIME_TZ})${NO_UTC}`,
  "gi",
);
const SKIBOWL_ROW_RE = new RegExp(String.raw`^Snow Depth\s+(\d{1,3})${IN}${NO_TAIL}`, "i");
const SKIBOWL_MIDWAY_RE = /\bSkibowl['’]s official snowfall measurements are recorded at Midway\b/i;

function unique<T>(items: T[], same: (a: T, b: T) => boolean): T | null {
  const [first] = items;
  return first !== undefined && items.every((item) => same(item, first)) ? first : null;
}

const sameDepth = (a: ParsedDepth, b: ParsedDepth) =>
  a.minIn === b.minIn && a.maxIn === b.maxIn && a.observedAt === b.observedAt && a.label === b.label;

function reading(rawInches: string | undefined, observedAt: string | null, label: string): ParsedDepth | null {
  if (!rawInches || !observedAt || !/^\d{1,3}$/.test(rawInches)) return null;
  const value = Number(rawInches);
  return Number.isSafeInteger(value) && value >= 1 ? { minIn: value, maxIn: value, observedAt, label } : null;
}

function shortDateTime(
  mm: string | undefined,
  dd: string | undefined,
  yy: string | undefined,
  zone: string,
  time: string | null,
  fetchedAt?: Date,
): string | null {
  if (!mm || !dd || !yy || !/^\d{2}$/.test(yy)) return null;
  const month = Number(mm);
  const day = Number(dd);
  const name = MONTHS[month - 1];
  if (!name || day < 1 || day > 31) return null;
  const year = 2000 + Number(yy);
  const local = time ? `${name} ${day}, ${year} ${time}` : `${year}-${mm.padStart(2, "0")}-${dd.padStart(2, "0")} 00:00`;
  const observedAt = localReportTime(local, zone);
  if (!observedAt || fetchedAt === undefined) return observedAt;
  const fetchedMs = fetchedAt.getTime();
  if (!Number.isFinite(fetchedMs)) return null;
  const localYear = Number(new Intl.DateTimeFormat("en-US", { timeZone: zone, year: "numeric" }).format(fetchedMs));
  return year === localYear || Math.abs(fetchedMs - Date.parse(observedAt)) <= 36 * HOUR_MS ? observedAt : null;
}

function source(
  slug: string,
  url: string,
  title: string,
  extract: (text: string, fetchedAt?: Date) => ParsedDepth | null,
): DepthSource {
  return {
    slug,
    url,
    parse(body, fetchedAt) {
      const raw = reportBody(body, url, title);
      return raw ? extract(reportText(raw), fetchedAt) : null;
    },
  };
}

export const northwestSources: DepthSource[] = [
  source("anthony-lakes", "https://anthonylakes.com/berts-daily-report/", "Bert's Report & Weather - Anthony Lakes Mountain Resort", (text, fetchedAt) => {
    const parsed: ParsedDepth[] = [];
    for (const m of text.matchAll(/\bSnow Report Last Updated:/gi)) {
      const hit = ANTHONY_ROW_RE.exec(text.slice(m.index, m.index + 160));
      const item = hit ? reading(hit[4], shortDateTime(hit[1], hit[2], hit[3], PT, null, fetchedAt), "Base (date only)") : null;
      if (!item) return null;
      parsed.push(item);
    }
    return unique(parsed, sameDepth);
  }),
  source("brundage", "https://brundage.com/on-the-mountain/snow-report/", "Snow Report - Brundage Mountain Resort", (text, fetchedAt) => {
    const stamp = only(text, BRUNDAGE_STAMP_RE);
    const observedAt = stamp ? shortDateTime(stamp[1], stamp[2], stamp[3], BOISE, stamp[4] ?? null, fetchedAt) : null;
    if (!observedAt) return null;
    const parsed: ParsedDepth[] = [];
    for (const m of text.matchAll(/\bSnow Depths\s+Base\b/gi)) {
      const hit = BRUNDAGE_ROW_RE.exec(text.slice(m.index, m.index + 100));
      const item = hit ? reading(hit[1], observedAt, "Base") : null;
      if (!item) return null;
      parsed.push(item);
    }
    return unique(parsed, sameDepth);
  }),
  // Discovery omits explicit unit symbols in reportText(); guard against non-inch units, ranges, decimals, and summary-card conflicts.
  source("discovery", "https://www.skidiscovery.com/snow-report/", "Snow Report – Discovery Ski Area", (text) => {
    const stamp = only(text, DISCOVERY_STAMP_RE);
    const observedAt = stamp?.[1] ? localReportTime(stamp[1], MT) : null;
    if (!observedAt) return null;
    const parsed: ParsedDepth[] = [];
    for (const m of text.matchAll(/\bSnow Depth\s*-\s*Bottom\b/gi)) {
      const hit = DISCOVERY_ROW_RE.exec(text.slice(m.index, m.index + 80));
      const item = hit ? reading(hit[1], observedAt, "Bottom") : null;
      if (!item) return null;
      parsed.push(item);
    }
    const result = unique(parsed, sameDepth);
    if (!result) return null;
    for (const m of text.matchAll(DISCOVERY_CARD_RE)) {
      const ctx = text.slice(Math.max(0, m.index - 16), m.index + m[0].length);
      const hit = DISCOVERY_CARD_OK_RE.exec(ctx);
      if (!hit || Number(hit[1]) !== result.minIn) return null;
    }
    return result;
  }),
  source("lost-trail", "https://losttrail.com/snow-report/", "Snow Report - Lost Trail Ski Area", (text) => {
    const stamp = only(text, LOST_TRAIL_STAMP_RE);
    const tag = only(text, /\bSnow Depth\s*-\s*Bottom\b/gi);
    const hit = tag ? LOST_TRAIL_ROW_RE.exec(text.slice(tag.index, tag.index + 48)) : null;
    return reading(hit?.[1], stamp?.[1] ? localReportTime(stamp[1], MT) : null, "Bottom");
  }),
  source("mt-ashland", "https://www.mtashland.com/mountain-report/", "Mountain Report – Mt. Ashland Ski Area", (text) => {
    const tag = only(text, /\bSnow Base\b/gi);
    if (!tag) return null;
    const hit = ASHLAND_ROW_RE.exec(text.slice(tag.index, tag.index + 80));
    const before = text.slice(Math.max(0, tag.index - 260), tag.index);
    const stamps: string[] = [];
    for (const m of before.matchAll(ASHLAND_STAMP_RE)) {
      const ts = m[1] ? localReportTime(m[1], PT) : null;
      if (!ts) return null;
      stamps.push(ts);
    }
    return reading(hit?.[1], unique(stamps, (a, b) => a === b), "Lower");
  }),
  source("ski-bowl", "https://skibowl.com/winter-condition-and-lift-status/", "Winter Condition & Lift Status | Mt. Hood Skibowl", (text) => {
    if (!SKIBOWL_MIDWAY_RE.test(text)) return null;
    const rep = only(text, SKIBOWL_STAMP_RE);
    const tag = only(text, /\bSnow Depth\b/gi);
    if (!rep?.[1] || !rep[2] || !rep[4] || !tag) return null;
    let year = rep[3];
    if (!year) {
      const pageDate = only(text, SKIBOWL_DATE_RE);
      if (!pageDate?.[1] || !pageDate[2] || !pageDate[3]) return null;
      if (pageDate[1].toLowerCase() !== rep[1].toLowerCase() || Number(pageDate[2]) !== Number(rep[2])) return null;
      year = pageDate[3];
    }
    const hit = SKIBOWL_ROW_RE.exec(text.slice(tag.index, tag.index + 36));
    return reading(hit?.[1], localReportTime(`${rep[1]} ${rep[2]}, ${year} ${rep[4]}`, PT), "Midway");
  }),
];
