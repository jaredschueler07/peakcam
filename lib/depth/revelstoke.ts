import { metricDepth } from "./canada";
import { localReportTime, reportText } from "./parse";
import { MAX_BODY, only } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const REPORT_URL = "https://www.revelstokemountainresort.com/mountain/conditions/snow-report/";
const FEED_URL = "https://www.revelstokemountainresort.com/internal/printable-avalanche-report/";
const TITLE = "Printable Snow Report | Revelstoke Mountain Resort | British Columbia, Canada";
const LABEL = "Base (report time)";
const HEADERS = ["New Snow (reset at 3pm)", "24h Snow", "7 Day Snow", "Season Total", "Base Depth"] as const;
const HEADER_SET = new Set(HEADERS.map((h) => h.toLowerCase()));
const VOID_TAGS = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param", "source", "track", "wbr"]);
const MAX_HEADER = 1_000;
const MAX_TABLE = 20_000;
const MAX_AVALANCHE = 4_000;
const STAMP_RE = /^([^<>]{1,80}?) - ((?:Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday), (?:January|February|March|April|May|June|July|August|September|October|November|December) (?:[1-9]|[12]\d|3[01]), \d{4} (?:[1-9]|1[0-2]):[0-5]\d(?:am|pm|AM|PM))$/;
const CM_RE = /^(0|[1-9]\d{0,3}) cm$/;
const PLAIN_RE = /^[^<>\0]+$/;
const SPAN_RE = /\s(?:colspan|rowspan)(?=[\s=/>])/i;
const COLSPAN_RE = /\scolspan(?=[\s=/>])/i;
const ROWSPAN_RE = /\srowspan\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi;
const CLASS_ATTR_RE = /\sclass\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'<>`]+))/gi;
const CLOSE_TAG_RE = /^<\/[a-z][a-z0-9]*\s*>$/i;

interface Element { tag: string; open: string; inner: string; }

// The operator nests avalanche data in a cell adjacent to the depth
// heading. Never flatten its rows into the five snow measurements.
function directElements(html: string, allowed: ReadonlySet<string>): Element[] | null {
  const out: Element[] = [];
  const stack: string[] = [];
  const re = /<(\/?)([a-z][a-z0-9]*)\b[^<>]*>/gi;
  let tag = "", open = "", innerStart = 0, cursor = 0;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    if (stack.length === 0 && !/^\s*$/.test(html.slice(cursor, m.index))) return null;
    cursor = m.index + m[0].length;
    const isClose = m[1] === "/";
    const name = (m[2] ?? "").toLowerCase();
    if (isClose && !CLOSE_TAG_RE.test(m[0])) return null;
    if (stack.length === 0) {
      if (isClose || !allowed.has(name) || m[0].endsWith("/>")) return null;
      tag = name; open = m[0]; innerStart = cursor; stack.push(name);
    } else if (isClose) {
      if (stack.pop() !== name) return null;
      if (stack.length === 0) out.push({ tag, open, inner: html.slice(innerStart, m.index) });
    } else if (!VOID_TAGS.has(name) && !m[0].endsWith("/>")) stack.push(name);
  }
  return stack.length === 0 && /^\s*$/.test(html.slice(cursor)) ? out : null;
}

function uniqueClassTag(html: string, tag: string, cls: string): RegExpExecArray | null {
  const re = new RegExp(`<${tag}\\b[^<>]*>`, "gi");
  let found: RegExpExecArray | null = null;
  for (let m = re.exec(html); m; m = re.exec(html)) {
    const classes = [...m[0].matchAll(CLASS_ATTR_RE)].map((c) => c[1] ?? c[2] ?? c[3] ?? "");
    if (!classes.some((v) => v.split(/\s+/).includes(cls))) continue;
    if (found || classes.length !== 1 || classes[0] !== cls || m[0].endsWith("/>")) return null;
    found = m;
  }
  return found;
}

function tableInner(html: string, start: number): string | null {
  const win = html.slice(start, start + MAX_TABLE);
  let depth = 1;
  for (const m of win.matchAll(/<(\/?)table\b[^<>]*>/gi)) {
    if (m[0].endsWith("/>")) return null;
    if (m[1]) {
      if (!CLOSE_TAG_RE.test(m[0])) return null;
      if (--depth === 0) return win.slice(0, m.index);
    } else depth++;
  }
  return null;
}

function isAvalancheCell(cell: Element, rowCount: number): boolean {
  if (cell.tag !== "td" || cell.inner.length > MAX_AVALANCHE || cell.inner.includes("\0") || COLSPAN_RE.test(cell.open)) return false;
  const spans = [...cell.open.matchAll(ROWSPAN_RE)];
  if (spans.length > 1) return false;
  if (spans.length === 1) {
    const raw = spans[0]?.[1] ?? spans[0]?.[2] ?? spans[0]?.[3] ?? "";
    if (!/^[1-9]\d*$/.test(raw) || Number(raw) > rowCount) return false;
  } else if (/\srowspan(?=[\s=/>])/i.test(cell.open)) return false;
  const wrap = directElements(cell.inner, new Set(["div"]));
  const content = wrap?.length === 1 && wrap[0] ? wrap[0].inner : cell.inner;
  const parts = directElements(content, new Set(["h3", "table"]));
  const h3 = parts?.[0];
  const tbl = parts?.[1];
  if (parts?.length !== 2 || h3?.tag !== "h3" || tbl?.tag !== "table") return false;
  if (!PLAIN_RE.test(h3.inner) || reportText(h3.inner) !== "Backcountry Avalanche Ratings") return false;
  const tbodies = directElements(tbl.inner, new Set(["tbody"]));
  const rows = tbodies?.length === 1 && tbodies[0] ? directElements(tbodies[0].inner, new Set(["tr"])) : null;
  return Boolean(rows && rows.length > 0 && rows.length <= 10 && rows.every((r) => (directElements(r.inner, new Set(["th", "td"]))?.length ?? 0) > 0));
}

function parseRevelstoke(html: string): ParsedDepth | null {
  if (typeof html !== "string" || !html || html.length > MAX_BODY || html.includes("\0")) return null;
  const clean = html.replace(/<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, "\0");
  const headOpen = only(clean, /<head\b[^<>]*>/gi);
  const headClose = only(clean, /<\/head\s*>/gi);
  const bodyOpen = only(clean, /<body\b[^<>]*>/gi);
  const bodyClose = only(clean, /<\/body\s*>/gi);
  if (!headOpen || !headClose || !bodyOpen || !bodyClose) return null;
  if (headOpen.index >= headClose.index || headClose.index >= bodyOpen.index || bodyOpen.index >= bodyClose.index) return null;
  const head = clean.slice(headOpen.index + headOpen[0].length, headClose.index);
  const title = only(head, /<title>([^<>]+)<\/title>/gi);
  if (!title || !only(head, /<title\b/gi) || !only(head, /<\/title\s*>/gi) || reportText(title[1] ?? "") !== TITLE) return null;
  const body = clean.slice(bodyOpen.index + bodyOpen[0].length, bodyClose.index);
  const headerOpen = uniqueClassTag(body, "div", "printable-snow-report__header");
  const tableOpen = uniqueClassTag(body, "table", "snow-report-table");
  if (!headerOpen || !tableOpen || !only(body, /<h1\b[^<>]*>/gi)) return null;
  const headerStart = headerOpen.index + headerOpen[0].length;
  const headerClose = /<\/div\s*>/i.exec(body.slice(headerStart, headerStart + MAX_HEADER));
  if (!headerClose || headerStart + headerClose.index + headerClose[0].length > tableOpen.index) return null;
  const headerParts = directElements(body.slice(headerStart, headerStart + headerClose.index), new Set(["h1", "h2"]));
  const h1 = headerParts?.[0];
  const h2 = headerParts?.[1];
  if (headerParts?.length !== 2 || h1?.tag !== "h1" || h2?.tag !== "h2") return null;
  if (h2.open !== '<h2 class="hdr-16">') return null;
  if (!PLAIN_RE.test(h1.inner) || !PLAIN_RE.test(h2.inner) || h2.inner.length > 200 || reportText(h1.inner) !== "Snow Report") return null;
  const stamp = STAMP_RE.exec(reportText(h2.inner));
  if (!stamp?.[1] || !stamp[2] || !/\p{L}/u.test(stamp[1]) || / - /.test(stamp[1])) return null;
  // This is the operator's report time. The stake itself has no clock.
  const observedAt = localReportTime(stamp[2], "America/Vancouver");
  if (!observedAt) return null;
  let outerDepth = 0;
  for (const m of body.slice(0, tableOpen.index).matchAll(/<(\/?)table\b[^<>]*>/gi)) {
    if (!m[0].endsWith("/>")) outerDepth += m[1] ? -1 : 1;
    if (outerDepth < 0) return null;
  }
  const inner = outerDepth === 0 ? tableInner(body, tableOpen.index + tableOpen[0].length) : null;
  const tbodies = inner ? directElements(inner, new Set(["tbody"])) : null;
  const rows = tbodies?.length === 1 && tbodies[0] ? directElements(tbodies[0].inner, new Set(["tr"])) : null;
  if (!rows || (rows.length !== 2 && rows.length !== 4) || !rows[0] || !rows[1]) return null;
  const headCells = directElements(rows[0].inner, new Set(["th", "td"]));
  const dataCells = directElements(rows[1].inner, new Set(["td"]));
  if (!headCells || !dataCells || (headCells.length !== 5 && headCells.length !== 6) || dataCells.length !== 5) return null;
  for (let i = 0; i < 5; i++) {
    const hc = headCells[i];
    if (!hc || hc.tag !== "th" || SPAN_RE.test(hc.open) || !PLAIN_RE.test(hc.inner) || reportText(hc.inner) !== HEADERS[i]) return null;
  }
  if (headCells.length === 6 && (!headCells[5] || !isAvalancheCell(headCells[5], rows.length))) return null;
  let baseCm = 0;
  for (let i = 0; i < 5; i++) {
    const dc = dataCells[i];
    const cm = dc && !SPAN_RE.test(dc.open) && PLAIN_RE.test(dc.inner) ? CM_RE.exec(reportText(dc.inner)) : null;
    if (!cm?.[1]) return null;
    if (i === 4) baseCm = Number(cm[1]);
  }
  if (rows.length === 4 && rows[2] && rows[3]) {
    const extraHead = directElements(rows[2].inner, new Set(["th"]));
    const extraData = directElements(rows[3].inner, new Set(["td"]));
    if (extraHead?.length !== 5 || extraData?.length !== 5) return null;
    if (extraHead.some((c) => SPAN_RE.test(c.open) || !PLAIN_RE.test(c.inner) || HEADER_SET.has(reportText(c.inner).toLowerCase()))) return null;
    if (extraData.some((c) => SPAN_RE.test(c.open) || /[<>]/.test(c.inner) || c.inner.includes("\0"))) return null;
    if (extraData.every((c) => CM_RE.test(reportText(c.inner)))) return null;
  }
  return metricDepth(baseCm, baseCm, observedAt, LABEL);
}

export const revelstokeSource: DepthSource = {
  slug: "revelstoke",
  url: REPORT_URL,
  feedUrl: FEED_URL,
  parse: parseRevelstoke,
};
