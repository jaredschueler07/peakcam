import { localReportTime, parseRange, reportText } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_BODY_CHARS = 2_000_000, DAY_MS = 86_400_000;
const PACIFIC_TZ = "America/Los_Angeles", MOUNTAIN_TZ = "America/Denver";
const TZ_OPT = "((?:AK|H|P|M|C|E)[SD]T|UTC|GMT)";
const DATE_RE = "([A-Za-z]+\\.?\\s+\\d{1,2},\\s+\\d{4})";
const SINGLE_IN_RE = /^(\d+)\s*(?:inches|inch|in\.?|["″])$/i;
const UNIT_END_RE = /(?:inches|inch|in\.?|["″])$/i;
const NOISE_RE = /<!--[\s\S]*?(?:-->|$)|<(script|style|noscript|template)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const HEAD_RE = /<head\b[^>]*>([\s\S]*?)<\/head>/gi;

const isBounded = (body: unknown): body is string => typeof body === "string" && body.length > 0 && body.length <= MAX_BODY_CHARS;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function attr(attrs: string, name: string): string | null {
  const m = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, "i").exec(attrs);
  return m ? (m[1] ?? m[2] ?? m[3] ?? "") : null;
}

function readPageText(body: string, hosts: readonly string[], path: string, titleRe: RegExp): string | null {
  if (!isBounded(body)) return null;
  const clean = body.replace(NOISE_RE, " ");
  const heads = [...clean.matchAll(HEAD_RE)];
  if (heads.length !== 1) return null;
  const head = heads[0][1];
  const norm = new Set<string>();
  let canonCount = 0;
  const rel = head.matchAll(/<link\b([^>]*)>/gi);
  for (const m of rel) {
    if (!attr(m[1], "rel")?.toLowerCase().split(/\s+/).includes("canonical")) continue;
    canonCount++;
    const href = attr(m[1], "href") ?? "";
    let u: URL | null = null;
    if (!href.includes("<")) try { u = new URL(href); } catch {}
    const host = u?.hostname.toLowerCase() ?? "", p = u?.pathname.replace(/\/+$/, "") || "/";
    if (!u || u.protocol !== "https:" || !hosts.includes(host) || p !== path) return null;
    norm.add(`${host}${p}`);
  }
  if (canonCount > 0 && norm.size !== 1) return null;
  const titles = [...head.matchAll(/<title\b[^>]*>([\s\S]*?)<\/title>/gi)];
  if (titles.length > 1) return null;
  const titleText = titles.length === 1 ? reportText(titles[0][1]) : "";
  if ((titleText && !titleRe.test(titleText)) || (!canonCount && !titleText)) return null;
  return reportText(clean.replace(HEAD_RE, " "));
}

function parseSingleIn(raw: string): number | null {
  const m = SINGLE_IN_RE.exec(raw.trim());
  const n = m ? Number(m[1]) : 0;
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
}

function parseDepthIn(raw: string): { minIn: number; maxIn: number } | null {
  const clean = raw.trim();
  if (!UNIT_END_RE.test(clean)) return null;
  const range = parseRange(clean) ?? parseRange(clean.replace(/^(\d+)\s+to\s+(?=\d)/i, "$1-"));
  if (range) return range;
  const single = parseSingleIn(clean);
  return single === null ? null : { minIn: single, maxIn: single };
}

// DOR reports have multiple measuring locations per resort. A pinned
// location and local time zone prevent accidental cross-resort substitution.
function dorSource(slug: string, domain: string, reportPath: string, primary: string, zone: string): DepthSource {
  return {
    slug, url: `https://www.${domain}/${reportPath}`,
    feedUrl: `https://api.${domain}/api/v1/dor/drupal/snow-reports?sort=date&direction=desc`,
    parse: body => parseDor(body, primary, zone, domain),
  };
}

function parseDor(body: string, primary: string, zone: string, domain: string): ParsedDepth | null {
  if (!isBounded(body)) return null;
  let data: unknown;
  try { data = JSON.parse(body); } catch { return null; }
  if (!Array.isArray(data) || !data.length) return null;
  const rows: Array<{ row: Record<string, unknown>; observedAt: string; ms: number; d: string; t: string }> = [];
  for (const item of data) {
    if (!isObj(item) || !isObj(item.location)) continue;
    const uuid = typeof item.location.uuid === "string" ? item.location.uuid.trim().toLowerCase() : "";
    const locName = typeof item.location.name === "string" ? item.location.name.trim().toLowerCase() : "";
    if (uuid === primary && locName !== "primary") return null;
    if (uuid !== primary || locName !== "primary") continue;
    const dm = typeof item.date === "string" ? /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})$/.exec(item.date.trim()) : null;
    const observedAt = dm ? localReportTime(`${dm[1]} ${dm[2]}`, zone) : null;
    if (!dm || !observedAt) return null;
    rows.push({ row: item, observedAt, ms: Date.parse(observedAt), d: dm[1], t: dm[2] });
  }
  if (!rows.length) return null;
  const latestMs = Math.max(...rows.map((r) => r.ms));
  const latest = rows.filter((r) => r.ms === latestMs);
  let depth: number | null = null;
  for (const { row, ms, d, t } of latest) {
    if (typeof row.name === "string") {
      if (/\b(?:nordic|summit)\b/i.test(row.name)) return null;
      const nm = /(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}:\d{2}))?/.exec(row.name);
      if (nm && (nm[1] !== d || (nm[2] && nm[2] !== t))) return null;
    }
    if (isObj(row.author) && typeof row.author.image === "string" && row.author.image.trim()) {
      let u: URL | null = null;
      try { u = new URL(row.author.image.trim()); } catch {}
      const h = u?.hostname.toLowerCase() ?? "";
      if (!u || u.protocol !== "https:" || (h !== domain && !h.endsWith("." + domain))) return null;
    }
    if (row.created != null && (typeof row.created !== "number" || !Number.isFinite(row.created) || row.created <= 0 || Math.abs(row.created * 1000 - ms) > DAY_MS)) return null;
    if (typeof row.unit_of_measurement !== "string" || row.unit_of_measurement.trim().toLowerCase() !== "in") return null;
    if (typeof row.base_depth !== "number" || !Number.isFinite(row.base_depth) || row.base_depth <= 0) return null;
    if (depth !== null && depth !== row.base_depth) return null;
    depth = row.base_depth;
  }
  return depth === null ? null : { minIn: depth, maxIn: depth, observedAt: latest[0].observedAt, label: "Base (Alpine)" };
}

function parseMtBaker(body: string): ParsedDepth | null {
  const text = readPageText(body, ["mtbaker.us", "www.mtbaker.us"], "/snow-report", /\bmt\.?\s*baker\b/i);
  if (!text || (text.match(/\bLast\s+Updated\b/gi)?.length ?? 0) !== 1 || (text.match(/\bSNOWBASE\b/gi)?.length ?? 0) !== 1) return null;
  const tm = new RegExp(`\\bSnow\\s+Report\\s+${DATE_RE}\\s+Last\\s+Updated\\s+(\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)(?:\\s+${TZ_OPT})?)(?=\\s|$)`, "i").exec(text);
  const observedAt = tm ? localReportTime(`${tm[1]} ${tm[2]}`, PACIFIC_TZ) : null;
  const sec = observedAt ? /\bSNOWBASE\s+HEATHER\s+MEADOWS\s+(.{1,80}?)\s+PAN\s+DOME\b/i.exec(text) : null;
  const m = sec ? /^(\d+)\s*(?:inches|inch|in\.?|["″])(?:\s+(\d+(?:\.\d+)?)\s*cm\.?)?(?:\s+(?:\d+(?:\.\d+)?\s*(?:["″]|in\.?|inches?|cm\.?)|closed|[-–—]))*\s*$/i.exec(sec[1]) : null;
  const hmIn = m ? Number(m[1]) : 0;
  if (!m || !Number.isSafeInteger(hmIn) || hmIn < 1) return null;
  if (m[2] !== undefined && (!(Number(m[2]) > 0) || Math.abs(Number(m[2]) / 2.54 - hmIn) > 1.0)) return null;
  return { minIn: hmIn, maxIn: hmIn, observedAt: observedAt!, label: "Heather Meadows" };
}

function parseWolfCreek(body: string): ParsedDepth | null {
  const text = readPageText(body, ["wolfcreekski.com", "www.wolfcreekski.com"], "/wcs-snow-report", /\bwolf\s+creek\b/i);
  if (!text || (text.match(/\bUpdated:/gi)?.length ?? 0) !== 1 || (text.match(/\bMidway\s+Snow\s+Depth\b/gi)?.length ?? 0) !== 1) return null;
  const tm = new RegExp(`\\bUpdated:\\s*${DATE_RE}\\s*[-–—]\\s*(\\d{1,2}):(\\d{2})(?::(\\d{2}))?(?:\\s*(am|pm|a\\.m\\.|p\\.m\\.))?(?:\\s+${TZ_OPT})?(?=\\s|$)`, "i").exec(text);
  if (!tm) return null;
  const [, date, rawH, min, sec, mer, tz] = tm;
  const h = Number(rawH);
  if (!mer && (!Number.isInteger(h) || h < 0 || h > 23)) return null;
  const clock = mer ? `${date} ${rawH}:${min}${sec ? `:${sec}` : ""} ${mer}` : `${date} ${h % 12 || 12}:${min}${sec ? `:${sec}` : ""} ${h >= 12 ? "PM" : "AM"}`;
  const observedAt = localReportTime(`${clock}${tz ? ` ${tz.toUpperCase()}` : ""}`, MOUNTAIN_TZ);
  const row = observedAt ? /\bMidway\s+Snow\s+Depth\s+(.{1,24}?)\s+Latest\s+Storm\b/i.exec(text) : null;
  const midwayIn = row ? parseSingleIn(row[1]) : null;
  return midwayIn === null ? null : { minIn: midwayIn, maxIn: midwayIn, observedAt: observedAt!, label: "Midway" };
}

function parseMtRose(body: string): ParsedDepth | null {
  const text = readPageText(body, ["skirose.com", "www.skirose.com"], "/snow-report", /\bmt\.?\s*rose\b/i);
  if (!text || (text.match(/\bLast\s+Update(?:d)?:/gi)?.length ?? 0) !== 1) return null;
  const tm = new RegExp(`\\bLast\\s+Update(?:d)?:\\s*(${DATE_RE}\\s+\\d{1,2}:\\d{2}(?::\\d{2})?\\s*(?:am|pm|a\\.m\\.|p\\.m\\.)(?:\\s+${TZ_OPT})?)\\s+Conditions\\b`, "i").exec(text);
  const observedAt = tm ? localReportTime(tm[1], PACIFIC_TZ) : null;
  const conds = observedAt ? [...text.matchAll(/\bConditions\b(.{0,300}?)\bBase\s+Depth\b/gi)] : [];
  if (conds.length !== 1 || conds[0].index !== tm!.index + tm![0].length - 10) return null;
  const end = conds[0].index + conds[0][0].length;
  if (/\bBase\s+Depth\b/i.test(text.slice(end, end + 120))) return null;
  const val = /\bStorm\s+Total\s+(.{1,30}?)\s*$/i.exec(conds[0][1]);
  const range = val ? parseDepthIn(val[1]) : null;
  return range ? { ...range, observedAt: observedAt!, label: "Base" } : null;
}

export const westSources: DepthSource[] = [
  dorSource("mt-bachelor", "mtbachelor.com", "the-mountain/mountain-report/", "d23b232c-529b-4408-9a10-602ab79c548a", PACIFIC_TZ),
  dorSource("boreal", "rideboreal.com", "explore/status-conditions/recent-snowfall/", "c39dce9e-f885-46fd-b905-48afe0c34308", PACIFIC_TZ),
  dorSource("snowbird", "snowbird.com", "the-mountain/mountain-report/current-conditions-weather/", "6aecc5ce-a27a-4ff6-9780-8a2f6d9dc9d0", MOUNTAIN_TZ),
  dorSource("copper-mountain", "coppercolorado.com", "the-mountain/conditions-weather/snow-report/", "790d9d98-8f25-4ed7-a231-408e4a0eeeff", MOUNTAIN_TZ),
  dorSource("eldora", "eldora.com", "the-mountain/current-conditions/snow-report-weather/", "4e83fa50-f14e-4235-b3a4-9684034f43be", MOUNTAIN_TZ),
  { slug: "mt-baker", url: "https://www.mtbaker.us/snow-report/", parse: parseMtBaker },
  { slug: "wolf-creek", url: "https://wolfcreekski.com/wcs-snow-report/", parse: parseWolfCreek },
  { slug: "mt-rose", url: "https://skirose.com/snow-report/", parse: parseMtRose },
];
