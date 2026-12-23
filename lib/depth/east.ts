import { localReportTime, parseRange, reportText } from "./parse";
import type { DepthSource, ParsedDepth } from "./types";

const MAX_HTML_CHARS = 1_000_000;
const EASTERN_TZ = "America/New_York";
const NOISE_RE =
  /<!--[\s\S]*?(?:-->|$)|<script\b[^<>]*>[\s\S]*?(?:<\/script\s*>|$)|<style\b[^<>]*>[\s\S]*?(?:<\/style\s*>|$)/gi;
const INCH_UNIT_END_RE = /(?:inches|inch|in\.?|["″])$/i;

const clsAttr = (cls: string) =>
  `\\sclass\\s*=\\s*(?:"(?:[^"<>]*\\s)?${cls}(?:\\s[^"<>]*)?"|'(?:[^'<>]*\\s)?${cls}(?:\\s[^'<>]*)?')`;
const openTagRe = (tag: string, cls?: string) =>
  new RegExp(`<${tag}\\b(${cls ? `[^<>]*${clsAttr(cls)}[^<>]*` : "[^<>]*"})>`, "gi");
const closeTagRe = (tag: string) => new RegExp(`<\\/${tag}\\s*>`, "gi");

const SNOW_REPORT_ROOT_RE = new RegExp(`<div\\b[^<>]*${clsAttr("SnowReport")}[^<>]*>`, "gi");
const TAG_RES = {
  head: [openTagRe("head"), closeTagRe("head")],
  body: [openTagRe("body"), closeTagRe("body")],
  title: [openTagRe("title"), closeTagRe("title")],
  dt: [openTagRe("dt"), closeTagRe("dt")],
  dd: [openTagRe("dd"), closeTagRe("dd")],
  td: [openTagRe("td"), closeTagRe("td")],
  updateDl: [openTagRe("dl", "update-info"), closeTagRe("dl")],
  section: [openTagRe("section", "SnowReport-section"), closeTagRe("section")],
  sectionTitle: [openTagRe("h2", "SnowReport-section-title"), closeTagRe("h2")],
  measure: [openTagRe("dl", "SnowReport-measure"), closeTagRe("dl")],
  sugarTable: [openTagRe("table", "smrcctable"), closeTagRe("table")],
} as const;
type TagKey = keyof typeof TAG_RES;
const SUGAR_UPDATED_ATTR_RE = new RegExp(clsAttr("smrcctdupdated"), "i");
const NY_DATE_FMT = new Intl.DateTimeFormat("en-US", { timeZone: EASTERN_TZ, weekday: "long", month: "long", day: "numeric", year: "numeric" });
const JAY_YEARLESS_RE = /^(Sunday|Monday|Tuesday|Wednesday|Thursday|Friday|Saturday)\s+(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2})\s+at\s+(\d{1,2}:\d{2}\s*(?:AM|PM))$/i;
const BELLEAYRE_TITLE_RE = /^(?=.*\bsnow\s+report\b).*\bbelleayre\s+mountain\b/i;
const BELLEAYRE_DATE_RE = /\bski\s+day\s+\d+\s*\|\s*(\d{1,2}:\d{2}(?:\s*(?:am|pm|a\.m\.|p\.m\.))?(?:\s+(?:AK|H|P|M|C|E)[SD]T\b)?\s*,\s*[a-z]+\s+\d{1,2}(?:,\s*\d{4})?(?:\s+(?:AK|H|P|M|C|E)[SD]T\b)?)/gi;
const BELLEAYRE_LABEL_RE = /\bbase\s+depth\b/gi;
const BELLEAYRE_QUAL_RE = /(?:^|[\s|,;])(?:upper|lower|mid|summit|top|peak|average|avg\.?|natural|settled)\s+$/i;
const BELLEAYRE_RANGE = `\\d+(?:\\s*(?:inches|inch|in\\.?|["″]))?\\s*[-–—−]\\s*\\d+\\s*(?:inches|inch|in\\.?|["″])`;
const BELLEAYRE_AFTER_RE = new RegExp(`^\\s*:\\s*(${BELLEAYRE_RANGE})(?=$|[\\s|,;])`, "i");
const BELLEAYRE_BEFORE_RE = new RegExp(`(?:^|[\\s|,;])(${BELLEAYRE_RANGE})\\s+$`, "i");

function scanTags(html: string, key: TagKey): Array<{ attrs: string; inner: string }> {
  const [openRe, closeRe] = TAG_RES[key];
  const out: Array<{ attrs: string; inner: string }> = [];
  openRe.lastIndex = 0;
  for (;;) {
    const open = openRe.exec(html);
    if (!open) break;
    closeRe.lastIndex = openRe.lastIndex;
    const close = closeRe.exec(html);
    if (!close) break;
    out.push({ attrs: open[1], inner: html.slice(openRe.lastIndex, close.index) });
    openRe.lastIndex = closeRe.lastIndex;
  }
  return out;
}
const onlyTag = (html: string, key: TagKey) => {
  const m = scanTags(html, key);
  return m.length === 1 ? m[0].inner : null;
};
const parseInchRange = (text: string) => {
  const clean = text.trim();
  return INCH_UNIT_END_RE.test(clean) ? parseRange(clean) : null;
};
const cleanDoc = (body: string, titleRe: RegExp) => {
  if (typeof body !== "string" || !body || body.length > MAX_HTML_CHARS) return null;
  const clean = body.replace(NOISE_RE, " ");
  const head = onlyTag(clean, "head");
  const title = head === null ? null : onlyTag(head, "title");
  return title !== null && titleRe.test(reportText(title)) ? clean : null;
};
const hasBaseDt = (dl: string) =>
  scanTags(dl, "dt").some((m) => /^base\s+depth$/i.test(reportText(m.inner)));

function parseJayTime(raw: string, fetchedAt: Date): string | null {
  const explicit = localReportTime(raw, EASTERN_TZ);
  if (explicit || !(fetchedAt instanceof Date) || !Number.isFinite(fetchedAt.getTime())) return explicit;
  const m = JAY_YEARLESS_RE.exec(raw.trim());
  if (!m) return null;
  const p: Record<string, string> = {};
  for (const part of NY_DATE_FMT.formatToParts(fetchedAt)) p[part.type] = part.value;
  if (m[1].toLowerCase() !== p.weekday.toLowerCase() || m[2].toLowerCase() !== p.month.toLowerCase() || m[3] !== p.day) return null;
  const observedAt = localReportTime(`${p.weekday} ${p.month} ${p.day}, ${p.year} at ${m[4]}`, EASTERN_TZ);
  return observedAt && Date.parse(observedAt) <= fetchedAt.getTime() ? observedAt : null;
}

function parsePropMaps(body: string, titleRe: RegExp, fetchedAt?: Date): ParsedDepth | null {
  const clean = cleanDoc(body, titleRe);
  if (!clean) return null;
  const roots = [...clean.matchAll(SNOW_REPORT_ROOT_RE)];
  if (roots.length !== 1 || roots[0].index === undefined) return null;
  const start = roots[0].index + roots[0][0].length;
  const bodyEnd = clean.slice(start).search(/<\/body\s*>/i);
  const scope = bodyEnd === -1 ? clean.slice(start) : clean.slice(start, start + bodyEnd);

  const updateInner = onlyTag(scope, "updateDl");
  if (updateInner === null) return null;
  const rawUpdated = reportText(updateInner).replace(/^(?:last\s+)?updated:?\s*/i, "");
  const observedAt = fetchedAt === undefined ? localReportTime(rawUpdated, EASTERN_TZ) : parseJayTime(rawUpdated, fetchedAt);
  if (!observedAt) return null;
  const conditions = scanTags(scope, "section").map((m) => m.inner).filter((sec) => {
    const h2 = onlyTag(sec, "sectionTitle");
    return h2 !== null && /^conditions$/i.test(reportText(h2));
  });
  if (conditions.length !== 1) return null;
  const allBase = scanTags(scope, "measure").map((m) => m.inner).filter(hasBaseDt);
  const condBase = scanTags(conditions[0], "measure").map((m) => m.inner).filter(hasBaseDt);
  if (allBase.length !== 1 || condBase.length !== 1 || onlyTag(condBase[0], "dt") === null) return null;
  const dd = onlyTag(condBase[0], "dd");
  const range = dd === null ? null : parseInchRange(reportText(dd));
  return range ? { ...range, observedAt, label: "Base" } : null;
}

function parseSugar(body: string): ParsedDepth | null {
  const clean = cleanDoc(body, /\bsugar\s+mountain\b/i);
  const table = clean ? onlyTag(clean, "sugarTable") : null;
  if (table === null) return null;

  const updates: string[] = [];
  let labelCount = 0;
  let depth: { label: string; value: string } | null = null;
  for (const row of table.split(/<tr\b[^<>]*>/i)) {
    const cells = scanTags(row, "td");
    for (const cell of cells) {
      if (SUGAR_UPDATED_ATTR_RE.test(cell.attrs)) updates.push(reportText(cell.inner));
      const text = reportText(cell.inner);
      if (/^(?:average|base)\s+depth$/i.test(text)) {
        labelCount += 1;
        if (cells.length === 2 && cell === cells[0]) {
          depth = { label: /^average/i.test(text) ? "Average Depth" : "Base", value: reportText(cells[1].inner) };
        }
      }
    }
  }
  if (updates.length !== 1 || labelCount !== 1 || !depth) return null;
  const observedAt = localReportTime(updates[0], EASTERN_TZ);
  const range = observedAt ? parseInchRange(depth.value) : null;
  return range && observedAt ? { ...range, observedAt, label: depth.label } : null;
}

function parseBelleayre(body: string): ParsedDepth | null {
  const clean = cleanDoc(body, BELLEAYRE_TITLE_RE);
  const inner = clean ? onlyTag(clean, "body") : null;
  if (inner === null) return null;
  const text = reportText(inner);
  const dates = [...text.matchAll(BELLEAYRE_DATE_RE)];
  const observedAt = dates.length === 1 ? localReportTime(dates[0][1].replace(/\s+,/g, ","), EASTERN_TZ) : null;
  if (!observedAt) return null;
  let first: { minIn: number; maxIn: number } | null = null;
  for (const m of text.matchAll(BELLEAYRE_LABEL_RE)) {
    const start = m.index ?? 0, from = Math.max(0, start - 60);
    const before = (from > 0 ? "\0" : "") + text.slice(from, start);
    const after = text.slice(start + m[0].length, start + m[0].length + 60);
    const hit = BELLEAYRE_QUAL_RE.test(before) ? null : /^\s*:/.test(after) ? BELLEAYRE_AFTER_RE.exec(after) : BELLEAYRE_BEFORE_RE.exec(before);
    const range = hit ? parseInchRange(hit[1]) : null;
    if (!range || (first && (range.minIn !== first.minIn || range.maxIn !== first.maxIn))) return null;
    first ??= range;
  }
  return first ? { ...first, observedAt, label: "Base" } : null;
}

export const eastSources: DepthSource[] = [
  { slug: "camelback", url: "https://conditions.camelbackresort.com/conditions/", parse: (b) => parsePropMaps(b, /\bcamelback\b/i) },
  { slug: "sugar-mountain", url: "https://skisugar.com/", parse: parseSugar },
  { slug: "jay-peak", url: "https://digital.jaypeakresort.com/conditions/snow-report/printable-report/", parse: (b, fetchedAt) => parsePropMaps(b, /\bjay\s+peak\b/i, fetchedAt) },
  { slug: "belleayre", url: "https://www.belleayre.com/mountain/conditions/", parse: parseBelleayre },
];
