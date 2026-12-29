import { localReportTime, parseRange, reportText } from "./parse";
import { MAX_BODY, reportBody } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const ET = "America/New_York";
const WINDHAM_URL = "https://www.windhammountainclub.com/mountain-report/";
const BRETTON_URL = "https://www.brettonwoods.com/snow-trail-report/";
const STRICT_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?([+-])(\d{2}):(\d{2})$/;
const LOCAL_ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?$/;
const WINDHAM_TIME_RE = /^Updated\s+[A-Za-z]+\s+\d{1,2},\s+\d{4}\s+-\s+\d{1,2}:\d{2}\s+[AP]M\s+E[SD]T$/i;
const BRETTON_TIME_RE = /^Updated:\s*(\d{1,2})\/(\d{1,2})\s+at\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)$/i;
const INCH_UNIT_RE = /(?:["″]|inches|inch|in\.?)$/i;
const SINGLE_IN_RE = /^(\d+)\s*(?:["″]|inches|inch|in\.?)$/i;

const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const asObj = (v: unknown): Record<string, unknown> | null =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const posInt = (v: unknown): v is number => typeof v === "number" && Number.isSafeInteger(v) && v >= 1;
const pad2 = (n: number) => String(n).padStart(2, "0");
const hasClass = (attrs: string, cls: string) => {
  const m = /\sclass=(["'])([^"']*)\1/i.exec(attrs);
  return !!m && !!m[2] && m[2].split(/\s+/).includes(cls);
};
const parseJson = (body: string): Record<string, unknown> | null => {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  try { return asObj(JSON.parse(body)); } catch { return null; }
};
const pByClass = (scope: string, cls: string, count: number) => {
  const tags = [...scope.matchAll(/<p\b([^<>]*)>/gi)].filter((m) => hasClass(m[1], cls));
  const full = [...scope.matchAll(/<p\b([^<>]*)>([^<>]+)<\/p>/gi)].filter((m) => hasClass(m[1], cls));
  return tags.length === count && full.length === count ? full : null;
};
function labeledValue(scope: string, tag: "p" | "div", labelCls: string, label: string, valCls: string): string | null {
  const hits = [...scope.matchAll(new RegExp(`<${tag}\\b([^<>]*)>([^<>]+)</${tag}>`, "gi"))]
    .filter((m) => hasClass(m[1], labelCls) && reportText(m[2]) === label);
  const hit = hits[0];
  if (hits.length !== 1 || !hit) return null;
  const next = new RegExp(`^\\s*<${tag}\\b([^<>]*)>([^<>]+)</${tag}>`, "i").exec(scope.slice(hit.index + hit[0].length));
  return next && hasClass(next[1], valCls) ? reportText(next[2]) : null;
}
function normalizeStrictIsoTimestamp(raw: string): string | null {
  const m = STRICT_ISO_RE.exec(raw);
  if (!m) return null;
  const [, yr, mo, da, hr, mi, sc, frac, sign, oh, om] = m;
  const off = `${sign}${oh}:${om}`;
  const tz = off === "-05:00" ? "EST" : off === "-04:00" ? "EDT" : null;
  const local = tz ? localReportTime(`${yr}-${mo}-${da}T${hr}:${mi}:${sc} ${tz}`, ET) : null;
  return local ? new Date(Date.parse(local) + (frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0)).toISOString() : null;
}
function parseLocalDateOnly(raw: string): string | null {
  const m = LOCAL_ISO_RE.exec(raw);
  if (!m) return null;
  const [, yr, mo, da, hr, mi, sc] = m;
  const [y, mon, d, h, min, s] = [+yr, +mo, +da, +hr, +mi, +sc];
  if (mon < 1 || mon > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59) return null;
  const dt = new Date(0);
  dt.setUTCFullYear(y, mon - 1, d);
  dt.setUTCHours(0, 0, 0, 0);
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mon - 1 && dt.getUTCDate() === d
    ? localReportTime(`${yr}-${mo}-${da} 00:00`, ET) : null;
}
function etDateParts(date?: Date): { y: number; m: number; d: number } | null {
  if (!(date instanceof Date) || !Number.isFinite(date.getTime())) return null;
  const p: Record<string, string> = {};
  for (const part of new Intl.DateTimeFormat("en-US", {
    timeZone: ET, year: "numeric", month: "2-digit", day: "2-digit",
  }).formatToParts(date)) p[part.type] = part.value;
  return { y: +p.year, m: +p.month, d: +p.day };
}
function parseWindham(html: string): ParsedDepth | null {
  const body = reportBody(html, WINDHAM_URL, "Snow Report – Windham Mountain Club");
  const updates = body ? pByClass(body, "snow-dashboard__updated", 2) : null;
  if (!body || !updates) return null;
  const t1 = reportText(updates[0][2]);
  if (t1 !== reportText(updates[1][2]) || !WINDHAM_TIME_RE.test(t1)) return null;
  const observedAt = localReportTime(t1.replace(/\s+-\s+/, " "), ET);
  const mid = body.slice(updates[0].index + updates[0][0].length, updates[1].index);
  const raw = labeledValue(mid, "p", "snow-dashboard__card-label", "Base Depth", "snow-dashboard__card-value");
  const onlyVal = raw ? labeledValue(body, "p", "snow-dashboard__card-label", "Base Depth", "snow-dashboard__card-value") : null;
  const depth = onlyVal ? Number(SINGLE_IN_RE.exec(onlyVal)?.[1]) : NaN;
  return observedAt && posInt(depth) ? { minIn: depth, maxIn: depth, observedAt, label: "Base" } : null;
}
function parseBrettonWoods(html: string, fetchedAt?: Date): ParsedDepth | null {
  const et = etDateParts(fetchedAt);
  const body = et ? reportBody(html, BRETTON_URL, "Bretton Woods Snow & Trail Report | Bretton Woods") : null;
  if (!et || !body) return null;
  const named = [...body.matchAll(/<h[1-6]\b([^<>]*)>/gi)].filter((m) => hasClass(m[1], "trail-reports__tab-heading")).map((m) => {
    const tag = m[0].slice(1, 3).toLowerCase(), closeRe = new RegExp(`</${tag}\\s*>`, "gi");
    closeRe.lastIndex = m.index + m[0].length;
    const close = closeRe.exec(body);
    return { tag, index: m.index, end: close ? close.index + close[0].length : -1, text: close ? reportText(body.slice(m.index + m[0].length, close.index)) : "" };
  });
  const alpines = named.filter((t) => t.tag === "h2" && t.text === "Alpine Conditions"), alpine = alpines[0];
  if (alpines.length !== 1 || !alpine || alpine.end < 0) return null;
  const next = named[named.indexOf(alpine) + 1];
  const section = body.slice(alpine.end, next ? next.index : body.length);
  const updates = pByClass(section, "trail-reports__updated", 1);
  const tm = updates ? BRETTON_TIME_RE.exec(reportText(updates[0][2])) : null;
  if (!tm || +tm[1] !== et.m || +tm[2] !== et.d || +tm[3] < 1 || +tm[3] > 12) return null;
  const h24 = (+tm[3] % 12) + (tm[5].toLowerCase() === "pm" ? 12 : 0);
  const observedAt = localReportTime(`${et.y}-${pad2(et.m)}-${pad2(et.d)} ${pad2(h24)}:${tm[4] ?? "00"}`, ET);
  const raw = labeledValue(section, "div", "trail-reports__info-item-heading", "Base Depth:", "trail-reports__info-item-value");
  const range = observedAt && raw && INCH_UNIT_RE.test(raw) ? parseRange(raw) : null;
  return range && observedAt ? { ...range, observedAt, label: "Base" } : null;
}
function parseSaddleback(body: string): ParsedDepth | null {
  const data = asObj(own(parseJson(body) ?? {}, "data"));
  const lifts = data ? asObj(own(data, "lifts")) : null;
  const cup = lifts ? asObj(own(lifts, "cupsuptic")) : null;
  const snow = data ? asObj(own(data, "snow")) : null;
  const depth = snow ? asObj(own(snow, "snowTotalDepth")) : null;
  if (!cup || own(cup, "id") !== "10349" || own(cup, "name") !== "Cupsuptic") return null;
  if (!snow || own(snow, "id") !== "887" || own(snow, "altitudeLevel") !== "LOW" || !depth) return null;
  const val = own(depth, "value"), rawTime = own(snow, "lastModified");
  if (own(depth, "unit") !== "INCH" || !posInt(val) || typeof rawTime !== "string") return null;
  const observedAt = normalizeStrictIsoTimestamp(rawTime);
  return observedAt ? { minIn: val, maxIn: val, observedAt, label: "Lower mountain" } : null;
}
function parseJiminyPeak(body: string): ParsedDepth | null {
  const json = parseJson(body), lifts = json ? own(json, "Lifts") : null, report = json ? asObj(own(json, "Report")) : null;
  if (!Array.isArray(lifts) || !report || own(report, "ResortStatus") !== "Open") return null;
  const hasOnce = (name: string) => lifts.filter((l) => { const o = asObj(l); return !!o && own(o, "Name") === name; }).length === 1;
  const minIn = own(report, "DepthMin"), maxIn = own(report, "DepthMax"), updatedOn = own(report, "UpdatedOn");
  if (!hasOnce("Berkshire Express") || !hasOnce("Cricket Triple") || !posInt(minIn) || !posInt(maxIn) || maxIn < minIn || typeof updatedOn !== "string") return null;
  const observedAt = parseLocalDateOnly(updatedOn);
  return observedAt ? { minIn, maxIn, observedAt, label: "Base (date only)" } : null;
}
export const northeastReportSources: DepthSource[] = [
  { slug: "windham", url: WINDHAM_URL, parse: parseWindham },
  { slug: "bretton-woods", url: BRETTON_URL, parse: parseBrettonWoods },
  { slug: "saddleback", url: "https://www.saddlebackmaine.com/mountain-report/", feedUrl: "https://saddlebackapi.netlify.app/.netlify/functions/getAll", parse: parseSaddleback },
  { slug: "jiminy-peak", url: "https://www.jiminypeak.com/The-Mountain/Mountain-Information/Snow-Report/", feedUrl: "https://api.jiminypeak.com/api/SnowReport", parse: parseJiminyPeak },
];
