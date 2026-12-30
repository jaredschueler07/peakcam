import { localReportTime, reportText } from "./parse";
import { MAX_BODY, only } from "./report-body";
import type { DepthSource, ParsedDepth } from "./types";

const REPORT_URL = "https://www.skiantelopebutte.com/weather-reports";
const FEED_URL =
  "https://docs.google.com/spreadsheets/d/e/2PACX-1vR7k-4mexab07MXUV05ExN4fjlSv-JGV_TspTa3Vj_AUJz-hAuW5fR04ZSJcj4r9Xs0pzt0KaYSl55o/pubhtml/sheet?headers=false&gid=0";
const EXPECTED_OG_URL = `${FEED_URL}&usp=embed_facebook`;
const SHEET_TITLE = "Antelope Butte Lift-Trail-Snow-Grooming Report 2026/27 - Google Drive";
const HEADING_PREFIX = "LIFT // TRAIL // SNOW // GROOMING REPORT";
const SHEET_HEADING = `${HEADING_PREFIX} for WINTER 2026/27`;
const TIME_ZONE = "America/Denver";
const BASE_LABEL = "Base (date only)";

const MAX_META_TAGS = 200;
const MAX_ROWS = 500;
const MAX_CELLS_PER_ROW = 50;

const FULL_MONTHS = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
] as const;

const STRIP_RE =
  /<!--[\s\S]*?(?:-->|$)|<(script|style|template|noscript)\b[^<>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi;
const DATE_RE = /^(\d{1,2})\/(\d{1,2})\/(2026|2027)$/;
const DAY_RE = /^([A-Za-z]+) ([1-9]\d?)$/;
const BASE_RE = /^([1-9]\d{0,2})["″]$/;
const SPAN_ATTR_RE = /\s(?:rowspan|colspan)\s*=/i;
const TH_SPAN_RE = /<th\b[^<>]*\s(?:rowspan|colspan)\s*=/i;
const SHEET_MENU_RE = /<[a-z][^<>]*\bid\s*=\s*(?:"sheet-menu"|'sheet-menu'|sheet-menu)(?=[\s/>])/i;
const OG_URL_PROP_RE = /\sproperty\s*=\s*(?:"og:url"|'og:url'|og:url)(?=[\s/>])/i;
const PROP_VALUE_RE = /\sproperty\s*=\s*(?:"([^"]*)"|'([^']*)')/i;
const CONTENT_ATTR_RE = /\scontent\s*=\s*(?:"([^"]*)"|'([^']*)')/gi;

interface ElementSlice {
  openTag: string;
  inner: string;
}

interface ParsedRow {
  texts: string[];
  hasSpan: boolean;
}

function extractElements(html: string, tagName: "tr" | "td", max: number): ElementSlice[] | null {
  const pattern = new RegExp(`<(\\/?)${tagName}\\b[^<>]*>`, "gi");
  const closeRe = new RegExp(`^<\\/${tagName}\\s*>$`, "i");
  const items: ElementSlice[] = [];
  let open: { openTag: string; innerStart: number } | null = null;
  for (const match of html.matchAll(pattern)) {
    if (match[1] === "/") {
      if (!open || !closeRe.test(match[0])) return null;
      items.push({ openTag: open.openTag, inner: html.slice(open.innerStart, match.index) });
      open = null;
    } else {
      if (open || items.length >= max) return null;
      open = { openTag: match[0], innerStart: match.index + match[0].length };
    }
  }
  return open ? null : items;
}

function extractTableHtml(body: string): string | null {
  if (typeof body !== "string" || !body || body.length > MAX_BODY) return null;
  const clean = body.replace(STRIP_RE, " ");

  const headOpen = only(clean, /<head\b[^<>]*>/gi);
  const headClose = only(clean, /<\/head\s*>/gi);
  const bodyOpen = only(clean, /<body\b[^<>]*>/gi);
  const bodyClose = only(clean, /<\/body\s*>/gi);
  if (!headOpen || !headClose || !bodyOpen || !bodyClose) return null;
  const headStart = headOpen.index + headOpen[0].length;
  const bodyStart = bodyOpen.index + bodyOpen[0].length;
  if (headStart > headClose.index || headClose.index >= bodyOpen.index || bodyStart > bodyClose.index) {
    return null;
  }

  const titleOpen = only(clean, /<title\b[^<>]*>/gi);
  const titleClose = only(clean, /<\/title\s*>/gi);
  if (!titleOpen || !titleClose || !only(clean, /<title\b/gi) || !only(clean, /<\/title\b/gi)) {
    return null;
  }
  const titleStart = titleOpen.index + titleOpen[0].length;
  if (titleOpen.index < headStart || titleStart > titleClose.index || titleClose.index + titleClose[0].length > headClose.index) {
    return null;
  }
  const rawTitle = clean.slice(titleStart, titleClose.index);
  if (rawTitle.includes("<") || rawTitle.includes(">") || reportText(rawTitle) !== SHEET_TITLE) {
    return null;
  }

  let ogUrl: { tag: string; index: number } | null = null;
  let metaCount = 0;
  for (const match of clean.matchAll(/<meta\b[^<>]*>/gi)) {
    if (++metaCount > MAX_META_TAGS) return null;
    if (!OG_URL_PROP_RE.test(match[0])) continue;
    if (ogUrl) return null;
    ogUrl = { tag: match[0], index: match.index };
  }
  if (!ogUrl) return null;
  if (ogUrl.index < headStart || ogUrl.index + ogUrl.tag.length > headClose.index) return null;
  if (!only(ogUrl.tag, /\sproperty\s*=/gi) || !only(ogUrl.tag, /\scontent\s*=/gi)) return null;
  const propAttr = PROP_VALUE_RE.exec(ogUrl.tag);
  if ((propAttr?.[1] ?? propAttr?.[2]) !== "og:url") return null;
  const contentAttr = only(ogUrl.tag, CONTENT_ATTR_RE);
  const rawOgUrl = contentAttr?.[1] ?? contentAttr?.[2];
  if (!rawOgUrl || rawOgUrl.replace(/&amp;/g, "&") !== EXPECTED_OG_URL) return null;

  const bodyHtml = clean.slice(bodyStart, bodyClose.index);
  if (SHEET_MENU_RE.test(bodyHtml)) return null;

  const tableOpen = only(clean, /<table\b[^<>]*>/gi);
  const tableClose = only(clean, /<\/table\s*>/gi);
  if (!tableOpen || !tableClose || !only(clean, /<table\b/gi) || !only(clean, /<\/table\b/gi)) {
    return null;
  }
  const tableStart = tableOpen.index + tableOpen[0].length;
  if (tableOpen.index < bodyStart || tableStart > tableClose.index || tableClose.index + tableClose[0].length > bodyClose.index) {
    return null;
  }
  return clean.slice(tableStart, tableClose.index);
}

function parseReportDate(dateText: string, dayText: string): string | null {
  const dateMatch = DATE_RE.exec(dateText);
  const dayMatch = DAY_RE.exec(dayText);
  if (!dateMatch || !dayMatch) return null;
  const rawMonth = dateMatch[1];
  const rawDay = dateMatch[2];
  const rawYear = dateMatch[3];
  const dayMonthName = dayMatch[1];
  const rawDayNum = dayMatch[2];
  if (!rawMonth || !rawDay || !rawYear || !dayMonthName || !rawDayNum) return null;

  const month = Number(rawMonth);
  const day = Number(rawDay);
  const year = Number(rawYear);
  const expectedMonth = FULL_MONTHS[month - 1];
  if (!expectedMonth || day < 1 || day > 31) return null;
  if (year === 2026 ? month < 10 : month > 6) return null;

  const utc = new Date(Date.UTC(year, month - 1, day));
  if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) {
    return null;
  }
  if (dayMonthName.toLowerCase() !== expectedMonth.toLowerCase() || Number(rawDayNum) !== day) {
    return null;
  }

  const isoDate = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  // Report Time omits AM/PM, so anchor to America/Denver midnight rather than assuming AM.
  return localReportTime(`${isoDate} 00:00`, TIME_ZONE);
}

function parseAntelope(body: string): ParsedDepth | null {
  const tableHtml = extractTableHtml(body);
  if (!tableHtml) return null;

  const trs = extractElements(tableHtml, "tr", MAX_ROWS);
  if (!trs) return null;

  const rows: ParsedRow[] = [];
  for (const tr of trs) {
    const tds = extractElements(tr.inner, "td", MAX_CELLS_PER_ROW);
    if (!tds) return null;
    rows.push({
      texts: tds.map((td) => reportText(td.inner)),
      hasSpan: tds.some((td) => SPAN_ATTR_RE.test(td.openTag)) || TH_SPAN_RE.test(tr.inner),
    });
  }

  // Keep every marker unique, in column A and in the expected order. A
  // second block, extra column, or merged value makes the reading ambiguous.
  const markers = [
    [SHEET_HEADING, /LIFT \/\/ TRAIL \/\/ SNOW \/\/ GROOMING REPORT|\bWINTER\s+\d{4}\/\d{2}\b/i],
    ["Day:", /^day:?$/i],
    ["Date:", /^date:?$/i],
    ["Recent Snowfall", /^recent snowfall:?$/i],
    ["Base:", /^base(?::|\s*$|\s+\d)/i],
    ["Last 24 hours", /^last 24\s*(?:hours?|hrs?):?$/i],
  ] as const;
  const found = new Map<string, { index: number; value: string }>();
  for (const [index, { texts, hasSpan }] of rows.entries()) {
    for (const [column, text] of texts.entries()) {
      if (!text) continue;
      const marker = markers.find(([, pattern]) => pattern.test(text));
      if (!marker) continue;
      if (hasSpan || column !== 0 || text !== marker[0] || found.has(text)) return null;
      if (markers[found.size]?.[0] !== text) return null;
      const allowed = text === SHEET_HEADING || text === "Recent Snowfall" ? 1 : 2;
      if (texts.slice(allowed).some(Boolean)) return null;
      found.set(text, { index, value: texts[1] ?? "" });
    }
  }
  const recent = found.get("Recent Snowfall");
  const base = found.get("Base:");
  const last24 = found.get("Last 24 hours");
  if (!recent || !base || !last24 || base.index !== recent.index + 1 || last24.index !== base.index + 1) return null;
  const dayText = found.get("Day:")?.value;
  const dateText = found.get("Date:")?.value;
  if (!dayText || !dateText) return null;
  const baseMatch = BASE_RE.exec(base.value);
  const rawDepth = baseMatch?.[1];
  if (!rawDepth) return null;
  const depth = Number(rawDepth);
  if (!Number.isSafeInteger(depth) || depth < 1 || depth > 600) return null;

  const observedAt = parseReportDate(dateText, dayText);
  if (!observedAt) return null;

  return { minIn: depth, maxIn: depth, observedAt, label: BASE_LABEL };
}

export const antelopeSource: DepthSource = {
  slug: "antelope-butte",
  url: REPORT_URL,
  feedUrl: FEED_URL,
  parse: parseAntelope,
};
