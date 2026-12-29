import { localReportTime } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_BODY = 2_000_000;
const DENVER_TZ = "America/Denver";
const ALTA_TITLE = "<title>Weather and Snow Report</title>";
const ALTA_TIME_RE = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/;
const ALTA_DEPTH_RE = /^[1-9]\d*(?:\.0+)?$/;
const ALTA_ASSIGN_RE = /\bwindow\.Alta\s*=(?!=)/;
const ALTA_PREFIX_RE = /^window\.Alta\s*=\s*/;
const SRC_ATTR_RE = /(?:^|\s)src\s*=/i;
const INT_STR_RE = /^[1-9]\d*$/;
const ISO_INSTANT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,3}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const JH_LOCAL_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{2}), (\d{1,2}):(\d{2})[ \u00a0\u202f](AM|PM)$/;
const DENVER_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: DENVER_TZ, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
});

const asRec = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
const own = (o: Record<string, unknown>, k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);
const jsonObj = (raw: string): Record<string, unknown> | null => {
  try { return asRec(JSON.parse(raw)); } catch { return null; }
};
const posIntStr = (v: unknown, re: RegExp): number | null => {
  if (typeof v !== "string" || !re.test(v)) return null;
  const n = Number(v);
  return Number.isSafeInteger(n) && n >= 1 ? n : null;
};

function parseIsoInstant(value: unknown): { ms: number; iso: string } | null {
  if (typeof value !== "string") return null;
  const m = ISO_INSTANT_RE.exec(value);
  if (!m || !m[1] || !m[2] || !m[3] || !m[4] || !m[5] || !m[6] || !m[8]) return null;
  const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], min = +m[5], s = +m[6];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59) return null;
  const dt = new Date(0);
  dt.setUTCFullYear(y, mo - 1, d);
  dt.setUTCHours(h, min, s, m[7] ? +m[7].padEnd(3, "0") : 0);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  let offsetMin = 0;
  if (m[8] !== "Z") {
    const sign = m[9], oh = m[10], om = m[11];
    if (!sign || !oh || !om) return null;
    const offH = +oh, offM = +om;
    if (offM > 59 || offH > (sign === "-" ? 12 : 14) || (offH === 14 && offM > 0) || (sign === "-" && offH === 0 && offM === 0)) return null;
    offsetMin = (sign === "+" ? 1 : -1) * (offH * 60 + offM);
  }
  const ms = dt.getTime() - offsetMin * 60_000;
  return Number.isFinite(ms) ? { ms, iso: new Date(ms).toISOString() } : null;
}

function matchesDenverMinute(ms: number, text: unknown): boolean {
  if (typeof text !== "string") return false;
  const m = JH_LOCAL_RE.exec(text);
  if (!m || !m[1] || !m[2] || !m[3] || !m[4] || !m[5] || !m[6]) return false;
  const mo = +m[1], d = +m[2], y = 2000 + +m[3], h = +m[4], min = +m[5];
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 1 || h > 12 || min > 59) return false;
  const h24 = (h % 12) + (m[6] === "PM" ? 12 : 0);
  const p: Record<string, string> = {};
  for (const part of DENVER_FMT.formatToParts(ms)) p[part.type] = part.value;
  return p.year !== undefined && p.month !== undefined && p.day !== undefined && p.hour !== undefined && p.minute !== undefined &&
    +p.year === y && +p.month === mo && +p.day === d && +p.hour === h24 && +p.minute === min;
}

function extractAltaJson(html: string): Record<string, unknown> | null {
  const tokenRe = /<!--|<script(?=[>\s/])|<title(?=[>\s/])|<\/head(?=[>\s/])|<body(?=[>\s/])/gi;
  const closeScriptRe = /<\/script\s*>/gi;
  let inHead = true, hasTitle = false, altaScript: string | null = null;
  let m: RegExpExecArray | null;
  while ((m = tokenRe.exec(html)) !== null) {
    const tok = m[0].toLowerCase();
    if (tok === "<!--") {
      const end = html.indexOf("-->", m.index + 4);
      if (end === -1) return null;
      tokenRe.lastIndex = end + 3;
    } else if (tok === "<title") {
      if (!inHead) continue;
      if (hasTitle || !html.startsWith(ALTA_TITLE, m.index)) return null;
      hasTitle = true;
      tokenRe.lastIndex = m.index + ALTA_TITLE.length;
    } else if (tok === "<script") {
      const gt = html.indexOf(">", m.index + 7);
      if (gt === -1) return null;
      closeScriptRe.lastIndex = gt + 1;
      const close = closeScriptRe.exec(html);
      if (!close) return null;
      const script = html.slice(gt + 1, close.index);
      if (!SRC_ATTR_RE.test(html.slice(m.index + 7, gt)) && ALTA_ASSIGN_RE.test(script)) {
        if (altaScript !== null) return null;
        altaScript = script;
      }
      tokenRe.lastIndex = close.index + close[0].length;
    } else {
      inHead = false;
    }
  }
  if (!hasTitle || altaScript === null) return null;
  const trimmed = altaScript.trim();
  const prefix = ALTA_PREFIX_RE.exec(trimmed);
  if (!prefix) return null;
  const rest = trimmed.slice(prefix[0].length);
  return jsonObj(rest.endsWith(";") ? rest.slice(0, -1).trimEnd() : rest);
}

function parseAlta(body: string): ParsedDepth | null {
  if (!body || body.length > MAX_BODY) return null;
  const data = extractAltaJson(body);
  const seasonal = data ? asRec(own(data, "seasonal")) : null;
  const conditions = data ? asRec(own(data, "conditions")) : null;
  if (!seasonal || !conditions || own(seasonal, "is_winter") !== true || own(seasonal, "is_summer") !== false) return null;
  const datedAt = own(conditions, "dated_at");
  if (typeof datedAt !== "string" || !ALTA_TIME_RE.test(datedAt)) return null;
  const observedAt = localReportTime(datedAt, DENVER_TZ);
  const depth = posIntStr(own(conditions, "base_depth"), ALTA_DEPTH_RE);
  return observedAt && depth !== null ? { minIn: depth, maxIn: depth, observedAt, label: "Base" } : null;
}

function parseJacksonHole(body: string): ParsedDepth | null {
  if (!body || body.length > MAX_BODY) return null;
  const data = jsonObj(body);
  const rootTime = data ? parseIsoInstant(own(data, "lastModified")) : null;
  const snow = data ? asRec(own(data, "snow")) : null;
  if (!rootTime || !snow || !matchesDenverMinute(rootTime.ms, own(snow, "lastModified"))) return null;
  const mid = asRec(own(snow, "midMountain"));
  const alt = mid ? asRec(own(mid, "altitude")) : null;
  const total = mid ? asRec(own(mid, "totalSnowDepth")) : null;
  if (!mid || !alt || !total || own(mid, "name") !== "Mid-Mountain" ||
      own(alt, "unit") !== "FOOT" || own(alt, "unitSymbol") !== "ft" || own(alt, "value") !== "10,000" ||
      own(total, "unit") !== "INCH" || own(total, "unitSymbol") !== '"') return null;
  const depth = posIntStr(own(total, "value"), INT_STR_RE);
  return depth !== null ? { minIn: depth, maxIn: depth, observedAt: rootTime.iso, label: "Mid-mountain" } : null;
}

function parseMtHoodMeadows(body: string): ParsedDepth | null {
  if (!body || body.length > MAX_BODY) return null;
  const data = jsonObj(body);
  const inner = data ? asRec(own(data, "data")) : null;
  const snow = inner ? asRec(own(inner, "snow")) : null;
  const zones = snow ? own(snow, "snowZones") : undefined;
  if (!snow || own(snow, "id") !== "644" || own(snow, "name") !== "Mt. Hood Meadows" || !Array.isArray(zones)) return null;
  const matches = zones.filter((z) => { const r = asRec(z); return r !== null && own(r, "id") === "892"; });
  const zone = matches.length === 1 ? asRec(matches[0]) : null;
  const depthObj = zone ? asRec(own(zone, "snowTotalDepth")) : null;
  if (!zone || !depthObj || own(zone, "name") !== "Base Area" || own(zone, "altitudeLevel") !== "LOW" ||
      own(depthObj, "unit") !== "CENTIMETER" || own(depthObj, "countryUnit") !== "INCH") return null;
  const cm = own(depthObj, "value"), inches = own(depthObj, "countryValue");
  if (typeof cm !== "number" || !Number.isFinite(cm) || cm <= 0 ||
      typeof inches !== "number" || !Number.isSafeInteger(inches) || inches < 1 ||
      Math.abs(cm / 2.54 - inches) > 0.5) return null;
  const observedAt = parseIsoInstant(own(zone, "lastModified"))?.iso;
  return observedAt ? { minIn: inches, maxIn: inches, observedAt, label: "Base Area" } : null;
}

export const westReportSources: DepthSource[] = [
  { slug: "alta", url: "https://www.alta.com/weather", parse: parseAlta },
  { slug: "jackson-hole", url: "https://www.jacksonhole.com/mountain-report", feedUrl: "https://www.jacksonhole.com/api/all.json", parse: parseJacksonHole },
  { slug: "mt-hood-meadows", url: "https://www.skihood.com/mountain-report", feedUrl: "https://www.skihood.com/api/weather/report?includeResortInfo=true&includeSnowInfo=true", parse: parseMtHoodMeadows },
];
