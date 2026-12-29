import { localReportTime, parseRange, reportText } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_BODY = 1_000_000;
const EAST = "America/New_York";
const MDY_RE = /^(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}):(\d{2})\s*(am|pm)$/i;
const TIME_MDY_RE = /^\d{1,2}:\d{2}\s*(?:am|pm),\s*[a-z]{3,9}\s+\d{1,2},\s*\d{4}$/i;
const ISO_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|([+-])(\d{2}):(\d{2}))$/;
const ATTR_RE = /([a-z_:][\w:.-]*)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;
const TAG_RE = /[a-z][a-z0-9-]*/iy;
const CLOSE_RE = { script: /<\/script[\t\n\f\r >/]/gi, style: /<\/style[\t\n\f\r >/]/gi, title: /<\/title[\t\n\f\r >/]/gi } as const;
type Attrs = Map<string, string>;
const isRec = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const hasCls = (a: Attrs, c: string) => (a.get("class") ?? "").split(/\s+/).includes(c);

function findTagEnd(s: string, from: number): number {
  for (let i = from, q = ""; i < s.length; i++) {
    const ch = s[i];
    if (q) { if (ch === q) q = ""; } else if (ch === '"' || ch === "'") q = ch; else if (ch === ">") return i;
  }
  return -1;
}

function parseAttrs(raw: string): Attrs | null {
  const attrs: Attrs = new Map();
  let pos = 0;
  ATTR_RE.lastIndex = 0;
  for (let m: RegExpExecArray | null; (m = ATTR_RE.exec(raw)); pos = ATTR_RE.lastIndex) {
    if (!m[1] || raw.slice(pos, m.index).trim() !== "" || attrs.has(m[1].toLowerCase())) return null;
    attrs.set(m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? "");
  }
  return raw.slice(pos).trim() === "" ? attrs : null;
}

function nextTag(s: string, from: number, strict: boolean) {
  for (let i = from; ; ) {
    const lt = s.indexOf("<", i);
    if (lt === -1) return strict && s.slice(i).trim() !== "" ? null : ("eof" as const);
    if (strict && s.slice(i, lt).trim() !== "") return null;
    if (s.startsWith("<!--", lt)) { const end = s.indexOf("-->", lt + 4); if (end === -1) return null; i = end + 3; continue; }
    if (s.startsWith("<![CDATA[", lt)) return null;
    if (!strict && (s[lt + 1] === "!" || s[lt + 1] === "?")) { const end = findTagEnd(s, lt + 2); if (end === -1) return null; i = end + 1; continue; }
    const close = s[lt + 1] === "/";
    TAG_RE.lastIndex = lt + (close ? 2 : 1);
    const tm = TAG_RE.exec(s), nameEnd = tm ? TAG_RE.lastIndex : -1;
    if (!tm || !/[\s>/]/.test(s[nameEnd] ?? "")) { if (strict) return null; i = lt + 1; continue; }
    const end = findTagEnd(s, nameEnd);
    return end === -1 ? null : { lt, end, tag: tm[0].toLowerCase(), close, attr: s.slice(nameEnd, end) };
  }
}

function scanHtml(html: string) {
  if (html.length > MAX_BODY) return null;
  const titles: string[] = [], nextScripts: { attrs: Attrs; content: string }[] = [];
  const dls: { attrs: Attrs; inner: string; nested: boolean }[] = [];
  const stack: { attrs: Attrs; start: number; nested: boolean }[] = [];
  let inHead = false;
  for (let i = 0; ; ) {
    const t = nextTag(html, i, false);
    if (t === "eof") return stack.length === 0 ? { titles, nextScripts, dls } : null;
    if (!t) return null;
    if (t.tag === "head") inHead = !t.close;
    if (t.tag === "body") inHead = false;
    if (t.close && t.tag === "dl") {
      if (t.attr.trim() !== "") return null;
      const open = stack.pop();
      if (open) dls.push({ attrs: open.attrs, inner: html.slice(open.start, t.lt), nested: open.nested });
    } else if (!t.close && (t.tag === "script" || t.tag === "style" || t.tag === "title" || t.tag === "dl")) {
      const attrs = t.attr.trimEnd().endsWith("/") ? null : parseAttrs(t.attr);
      if (!attrs) return null;
      if (t.tag === "dl") {
        const parent = stack[stack.length - 1];
        if (parent) parent.nested = true;
        stack.push({ attrs, start: t.end + 1, nested: false });
      } else {
        const re = CLOSE_RE[t.tag]; re.lastIndex = t.end + 1;
        const m = re.exec(html), closeEnd = m ? findTagEnd(html, m.index + 2 + t.tag.length) : -1;
        if (!m || closeEnd === -1) return null;
        const content = html.slice(t.end + 1, m.index);
        // A lift gauge can have its own SVG <title> in the body.
        if (t.tag === "title" && inHead) { if (/[<>]/.test(content)) return null; titles.push(reportText(content)); }
        else if (t.tag === "script" && attrs.get("id") === "__NEXT_DATA__") nextScripts.push({ attrs, content });
        i = closeEnd + 1; continue;
      }
    }
    i = t.end + 1;
  }
}

function parseDlItems(inner: string) {
  const items: { tag: "dt" | "dd"; text: string }[] = [];
  let open: { tag: "dt" | "dd"; start: number } | null = null;
  for (let i = 0; ; ) {
    const t = nextTag(inner, i, !open);
    if (t === "eof") return open ? null : items;
    if (!t || t.tag === "script" || t.tag === "style") return null;
    if (t.tag === "dt" || t.tag === "dd") {
      if (t.close) {
        if (!open || open.tag !== t.tag || t.attr.trim() !== "") return null;
        items.push({ tag: t.tag, text: reportText(inner.slice(open.start, t.lt)) });
        open = null;
      } else {
        if (open || t.attr.trimEnd().endsWith("/")) return null;
        open = { tag: t.tag, start: t.end + 1 };
      }
    }
    i = t.end + 1;
  }
}

function parseInchRange(text: string) {
  if (text.includes("\u201d") && /["″]/.test(text)) return null;
  const norm = text.replaceAll("\u201d", '"').trim();
  return /(?:inches|inch|in\.?|["″])$/i.test(norm) ? parseRange(norm) : null;
}

function parseMdyTime(raw: string): string | null {
  const m = MDY_RE.exec(raw.trim());
  if (!m) return null;
  const [, mm, dd, yyyy, hh, mn, mer] = m;
  if (!mm || !dd || !yyyy || !hh || !mn || !mer) return null;
  const mo = +mm, d = +dd, h = +hh;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h < 1 || h > 12 || +mn > 59) return null;
  const h24 = (h % 12) + (mer.toLowerCase() === "pm" ? 12 : 0);
  return localReportTime(`${yyyy}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")} ${String(h24).padStart(2, "0")}:${mn}`, EAST);
}

const parseTimeFirst = (raw: string) => (TIME_MDY_RE.test(raw.trim()) ? localReportTime(raw, EAST) : null);

function parsePropHtml(body: string, title: string, dateClass: string, parseTime: (raw: string) => string | null): ParsedDepth | null {
  const doc = scanHtml(body);
  if (!doc || doc.titles.length !== 1 || doc.titles[0] !== title) return null;
  // Waterville reuses date-info for operating hours. Only the explicitly
  // marked update is a timestamp. Duplicate updates are still ambiguous.
  const dateDls = doc.dls.filter((dl) => hasCls(dl.attrs, dateClass) &&
    !/^Open:\s/i.test(reportText(dl.inner)));
  const dateItems = dateDls.length === 1 && dateDls[0] && !dateDls[0].nested ? parseDlItems(dateDls[0].inner) : null;
  if (!dateItems || dateItems.length !== 2 || !dateItems[0] || !dateItems[1] || !/^Updated:?$/.test(dateItems[0].text) || dateItems[1].tag !== "dd") return null;
  const observedAt = parseTime(dateItems[1].text);
  if (!observedAt) return null;
  const bases: { minIn: number; maxIn: number }[] = [];
  for (const dl of doc.dls.filter((x) => hasCls(x.attrs, "SnowReport-measure"))) {
    if (hasCls(dl.attrs, "trails-lifts") && !/Base Depth/i.test(reportText(dl.inner))) continue;
    const items = dl.nested ? null : parseDlItems(dl.inner);
    if (!items) return null;
    const dts = items.filter((x) => x.tag === "dt"), dds = items.filter((x) => x.tag === "dd");
    if (!dts.some((x) => x.text === "Base Depth")) continue;
    const depth = items.length === 2 && dts.length === 1 && dds.length === 1 && dds[0] ? parseInchRange(dds[0].text) : null;
    if (!depth) return null;
    bases.push(depth);
  }
  return bases.length === 1 && bases[0] ? { ...bases[0], observedAt, label: "Base" } : null;
}

function parseIsoOffset(v: unknown): string | null {
  const m = typeof v === "string" ? ISO_RE.exec(v) : null;
  if (!m) return null;
  const [, ys, ms, ds, hs, mns, ss, frac, tz, sign, ohs, oms] = m;
  if (!ys || !ms || !ds || !hs || !mns || !ss || !tz || tz === "-00:00") return null;
  const y = +ys, mo = +ms, d = +ds, h = +hs, min = +mns, s = +ss, oh = ohs ? +ohs : 0, om = oms ? +oms : 0;
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || min > 59 || s > 59 || oh > 14 || om > 59 || (oh === 14 && om > 0)) return null;
  const dt = new Date(0); dt.setUTCFullYear(y, mo - 1, d); dt.setUTCHours(h, min, s, frac ? Number(frac.slice(0, 3).padEnd(3, "0")) : 0);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return new Date(dt.getTime() - (tz === "Z" ? 0 : (sign === "+" ? 1 : -1) * (oh * 60 + om) * 60_000)).toISOString();
}

function parseJsonEntry(v: unknown, label: string): ParsedDepth | null {
  if (!isRec(v) || !Array.isArray(v.baseDepth) || v.baseDepth.length !== 1 || !isRec(v.baseDepth[0])) return null;
  const { min, max } = v.baseDepth[0];
  if (typeof min !== "number" || typeof max !== "number" || !Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min < 1 || max < min) return null;
  const observedAt = parseIsoOffset(v.dateUpdated);
  return observedAt ? { minIn: min, maxIn: max, observedAt, label } : null;
}

function parseNextProps(body: string, title: string, page: string) {
  const doc = scanHtml(body);
  const script = doc && doc.titles.length === 1 && doc.titles[0] === title && doc.nextScripts.length === 1 ? doc.nextScripts[0] : undefined;
  if (!script || script.attrs.get("type")?.toLowerCase() !== "application/json" || script.attrs.has("src")) return null;
  let data: unknown;
  try { data = JSON.parse(script.content); } catch { return null; }
  return isRec(data) && data.page === page && isRec(data.props) && isRec(data.props.pageProps) ? data.props.pageProps : null;
}

function parseCannon(body: string): ParsedDepth | null {
  const pp = parseNextProps(body, "Mountain Report - Cannon Mountain", "/print-mountain-report");
  const list = pp && isRec(pp.data) && Array.isArray(pp.data.mountainReportEntries) ? pp.data.mountainReportEntries : null;
  const hits = list ? list.filter((e): e is Record<string, unknown> => isRec(e) && e.uri === "mountain-report") : [];
  return hits.length === 1 ? parseJsonEntry(hits[0], "Average base") : null;
}

function parseBromley(body: string): ParsedDepth | null {
  const pp = parseNextProps(body, "Snow Report - Bromley Mountain Ski Resort", "/[page]");
  const read = (v: unknown) => (isRec(v) && v.title === "Snow Report" && v.url === "https://bromley.com/snow-report" ? parseJsonEntry(v, "Base") : null);
  const report = pp ? read(pp.report) : null, entry = pp && isRec(pp.data) ? read(pp.data.entry) : null;
  return report && entry && report.minIn === entry.minIn && report.maxIn === entry.maxIn && report.observedAt === entry.observedAt ? report : null;
}

export const easternRangeSources: DepthSource[] = [
  { slug: "bolton-valley", url: "https://snow.boltonvalley.com/snow-report/", parse: (b) => parsePropHtml(b, "Bolton Valley - Snow Report", "date-info", parseMdyTime) },
  { slug: "tenney-mountain", url: "https://skitenney.com/snow-report/", feedUrl: "https://skitenney.propapps.io/snow-report/", parse: (b) => parsePropHtml(b, "Tenney Mountain - Snow Report", "update-info", parseTimeFirst) },
  { slug: "waterville-valley", url: "https://www.waterville.com/snow-report-maps", feedUrl: "https://features.waterville.com/propsnow/", parse: (b) => parsePropHtml(b, "Waterville Valley Resort - Snow Report", "date-info", parseTimeFirst) },
  { slug: "cannon", url: "https://www.cannonmt.com/print-mountain-report", parse: parseCannon },
  { slug: "bromley", url: "https://bromley.com/snow-report", parse: parseBromley },
];
