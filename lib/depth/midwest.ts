import { parseBoyne, type BoyneConfig } from "./boyne";
import { localReportTime, parseRange, reportText } from "./parse";
import { parseStrictIsoTimestamp } from "./public";
import type { DepthSource, ParsedDepth } from "./types";

const CENTRAL = "America/Chicago";
const EASTERN = "America/Detroit";
const centralDate = new Intl.DateTimeFormat("en-US", {
  timeZone: CENTRAL, month: "long", day: "numeric", year: "numeric",
});

// For yearless reports, the weekday, month and day must agree with the resort's
// current calendar day. Only the year may come from the fetch, never the clock.
function today(weekday: string, month: string, day: string, clock: string, fetchedAt?: Date) {
  if (!fetchedAt || !Number.isFinite(fetchedAt.getTime())) return null;
  const year = centralDate.formatToParts(fetchedAt).find((p) => p.type === "year")?.value;
  const iso = localReportTime(`${weekday} ${month} ${day}, ${year} at ${clock}`, CENTRAL);
  if (!iso || Date.parse(iso) > fetchedAt.getTime()) return null;
  return centralDate.format(new Date(iso)) === centralDate.format(fetchedAt) ? iso : null;
}

// A date-only report is aged from the earliest possible local instant. This
// shortens its eligibility window instead of extending freshness after a check.
const DATE_ONLY = "Base (date only)";
function depth(value: string, observedAt: string | null, label = "Base"): ParsedDepth | null {
  if (!observedAt || !/(?:["″]|inches|in)$/i.test(value)) return null;
  const single = /^(\d{1,3})\s*(?:["″]|inches|in)$/i.exec(value);
  const range = single ? { minIn: +single[1], maxIn: +single[1] } : parseRange(value);
  return range && range.minIn > 0 && range.maxIn <= 600 ? { ...range, observedAt, label } : null;
}

type PageParser = (text: string, fetchedAt: Date | undefined, head: string) => ParsedDepth | null;
function page(slug: string, url: string, title: RegExp, read: PageParser): DepthSource {
  return {
    slug, url,
    parse(body, fetchedAt) {
      if (typeof body !== "string" || !body || body.length > 1_000_000) return null;
      const clean = body.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");
      const doc = /<head\b[^<>]*>([\s\S]*?)<\/head>/i.exec(clean);
      if (!doc) return null;
      const head = doc[1];
      const titles = [...head.matchAll(/<title\b[^<>]*>([\s\S]*?)<\/title>/gi)];
      const links = head.match(/<link\b[^<>]*\srel=["']canonical["'][^<>]*>/gi);
      if (titles.length !== 1 || !title.test(reportText(titles[0][1])) ||
          links?.length !== 1 || /\shref=["']([^"']+)["']/i.exec(links[0])?.[1] !== url) return null;
      const text = reportText(clean.slice(doc.index + doc[0].length)).replace(/[”″]/g, '"');
      return read(text, fetchedAt, head);
    },
  };
}

const cascade: PageParser = (text) => {
  if (text.match(/\bUpdated:/gi)?.length !== 1 || text.match(/\bSnow Base\b/gi)?.length !== 1) return null;
  const stamp = /Trail Status Updated: (\d{1,2})\/(\d{1,2})\/((?:20)?\d{2}) (\d{1,2}:\d{2}\s*[ap]m)(?= Reminder:| New Snow)/i.exec(text);
  const base = /New Snow 24 hrs .{1,16}? Snow Base (.{1,30}?) Today['’]s Hours/i.exec(text);
  if (!stamp || !base) return null;
  // The operator uses US MM/DD/YY; interpret two-digit years only as 20YY.
  const month = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ")[+stamp[1] - 1];
  const year = stamp[3].padStart(4, "20");
  return depth(base[1], localReportTime(`${month} ${stamp[2]}, ${year} at ${stamp[4]}`, CENTRAL));
};

const crystal: PageParser = (text) => {
  if (text.match(/\bBase Depth\b/gi)?.length !== 1) return null;
  const m = /Mountain Report ([A-Za-z]+ \d{1,2}, \d{4}) Snowfall 24h Snowfall .{1,16}? Base Depth (.{1,30}?) Trail & Lift Status/i.exec(text);
  return m && depth(m[2], localReportTime(`${m[1]} at 12:00 AM`, EASTERN), DATE_ONLY);
};

const schuss: PageParser = (text) => {
  if (text.match(/\bBase Depth\b/gi)?.length !== 1) return null;
  const m = /\bBase Depth (.{1,30}?) Schuss Mountain ([A-Za-z]+ \d{1,2}, \d{4})\b/i.exec(text);
  return m && depth(m[1], localReportTime(`${m[2]} at 12:00 AM`, EASTERN), DATE_ONLY);
};

const devilsHead: PageParser = (text, fetchedAt) => {
  if (text.match(/Slope & Snow Report/gi)?.length !== 1 || text.match(/\bBase Depth:/gi)?.length !== 1) return null;
  const stamp = /Slope & Snow Report (\w+) (\w+) (\d{1,2})(?:st|nd|rd|th)? The (\d{4})\/(\d{2}) ski season/i.exec(text);
  const base = /Today['’]s Mountain Report Trails Open: .{1,100}? Surface Lifts Open: \d+ Base Depth: (.{1,30}?) New Snow \(24 Hours\)/i.exec(text);
  if (!stamp || !base || (+stamp[4] + 1) % 100 !== +stamp[5]) return null;
  const observedAt = today(stamp[1], stamp[2], stamp[3], "12:00 AM", fetchedAt);
  const year = +stamp[4] + (observedAt && +observedAt.slice(5, 7) < 7 ? 1 : 0);
  return observedAt?.startsWith(String(year)) ? depth(base[1], observedAt, DATE_ONLY) : null;
};

const granite: PageParser = (text, fetchedAt) => {
  if (text.match(/\bSnowfall Updated:/gi)?.length !== 1 || text.match(/\bBase\b/gi)?.length !== 1) return null;
  const stamp = /Snowfall Updated: (\w+) (\d{1,2})(?:st|nd|rd|th) - (\d{1,2}:\d{2}[ap]m) 24 Hours/i.exec(text);
  const base = /\b7 Days .{1,24}? Base (\d{1,3}) in (\d{1,4}) cm Season Total/i.exec(text);
  const day = /Weather Forecast 12 Hr Snow Weather High\/Low Wind (\w+) (\w+) (\d{1,2})\b/i.exec(text);
  if (!stamp || !base || !day || day[2] !== stamp[1] || +day[3] !== +stamp[2]) return null;
  if (Math.round(+base[1] * 2.54) !== +base[2]) return null;
  return depth(`${base[1]} in`, today(day[1], stamp[1], stamp[2], stamp[3], fetchedAt));
};

const welch: PageParser = (text, fetchedAt) => {
  if (text.match(/\bbase ·/gi)?.length !== 1 || text.match(/Open runs Updated/gi)?.length !== 1) return null;
  const m = /Updated (\w+) (\d{1,2}), (\d{1,2}:\d{2} [ap]m) Snow Report (.{1,30}?) base ·/i.exec(text);
  const runs = /Open runs Updated (\w+), (\w+) (\d{1,2}), (\d{1,2}:\d{2} [ap]m) Level/i.exec(text);
  if (!m || !runs || runs[2] !== m[1] || runs[3] !== m[2] || runs[4].toLowerCase() !== m[3].toLowerCase()) return null;
  if (!text.includes(`Snow report ${m[1]} ${m[2]}, ${m[3]} `)) return null;
  for (const header of text.matchAll(/\bTemp -?\d+° Base (\S+)/gi)) {
    if (header[1] !== m[4]) return null;
  }
  return depth(m[4], today(runs[1], m[1], m[2], m[3], fetchedAt));
};

const brule: PageParser = (text, fetchedAt, head) => {
  // The operator repeats a one-, two- or three-day date above the totals and
  // weather. A later day in that list must never extend the report's lifetime.
  if (!fetchedAt || !Number.isFinite(fetchedAt.getTime()) || text.match(/\bSnowbase\b/gi)?.length !== 1 ||
      text.match(/\bBase Depth\b/gi)?.length !== 1 || text.match(/\bUPDATE:/gi)?.length !== 1 ||
      text.match(/\bSki Brule Snow & Weather Update \|/gi)?.length !== 1 ||
      text.match(/\bSnow Conditions Updated\b/gi)?.length !== 1 ||
      /\b(?:Closed for the season|0 of \d+ Trails Open)\b/i.test(text)) return null;
  const stamps = [...head.matchAll(/<meta property="article:modified_time" content="([^"]+)"/gi)];
  const ms = stamps.length === 1 ? parseStrictIsoTimestamp(stamps[0][1]) : null;
  const badge = /Snow Conditions Updated (\d{1,2}) (hour|minute)s? ago\b/i.exec(text);
  const date = /UPDATE: (([A-Za-z]+) (\d{1,2}(?:(?:, \d{1,2})? & \d{1,2})?), (\d{4})) \| Ski Brule/i.exec(text);
  if (ms === null || !badge || !date || !text.includes(`Ski Brule Snow & Weather Update | ${date[1]} `)) return null;
  const unit = badge[2].toLowerCase() === "hour" ? 3_600_000 : 60_000;
  // Badge text rounds to the nearest whole minute/hour (e.g. 7h55m → 8).
  const age = fetchedAt.getTime() - ms;
  if (age < 0 || Math.round(age / unit) !== +badge[1]) return null;
  const [, , month, list, year] = date;
  const days = list.split(/, | & /);
  if (days.some((day, i) => +day !== +days[0] + i || !localReportTime(`${month} ${day}, ${year} at 12:00 PM`, CENTRAL))) return null;
  if (!days.some((day) => centralDate.format(ms) === `${month} ${day}, ${year}`)) return null;
  const summary = /\bNew Snow (.{1,30}?) Base Depth\b/i.exec(text);
  const base = /\bSnowbase (.{1,30}?) Weather\b/i.exec(text);
  return base && summary && base[1] === summary[1] ? depth(base[1], new Date(ms).toISOString()) : null;
};

const boyne: BoyneConfig[] = [
  {
    slug: "boyne-mountain", url: "https://www.boynemountain.com/mountain-report",
    feedUrl: "https://www.boynemountain.com/api/reportpal?resortName=bm&useReportPal=true",
    resortName: "Boyne Mountain", location: "Boyne Mountain", label: "Base",
  },
  {
    slug: "the-highlands", url: "https://www.highlandsharborsprings.com/mountain-report",
    feedUrl: "https://www.highlandsharborsprings.com/api/reportpal?resortName=th&useReportPal=true",
    resortName: "Boyne Highlands", location: "Boyne Highlands", label: "Base",
  },
];

export const midwestSources: DepthSource[] = [
  ...boyne.map((cfg) => ({
    slug: cfg.slug, url: cfg.url, feedUrl: cfg.feedUrl, parse: (body: string) => parseBoyne(body, cfg),
  })),
  page("cascade-mountain", "https://www.cascademountain.com/snow-report/", /Snow Report.*Cascade Mountain$/i, cascade),
  page("crystal-mountain-michigan", "https://www.crystalmountain.com/ski/cams-conditions/mountain-report", /^Mountain Report \| Crystal Mountain Michigan$/i, crystal),
  page("devils-head", "https://www.devilsheadresort.com/ski-resort-mountain-sauk-merrimac-wi-wisconsin/snow-report/", /^Snow Report \| Devil['’]s Head Resort$/i, devilsHead),
  page("granite-peak", "https://www.skigranitepeak.com/mountain-info/snow-weather", /^Snow & Weather \| Granite Peak$/i, granite),
  page("lutsen", "https://www.lutsen.com/mountain-info/snow-weather", /^Snow & Weather \| Lutsen Mountains$/i, granite),
  page("snowriver", "https://www.snowriver.com/mountain-info/snow-weather", /^Snow & Weather \| Snowriver Mountain Resort$/i, granite),
  page("schuss-mountain", "https://www.shantycreek.com/ski/conditions-cams/", /^Ski Conditions, Snow Reports.*Shanty Creek Resort$/i, schuss),
  page("ski-brule", "https://skibrule.com/brule-mountain/snow-conditions/", /^Ski Brule Snow Report.*Michigan$/i, brule),
  page("welch-village", "https://www.welchvillage.com/snow-report/", /^Snow Report and Open Runs \| Welch Village$/i, welch),
];
