import { localReportTime, reportText } from "./parse";
import { MAX_BODY, only, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const DENVER_TZ = "America/Denver";
const BOISE_TZ = "America/Boise";

const SUN_VALLEY_URL = "https://www.sunvalley.com/the-mountain/mountain-report";
const SUN_VALLEY_TITLE = "Mountain Report | Sun Valley";
const RED_LODGE_URL = "https://www.redlodgemountain.com/mountain/snow-report/";
const RED_LODGE_TITLE = "Snow Report - Red Lodge Mountain";
const TELLURIDE_URL = "https://tellurideskiresort.com/snow-report/";
const TELLURIDE_TITLE = "Snow Report | Telluride Ski & Golf";
const WHITEFISH_URL = "https://skiwhitefish.com/snowreport/";
const WHITEFISH_TITLE = "Snow Report - Whitefish Mountain Resort";

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4,
  may: 5, jun: 6, june: 6, jul: 7, july: 7, aug: 8, august: 8,
  sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11, november: 11, dec: 12, december: 12,
};

const OTHER_TZ_RE = /^ (?:(?:AK|H|P|M|C|E)[SD]?T|UTC|GMT|Z)\b/i;
const RANGE_TAIL_RE = /^(?: ?[-–—−/]| to\b)/i;
const DATE_TAIL_RE = /^(?: ?[-–—−/]| to\b| at\b| \d{1,2}:\d{2})/i;
const BAD_BASE_PREFIX_RE = /\b(?:mid-mountain|summit|upper)\s*$/i;
const BAD_TELL_PREFIX_RE = /\b(?:opensnow|forecast|predicted|expected)\s*$/i;
const META_OG_RE = /\sproperty=(["']?)og:url\1(?=\s|\/|>)/i;
const LINK_CANONICAL_RE = /\srel=(["']?)canonical\1(?=\s|\/|>)/i;
const CLEAN_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;

const SUN_HERO_RE = /(?:^| )([A-Za-z]{3,9}\.?) (\d{1,2}), (\d{4}) High -?\d{1,3}°F Low -?\d{1,3}°F Wind (?:Calm|\d{1,3} mph(?: [NSEW]{1,3})?) Snowfall \d{1,3}(?:\.\d{1,2})?["″”] Overnight \d{1,3}(?:\.\d{1,2})?["″”] 24 hours \d{1,3}(?:\.\d{1,2})?["″”] 7 days (\d{1,3})["″”] Base \d{1,3}(?:\.\d{1,2})?["″”] Season Last Updated: ([A-Za-z]{3,9}\.?) (\d{1,2}), (\d{1,2}:\d{2} ?(?:AM|PM)) (MT|MST|MDT)(?= |$)/gi;
const SUN_BALD_RE = /(?:^| )Last Updated: ([A-Za-z]{3,9}\.?) (\d{1,2}), (\d{1,2}:\d{2} ?(?:AM|PM)) (MT|MST|MDT) Bald Mountain Dollar Mountain Snow Report (?:Since 5am \d{1,3}(?:\.\d{1,2})?["″”] )?Overnight \d{1,3}(?:\.\d{1,2})?["″”] Base (\d{1,3})["″”] 24 hours \d{1,3}(?:\.\d{1,2})?["″”] Season \d{1,3}(?:\.\d{1,2})?["″”] 7 days \d{1,3}(?:\.\d{1,2})?["″”] Conditions Top of Bald Mountain\b/gi;
const RED_DATE_RE = /(?:^| )Daily Report for: ((?:[A-Za-z]{3,9}\.?,? )?[A-Za-z]{3,9}\.? \d{1,2}, \d{4})(?= |$)/gi;
const RED_DEPTH_RE = /(?:^| )Base Overnight \d{1,3}(?:\.\d{1,2})?["″] 24 Hr \d{1,3}(?:\.\d{1,2})?["″] 48 Hr \d{1,3}(?:\.\d{1,2})?["″] 7 Day \d{1,3}(?:\.\d{1,2})?["″] Base Depth (\d{1,3})["″](?= |$)/gi;
const TELL_TIME_RE = /(?:^| )Snow Report Last Updated: ([A-Za-z]{3,9}\.? \d{1,2}, \d{4} at \d{1,2}:\d{2} ?(?:am|pm|a\.m\.|p\.m\.))(?: (MST|MDT))?(?= |$)/gi;
const TELL_DEPTH_RE = /(?:^| )Snow depth (\d{1,3})["″] Season total \d{1,3}(?:\.\d{1,2})?["″](?= |$)/gi;
const WF_DATE_RE = /(?:^| )The Snow Report Today['’]s Snow Reporter: (?:[A-Za-z][A-Za-z.'’-]{0,24} ){1,3}?((?:[A-Za-z]{3,9}\.?,? )?[A-Za-z]{3,9}\.? \d{1,2}, \d{4})(?=[: ]|$)/gi;
const WF_DEPTH_RE = /(?:^| )The Stats Summit 6,817 feet Overnight Fresh \d{1,3}(?:\.\d{1,2})?["″] Past 24 Hours \d{1,3}(?:\.\d{1,2})?["″] Past 7 Days \d{1,3}(?:\.\d{1,2})?["″] Settled Base (\d{1,3})["″] Season to Date \d{1,3}(?:\.\d{1,2})?["″] Base Area 4,464 feet\b/gi;

const monthNum = (raw: string): number => {
  const key = raw.replace(/\.$/, "").toLowerCase();
  return Object.hasOwn(MONTHS, key) ? MONTHS[key] : 0;
};

const normTime = (raw: string): string =>
  raw.replace(/^0(?=\d:)/, "").replace(/\s+/g, "").toUpperCase();

const depth = (raw: string, observedAt: string | null, label: string): ParsedDepth | null => {
  const value = Number(raw);
  return observedAt && Number.isSafeInteger(value) && value >= 1
    ? { minIn: value, maxIn: value, observedAt, label }
    : null;
};

const dateOnly = (raw: string, zone: string): string | null =>
  localReportTime(`${raw} 12:00 AM`, zone);

function ogBody(html: string, url: string, title: string): string | null {
  if (typeof html !== "string" || !html || html.length > MAX_BODY) return null;
  const clean = html.replace(CLEAN_RE, " ");
  const open = only(clean, /<head(?=\s|\/|>)[^<>]*>/gi);
  const close = only(clean, /<\/head>/gi);
  const start = only(clean, /<body(?=\s|\/|>)[^<>]*>/gi);
  const end = only(clean, /<\/body>/gi);
  if (!open || !close || !start || !end || close.index >= start.index) return null;
  const head = clean.slice(open.index + open[0].length, close.index);
  const name = only(head, /<title(?=\s|\/|>)[^<>]*>([^<>]*)<\/title>/gi)?.[1];
  const ogs = [...head.matchAll(/<meta(?=\s|\/|>)[^<>]*>/gi)].filter((m) => META_OG_RE.test(m[0]));
  const content = ogs.length === 1 ? only(ogs[0][0], /\scontent=(["'])([^"']*)\1(?=\s|\/|>)/gi)?.[2] : undefined;
  if (!name || reportText(name) !== title || content !== url) return null;
  if ([...head.matchAll(/<link(?=\s|\/|>)[^<>]*>/gi)].some((m) => LINK_CANONICAL_RE.test(m[0]))) {
    return reportBody(html, url, title);
  }
  return clean.slice(start.index + start[0].length, end.index);
}

// Tamarack is omitted because samples.json has a blank rawTitle ("\n") requiring separate investigation.
export const divideSources: DepthSource[] = [
  {
    slug: "sun-valley",
    url: SUN_VALLEY_URL,
    parse(html) {
      const body = reportBody(html, SUN_VALLEY_URL, SUN_VALLEY_TITLE);
      if (!body) return null;
      const text = reportText(body);
      const hero = only(text, SUN_HERO_RE);
      const bald = only(text, SUN_BALD_RE);
      if (!hero || !bald || OTHER_TZ_RE.test(text.slice(hero.index + hero[0].length))) return null;
      const mon = monthNum(hero[1]);
      if (!mon || mon !== monthNum(hero[5]) || mon !== monthNum(bald[1])) return null;
      if (Number(hero[2]) !== Number(hero[6]) || Number(hero[2]) !== Number(bald[2])) return null;
      if (normTime(hero[7]) !== normTime(bald[3]) || hero[8].toUpperCase() !== bald[4].toUpperCase()) return null;
      if (hero[4] !== bald[5]) return null;
      const tz = hero[8].toUpperCase() === "MT" ? "" : ` ${hero[8].toUpperCase()}`;
      return depth(bald[5], localReportTime(`${hero[5]} ${hero[6]}, ${hero[3]} ${hero[7]}${tz}`, BOISE_TZ), "Bald Mountain Base");
    },
  },
  {
    slug: "red-lodge",
    url: RED_LODGE_URL,
    parse(html) {
      const body = reportBody(html, RED_LODGE_URL, RED_LODGE_TITLE);
      if (!body) return null;
      const text = reportText(body);
      const dm = only(text, RED_DATE_RE);
      const bm = only(text, RED_DEPTH_RE);
      if (!dm || !bm || DATE_TAIL_RE.test(text.slice(dm.index + dm[0].length))) return null;
      if (RANGE_TAIL_RE.test(text.slice(bm.index + bm[0].length))) return null;
      if (BAD_BASE_PREFIX_RE.test(text.slice(Math.max(0, bm.index - 20), bm.index))) return null;
      return depth(bm[1], dateOnly(dm[1], DENVER_TZ), "Base (date only)");
    },
  },
  {
    slug: "telluride",
    url: TELLURIDE_URL,
    parse(html) {
      const body = ogBody(html, TELLURIDE_URL, TELLURIDE_TITLE);
      if (!body) return null;
      const text = reportText(body);
      const tm = only(text, TELL_TIME_RE);
      const dm = only(text, TELL_DEPTH_RE);
      if (!tm || !dm || RANGE_TAIL_RE.test(text.slice(tm.index + tm[0].length))) return null;
      if (!tm[2] && OTHER_TZ_RE.test(text.slice(tm.index + tm[0].length))) return null;
      if (BAD_TELL_PREFIX_RE.test(text.slice(Math.max(0, dm.index - 20), dm.index))) return null;
      return depth(dm[1], localReportTime(tm[2] ? `${tm[1]} ${tm[2]}` : tm[1], DENVER_TZ), "Snow Depth");
    },
  },
  {
    slug: "whitefish",
    url: WHITEFISH_URL,
    parse(html) {
      const body = reportBody(html, WHITEFISH_URL, WHITEFISH_TITLE);
      if (!body) return null;
      const text = reportText(body);
      const dm = only(text, WF_DATE_RE);
      const sm = only(text, WF_DEPTH_RE);
      if (!dm || !sm || DATE_TAIL_RE.test(text.slice(dm.index + dm[0].length))) return null;
      return depth(sm[1], dateOnly(dm[1], DENVER_TZ), "Summit 6817ft (date only)");
    },
  },
];
