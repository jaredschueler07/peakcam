// ─────────────────────────────────────────────────────────────
// Per-state snow-report hubs (parity plan P10): /snow-report/{hub} mirrors
// /ski-cams/{hub} — the same hub resolver over the same resort list, with
// the leaderboard layout instead of the cam table: every resort in the
// state ranked by measured base with new snow, source and the reading's
// time. Pure: no Next.js, no database, no Date.now.
// ─────────────────────────────────────────────────────────────

import type { ResortWithData, SnowReportSource } from "./types";
import { resortDepthDisplay, withCurrentSnow, type DepthDisplay } from "./depth-display";
import { freshOfficialDepth, officialReportDate, type OfficialDepth } from "./depth/public";
import { LEADERBOARD_KINDS } from "./leaderboards";
import { listHubs, resolveHub, type Hub, type HubResortLike, type RegionGroup, type StateGroup } from "./hubs";
import { formatMountainTime, formatOfficialReportTime, inches, latestUpdatedAt, sourceLabel, type Quotable, type QuotableSegment } from "./quotable";
import { publishablePctOfNormal } from "./resort-copy";
import { stationMeta } from "./stations";
import { SITE_URL } from "./site";
import { PUBLIC_API_ATTRIBUTION } from "./public-api/headers";
import { liftsCellText, liftsFootnote, type HubLifts, type HubLiftsIndex } from "./hub-lifts";

export const SNOW_HUB_BASE_PATH = "/snow-report";

/**
 * Static children of /snow-report that a hub slug must never shadow. Next
 * routes static segments before the dynamic one, so a collision would hide
 * the hub silently; lib/snow-hubs.test.ts checks the catalogue against it.
 */
export const RESERVED_SNOW_REPORT_SEGMENTS: readonly string[] = [...LEADERBOARD_KINDS, "percent-of-normal", "leaderboards"];

export function snowHubPath(hub: Pick<Hub, "slug">): string {
  return `${SNOW_HUB_BASE_PATH}/${hub.slug}`;
}

export function snowHubMarkdownPath(hub: Pick<Hub, "slug">): string {
  return `${snowHubPath(hub)}/index.md`;
}

/** Every hub that gets a snow-report page: the same set as /ski-cams. */
export function listSnowHubs<T extends HubResortLike>(resorts: readonly T[]): { states: StateGroup<T>[]; regions: RegionGroup<T>[] } {
  return listHubs(resorts);
}

const num = (v: number | string | null | undefined): number | null => {
  if (v == null) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** One resort's measured numbers today, as the hub and pass tables show them. */
export interface MeasuredRow {
  slug: string;
  name: string;
  state: string;
  country: string;
  region: string;
  /** Numeric depth for sorting: `officialDepth.minIn` when fresh, else visible telemetry base depth. */
  baseIn: number | null;
  /** Compact display state from `resortDepthDisplay` (range, true zero, stale, unit, a11y note). */
  depth: DepthDisplay;
  /** Validated fresh operator-reported base depth range, or null without one. */
  officialDepth: OfficialDepth | null;
  new24In: number | null;
  new48In: number | null;
  pctOfNormal: number | null;
  /** Current telemetry source, or null when the resort has no current telemetry report. */
  source: SnowReportSource | null;
  stationId: string | null;
  stationName: string | null;
  /** ISO instant of the current telemetry report, null without one. */
  measuredAt: string | null;
  liveCams: number;
  /** Lift count from a current operator feed (lib/hub-lifts.ts); null without one. */
  lifts: HubLifts | null;
}

/** Format `row.depth` in the prose/markdown `in.` unit, keeping official ranges and true zeros. */
export function rowBaseText(row: Pick<MeasuredRow, "depth" | "officialDepth">): string | null {
  if (row.depth.value == null) return null;
  if (row.officialDepth) return row.depth.formatted.replace(/″$/, " in.");
  return inches(row.depth.value);
}

/** True when the row represents non-zero snow on the ground (including an official range starting at 0). */
export function hasSnowBase(row: Pick<MeasuredRow, "baseIn" | "officialDepth">): boolean {
  return row.officialDepth ? row.officialDepth.maxIn > 0 : row.baseIn != null && row.baseIn > 0;
}

/** True when independent telemetry columns (new snow or % of normal) carry a current value. */
export function hasTelemetryValues(row: Pick<MeasuredRow, "new24In" | "new48In" | "pctOfNormal">): boolean {
  return row.new24In != null || row.new48In != null || row.pctOfNormal != null;
}

function isReportedRow(row: Pick<MeasuredRow, "source" | "officialDepth">): boolean {
  return row.source != null || row.officialDepth != null;
}

function rowTimestamps(rows: readonly MeasuredRow[]): Array<{ updated_at: string }> {
  const out: Array<{ updated_at: string }> = [];
  for (const r of rows) {
    if (r.officialDepth) {
      // The midnight used for expiry on a date-only report is not an observation time.
      const date = officialReportDate(r.officialDepth);
      if (date.length > 10) out.push({ updated_at: date });
      if (r.source && r.measuredAt && hasTelemetryValues(r)) out.push({ updated_at: r.measuredAt });
    } else if (r.source && r.measuredAt) {
      out.push({ updated_at: r.measuredAt });
    }
  }
  return out;
}

export function measuredRow(r: ResortWithData, lifts: HubLiftsIndex = {}, now: Date = new Date()): MeasuredRow {
  const current = withCurrentSnow(r, now);
  const snow = current.snow_report;
  const normalizedSnow = snow ? { ...snow, base_depth: num(snow.base_depth) } : null;
  const officialDepth = freshOfficialDepth(normalizedSnow, now);
  const depth = resortDepthDisplay(normalizedSnow, now);
  const telemetry = current.snowReadingsStale ? null : snow;
  const source = telemetry?.source ?? null;
  const stationId = source === "snotel" ? r.snotel_station_id : null;
  return {
    slug: r.slug,
    name: r.name,
    state: r.state,
    country: r.country,
    region: r.region ?? "",
    baseIn: depth.value,
    depth,
    officialDepth,
    new24In: num(telemetry?.new_snow_24h),
    new48In: num(telemetry?.new_snow_48h),
    pctOfNormal: publishablePctOfNormal(telemetry, Boolean(r.snotel_station_id)),
    source,
    stationId,
    stationName: stationId ? (stationMeta(stationId)?.name ?? null) : null,
    measuredAt: source ? (telemetry?.updated_at ?? null) : null,
    liveCams: (r.cams ?? []).filter((c) => c.is_active && !c.auto_disabled).length,
    lifts: lifts[r.id] ?? null,
  };
}

/** Deepest base first, then most new snow, then name; resorts without a report go last. */
export function rankByBase(rows: readonly MeasuredRow[]): MeasuredRow[] {
  return [...rows].sort((a, b) => {
    const ar = isReportedRow(a) ? 1 : 0;
    const br = isReportedRow(b) ? 1 : 0;
    if (ar !== br) return br - ar;
    return (b.baseIn ?? -1) - (a.baseIn ?? -1) || (b.new24In ?? -1) - (a.new24In ?? -1) || a.name.localeCompare(b.name, "en");
  });
}

export interface SnowHubPage {
  hub: Hub;
  kind: Hub["kind"];
  rows: MeasuredRow[];
  count: number;
  /** Rows with a report this season. */
  reported: number;
  /** Newest report among the rows; null when none has one. */
  asOf: string | null;
  sentence: Quotable;
  pageUrl: string;
  markdownUrl: string;
}

function finish(asOf: string | null, segments: QuotableSegment[]): Quotable {
  const text = segments.map((s) => s.text).join("");
  const href = segments.find((s) => s.href)?.href;
  return href ? { asOf, text, href, segments } : { asOf, text, segments };
}

function rowClause(row: MeasuredRow): QuotableSegment[] {
  const parts: string[] = [];
  const baseText = rowBaseText(row);
  if (row.officialDepth) {
    if (baseText != null) {
      const meta = [row.officialDepth.label, formatOfficialReportTime(row.officialDepth)].filter(Boolean).join(", ");
      parts.push(`base ${baseText} (resort-reported, ${meta})`);
    }
    if (row.new24In != null) {
      const snowSrc = row.source ? ` (${sourceLabel(row.source)}${row.stationName ? `, ${row.stationName}` : ""})` : "";
      parts.push(`${inches(row.new24In)} of new snow in 24 h${snowSrc}`);
    }
    return [{ text: row.name, href: `/resorts/${row.slug}` }, { text: parts.length ? ` at ${parts.join(", ")}` : "" }];
  }
  if (baseText != null) parts.push(`base ${baseText}`);
  if (row.new24In != null) parts.push(`${inches(row.new24In)} of new snow in 24 h`);
  const src = row.source ? ` (${sourceLabel(row.source)}${row.stationName ? `, ${row.stationName}` : ""})` : "";
  return [{ text: row.name, href: `/resorts/${row.slug}` }, { text: `${parts.length ? ` at ${parts.join(", ")}` : ""}${src}` }];
}

export interface SentenceWording {
  /** "in Colorado", "among Ikon Pass resorts". */
  where: string;
  /** "Colorado", "Ikon Pass" — qualifies "resorts" in the counts. */
  group: string;
}

/**
 * The dated sentence under the H1: the deepest base in the group with its
 * source, then the second, and how many resorts have a report. Dated to the
 * newest report the rows carry, never the render time.
 */
export function snowHubSentence(rows: readonly MeasuredRow[], wording: SentenceWording): Quotable {
  const { where, group } = wording;
  const reported = rows.filter(isReportedRow);
  const asOf = latestUpdatedAt(rowTimestamps(reported));
  if (!reported.length) {
    const staleCount = rows.filter((r) => !isReportedRow(r) && r.depth.label === "Stale").length;
    const prefix = staleCount ? "No current snow reports" : "No snow reports yet this season";
    return finish(null, [{ text: `${prefix} for the ${rows.length} ${group} ${rows.length === 1 ? "resort" : "resorts"} PeakCam tracks.` }]);
  }
  const stamp = asOf ? `As of ${formatMountainTime(asOf)}, ` : "";
  const withBase = reported.filter(hasSnowBase);
  if (!withBase.length) {
    return finish(asOf, [{ text: `${stamp || "Currently, "}no positive base depth is available ${where}.` }]);
  }
  const segments: QuotableSegment[] = [{ text: `${stamp}the deepest base ${where} is ` }, ...rowClause(withBase[0])];
  if (withBase[1]) segments.push({ text: ", then " }, ...rowClause(withBase[1]));
  segments.push({ text: `; ${reported.length} of ${rows.length} resorts have a report.` });
  return finish(asOf, segments);
}

/** The hub behind a /snow-report/{slug} segment, or null for a 404. */
export function buildSnowHub(slug: string, resorts: readonly ResortWithData[], baseUrl: string = SITE_URL, lifts: HubLiftsIndex = {}, now: Date = new Date()): SnowHubPage | null {
  const resolved = resolveHub(slug, resorts);
  if (!resolved) return null;
  const rows = rankByBase(resolved.resorts.map((r) => measuredRow(r, lifts, now)));
  const reported = rows.filter(isReportedRow);
  const pageUrl = `${baseUrl}${snowHubPath(resolved.hub)}`;
  return {
    hub: resolved.hub,
    kind: resolved.kind,
    rows,
    count: resolved.count,
    reported: reported.length,
    asOf: latestUpdatedAt(rowTimestamps(reported)),
    sentence: snowHubSentence(rows, { where: `in ${resolved.hub.label}`, group: resolved.hub.label }),
    pageUrl,
    markdownUrl: `${baseUrl}${snowHubMarkdownPath(resolved.hub)}`,
  };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "{Colorado} Snow Report — 25 Resorts, Measured Base & New Snow | PeakCam" */
export function snowHubTitle(hub: Hub, count: number): string {
  return `${hub.label} Snow Report — ${plural(count, "Resort")}, Measured Base & New Snow | PeakCam`;
}

export function snowHubDescription(hub: Hub, page: Pick<SnowHubPage, "count" | "reported" | "rows">): string {
  const lead = page.rows.find(hasSnowBase);
  const leadBase = lead ? rowBaseText(lead) : null;
  const head = `Today's snow report for every ${hub.label} ski resort PeakCam tracks (${page.count}): base depth and new snow from NRCS SNOTEL stations where one exists, weather-model estimates elsewhere, and fresh resort-reported base depths when available, each dated to its latest check.`;
  if (!lead || !leadBase) return head;
  // No period after rowBaseText(): it already ends with the one in "in.".
  const suffix = lead.officialDepth ? " (resort-reported)." : lead.depth.isEstimated ? " (model estimate)." : "";
  return `${head} Deepest base right now: ${lead.name}, ${leadBase}${suffix}`;
}

function cell(v: number | null): string {
  return v == null ? "–" : inches(v);
}

/** Source cell for markdown tables, keeping operator base and telemetry distinct. */
export function sourceMarkdownCell(row: MeasuredRow): string {
  if (row.officialDepth) {
    const base = `Base: resort-reported (${row.officialDepth.label})`;
    if (row.source && hasTelemetryValues(row)) {
      return `${base}; Snow: ${sourceLabel(row.source)}${row.stationName ? ` (${row.stationName})` : ""}`;
    }
    return base;
  }
  if (row.source) return `${sourceLabel(row.source)}${row.stationName ? ` (${row.stationName})` : ""}`;
  if (row.depth.label === "Stale") return row.depth.title ?? "outdated reading";
  return "no report yet";
}

/** Dated cell for markdown tables, keeping operator base and telemetry timestamps distinct. */
export function datedMarkdownCell(row: MeasuredRow): string {
  if (row.officialDepth) {
    const base = `Base: ${formatOfficialReportTime(row.officialDepth)}`;
    if (row.source && hasTelemetryValues(row)) {
      return `${base}; Snow: ${row.measuredAt ? formatMountainTime(row.measuredAt) : "–"}`;
    }
    return base;
  }
  return row.measuredAt ? formatMountainTime(row.measuredAt) : "–";
}

/** "8 of 35 (10:00 a.m. MT Nov 20)" for the markdown tables; an en dash without open lifts. */
export function liftsMarkdownCell(lifts: HubLifts | null): string {
  const text = liftsCellText(lifts);
  return text && lifts ? `${text} (${formatMountainTime(lifts.observedAt)})` : "–";
}

/** The hub as one markdown document for agents (the HTML page's rel=alternate). */
export function snowHubMarkdown(page: SnowHubPage, baseUrl: string = SITE_URL): string {
  const lines: string[] = [
    `# ${page.hub.label} snow report, ${plural(page.count, "resort")}`,
    "",
    `Canonical page: ${page.pageUrl}  ·  Webcams: ${baseUrl}/ski-cams/${page.hub.slug}  ·  JSON: ${baseUrl}/api/v1/resorts${page.hub.kind === "region" ? "" : `?state=${encodeURIComponent(page.hub.key)}`}`,
    "",
    page.sentence.text,
    "",
    "| # | Resort | Base | New 24 h | New 48 h | % of normal | Source | Dated | Cams | Lifts open (operator feed) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  page.rows.forEach((r, i) => {
    lines.push(`| ${i + 1} | [${r.name}](${baseUrl}/resorts/${r.slug}) | ${rowBaseText(r) ?? "–"} | ${cell(r.new24In)} | ${cell(r.new48In)} | ${r.pctOfNormal != null ? `${Math.round(r.pctOfNormal)}%` : "–"} | ${sourceMarkdownCell(r)} | ${datedMarkdownCell(r)} | ${r.liveCams} | ${liftsMarkdownCell(r.lifts)} |`);
  });
  const liftsNote = liftsFootnote(page.rows.map((r) => r.lifts));
  if (liftsNote) lines.push("", liftsNote);
  lines.push(
    "",
    "We use a current resort report for base depth when available. Other depths and new snowfall come from a SNOTEL station or a weather model. Only stations report percent of normal. Times are Mountain time. Reports without a time use the resort’s local date.",
    "",
    `Attribution: ${PUBLIC_API_ATTRIBUTION}  ·  Terms: ${baseUrl}/about#terms`,
    "",
  );
  return lines.join("\n");
}
