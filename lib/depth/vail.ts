import { localReportTime } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

type Zone = "America/Los_Angeles" | "America/Denver" | "America/New_York";
type Obj = Record<string, unknown>;
type Site = readonly [slug: string, url: string, id: number, zone: Zone, label?: string, settingsId?: string];

const MAX_BODY = 2_000_000;
const MAX_LINE = 16_384;
const JS_TYPES = new Set(["", "module", "text/javascript", "application/javascript"]);
const CLOSED_RE = /^(?:closed\b|off[- ]?season\b|summer\b|no\s+report\b|not\s+(?:available|reported)\b|n\/a\b|none\b|unknown\b|tbd\b|--?$)/i;
const SCRIPT_OPEN_RE = /<script\b([^<>]*)>/gi;
const SCRIPT_CLOSE_RE = /<\/script\s*>/gi;
const SRC_RE = /(?:^|\s)src\s*=/i;
const TYPE_RE = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const LINK_RE = /<link\b([^>]{0,2048})>/gi;
const META_RE = /<meta\b([^>]{0,2048})>/gi;
const REL_RE = /(?:^|\s)rel\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const HREF_RE = /(?:^|\s)href\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const PROP_RE = /(?:^|\s)property\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const CONTENT_RE = /(?:^|\s)content\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const TZ_RE = /data-time-zone\s*=\s*["']([^"']+)["']/gi;
const ANY_ASSIGN_RE = /^[ \t]*FR\.(snowReportSettings|snowReportData)[ \t]*=(?!=)/;
const ASSIGN_RE = /^[ \t]*FR\.(snowReportSettings|snowReportData)[ \t]*=[ \t]*(\{.*\});[ \t]*$/;

const SITES: readonly Site[] = [
  ["heavenly", "https://www.skiheavenly.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 50, "America/Los_Angeles"],
  ["breckenridge", "https://www.breckenridge.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 4, "America/Denver"],
  ["stowe", "https://www.stowe.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 85, "America/New_York"],
  ["vail", "https://www.vail.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 1, "America/Denver", "Mid-Vail"],
  ["northstar", "https://www.northstarcalifornia.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 51, "America/Los_Angeles"],
  ["hunter", "https://www.huntermtn.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 73, "America/New_York"],
  ["park-city", "https://www.parkcitymountain.com/the-mountain/mountain-conditions/weather-report.aspx", 53, "America/Denver"],
  ["beaver-creek", "https://www.beavercreek.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 2, "America/Denver"],
  ["wildcat", "https://www.skiwildcat.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 44, "America/New_York", "Base", "64e2dfee-a780-489b-997a-a19e38e78e76"],
  ["stevens-pass", "https://www.stevenspass.com/the-mountain/mountain-conditions/weather-report.aspx", 44, "America/Los_Angeles", "Base", "49252b4c-b641-4cfe-bcd1-ee12f69442ea"],
  ["mt-brighton", "https://www.mtbrighton.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 0, "America/New_York", "Base", "b329050f-c77a-4899-8a23-3e0cc248c470"],
  ["mount-snow", "https://www.mountsnow.com/the-mountain/mountain-conditions/weather-report.aspx", 0, "America/New_York", "Base", "1569ab12-532d-4d3c-856e-a5d5ffa99047"],
  ["mount-sunapee", "https://www.mountsunapee.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 87, "America/New_York"],
  ["keystone", "https://www.keystoneresort.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 3, "America/Denver"],
  ["crested-butte", "https://www.skicb.com/the-mountain/mountain-conditions/weather-report.aspx", 15, "America/Denver"],
  ["kirkwood", "https://www.kirkwood.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 52, "America/Los_Angeles"],
  ["whistler-blackcomb", "https://www.whistlerblackcomb.com/the-mountain/mountain-conditions/snow-and-weather-report.aspx", 80, "America/Los_Angeles"],
];

const has = (o: Obj, k: string) => Object.hasOwn(o, k);
const isObj = (v: unknown): v is Obj => typeof v === "object" && v !== null && !Array.isArray(v);
const attr = (tag: string, re: RegExp) => re.exec(tag)?.slice(1).find((x) => x !== undefined) ?? "";

function matchUrl(raw: string, expected: URL): boolean {
  try {
    const u = new URL(raw.trim().replaceAll("&amp;", "&"));
    const norm = (s: string, r: RegExp, rep: string) => s.toLowerCase().replace(r, rep);
    return u.protocol === "https:" && !u.username && !u.password && norm(u.hostname, /^www\./, "") === norm(expected.hostname, /^www\./, "") && norm(u.pathname, /(.)\/$/, "$1") === norm(expected.pathname, /(.)\/$/, "$1");
  } catch { return false; }
}

function parseNum(v: unknown, whole: boolean): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" && (whole ? /^\d+$/ : /^\d+(?:\.\d+)?$/).test(v.trim()) ? Number(v.trim()) : NaN;
  return whole ? (Number.isSafeInteger(n) && n > 0 ? n : null) : (Number.isFinite(n) && n >= 0 ? n : null);
}

function extractFr(html: string): { snowReportSettings: Obj; snowReportData: Obj } | null {
  const out: { snowReportSettings?: Obj; snowReportData?: Obj } = {};
  SCRIPT_OPEN_RE.lastIndex = 0;
  for (;;) {
    const open = SCRIPT_OPEN_RE.exec(html);
    if (!open) break;
    SCRIPT_CLOSE_RE.lastIndex = SCRIPT_OPEN_RE.lastIndex;
    const close = SCRIPT_CLOSE_RE.exec(html);
    if (!close) break;
    const attrs = open[1];
    const body = html.slice(SCRIPT_OPEN_RE.lastIndex, close.index);
    SCRIPT_OPEN_RE.lastIndex = SCRIPT_CLOSE_RE.lastIndex;
    const type = attr(attrs, TYPE_RE).split(";", 1)[0].trim().toLowerCase();
    if (SRC_RE.test(attrs) || !JS_TYPES.has(type)) continue;
    for (const line of body.split(/\r?\n/)) {
      if (!ANY_ASSIGN_RE.test(line)) continue;
      const hit = line.length <= MAX_LINE ? ASSIGN_RE.exec(line) : null;
      if (!hit || out[hit[1] as "snowReportSettings" | "snowReportData"] !== undefined) return null;
      try {
        const parsed: unknown = JSON.parse(hit[2]);
        if (!isObj(parsed)) return null;
        out[hit[1] as "snowReportSettings" | "snowReportData"] = parsed;
      } catch { return null; }
    }
  }
  return out.snowReportSettings && out.snowReportData ? { snowReportSettings: out.snowReportSettings, snowReportData: out.snowReportData } : null;
}

function createParser([slug, url, id, zone, label = "Base", settingsId]: Site): (body: string) => ParsedDepth | null {
  const expected = new URL(url);
  return (body) => {
    if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
    const html = body.replace(/<!--[\s\S]*?(?:-->|$)/g, "");
    for (const m of html.matchAll(LINK_RE)) if (attr(m[1], REL_RE).toLowerCase().split(/\s+/).includes("canonical") && !matchUrl(attr(m[1], HREF_RE), expected)) return null;
    for (const m of html.matchAll(META_RE)) if (attr(m[1], PROP_RE).trim().toLowerCase() === "og:url" && !matchUrl(attr(m[1], CONTENT_RE), expected)) return null;
    for (const m of html.matchAll(TZ_RE)) if (m[1].trim() !== zone) return null;
    const fr = extractFr(html);
    if (!fr) return null;
    const { snowReportSettings: s, snowReportData: d } = fr;
    if (!has(s, "SnowAndWebcamResortId") || s.SnowAndWebcamResortId !== id) return null;
    // Some resorts share numeric IDs (including Wildcat and Stevens Pass).
    if ((id === 0 && !settingsId) || (settingsId && (!has(s, "Id") || s.Id !== settingsId))) return null;
    if (!has(s, "HideSnowReport") || s.HideSnowReport !== false || !has(s, "BaseDepth") || s.BaseDepth !== true) return null;
    if (has(d, "OverallSnowConditions") && d.OverallSnowConditions != null && (typeof d.OverallSnowConditions !== "string" || CLOSED_RE.test(d.OverallSnowConditions.trim()))) return null;
    if (!has(d, "BaseDepth") || !isObj(d.BaseDepth) || !has(d.BaseDepth, "Inches")) return null;
    const depth = parseNum(d.BaseDepth.Inches, true);
    if (depth === null) return null;
    if (slug === "whistler-blackcomb") {
      // Whistler reports whole cm first and truncates its displayed inches (210 cm → 82 in).
      const cm = has(d.BaseDepth, "Centimeters") ? parseNum(d.BaseDepth.Centimeters, true) : null;
      if (cm === null || Math.floor(cm / 2.54) !== depth) return null;
    } else if (has(d.BaseDepth, "Centimeters") && d.BaseDepth.Centimeters != null && d.BaseDepth.Centimeters !== "") {
      const cm = parseNum(d.BaseDepth.Centimeters, false);
      if (cm === null || Math.abs(cm - depth * 2.54) > 1.5) return null;
    }
    const observedAt = has(d, "LastUpdatedText") && typeof d.LastUpdatedText === "string" ? localReportTime(d.LastUpdatedText, zone) : null;
    return observedAt ? { minIn: depth, maxIn: depth, observedAt, label } : null;
  };
}

export const vailSources: DepthSource[] = SITES.map((site) => ({ slug: site[0], url: site[1], parse: createParser(site) }));
