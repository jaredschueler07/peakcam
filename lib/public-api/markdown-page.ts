// ─────────────────────────────────────────────────────────────
// Markdown alternates: the full-page documents served at
// /resorts/{slug}/index.md and /index.md (execution plan Sprint 4).
//
// Pure functions from the public API shapes (schema.ts) to markdown text, so
// the routes are one serializer call plus one of these, and the tests build
// fixtures by hand. Every number carries its provenance in words the way the
// resort page does: a SNOTEL value names its station and elevation, a model
// value says "weather-model estimate". No Supabase, no Next.js.
//
// Sprint 5 is writing a compact per-tool builder as lib/public-api/markdown.ts
// for MCP `content`; this file is the long form and will be reconciled with it.
// ─────────────────────────────────────────────────────────────

import { SITE_URL } from "@/lib/site";
import { forecastTotals } from "@/lib/forecast/display";
import { HUB_BASE_PATH, stateHubPath, stateLabel } from "@/lib/hubs";
import type { WeatherPeriod } from "@/lib/types";
import type { SnowfallCoverage } from "@/lib/season-stats";
import type { CamTimeline } from "@/lib/cam-timeline";
import { clipDurationSeconds, recentTimelapses, type CamTimelapseClip, type CamTimelapses } from "@/lib/cam-timelapse";
import type { SnowHistoryRow } from "@/lib/mcp/types";
import { DESCRIPTION_SOURCE_LABELS, type ResortDescription } from "@/lib/resort-profile";
import { CONDITION_FIELD_NAMES, baseDepthLabel, type ConditionsContract, type Field, type FieldSource } from "@/lib/conditions-contract";
import { formatOfficialDepth } from "@/lib/depth/public";
import type { ResortConditionsView } from "./conditions";
import { seasonStatusNotes } from "./markdown";
import { schemaUrl } from "./json-schemas";
import { RESORT_SUBPAGES, emptySnowHistoryText, resortTabMarkdownPath, resortTabPath } from "@/lib/resort-pages";
import { publicApiHeaders } from "./headers";
import { STATION_SOURCES } from "@/lib/stations/index";
import type {
  CamPublic,
  Measurement,
  MeasurementSource,
  ResortLightPublic,
  ResortListPublic,
  ResortPublic,
  SeasonPublic,
} from "./schema";
import type { ForecastAccuracyPublic, ForecastPublic, MonthlyClimatologyPublic, ResortHistoryPublic, SeasonStatsPublic } from "./schema";
import { camHealthSummary, camHealthText } from "@/lib/cam-health";
import { modelLabel } from "@/lib/forecast/open-meteo-models";
import { pctOfNormalNullText } from "@/lib/resort-copy";
import { camElevationText } from "@/lib/cam-name";
import { SNOW_SCORE_LABEL } from "@/lib/rating-labels";
import { isOffSeason } from "@/lib/map-utils";
import { scoreLeadersSentence } from "@/lib/quotable";
import { betweenSeasonsText, conditionsClause, conditionsLeadLine, leadingScore, recommendationNote } from "./headline-text";

export const MARKDOWN_CONTENT_TYPE = "text/markdown; charset=utf-8";

export interface MarkdownPageOptions {
  /** Render instant for the dated line when the document carries no timestamp of its own. */
  now?: Date;
  /** Origin for site links (API, hubs, feeds). Defaults to the production www host. */
  baseUrl?: string;
  /** The stored `resorts.description` with its provenance, when the row has one (P2 plumbing). */
  description?: ResortDescription | null;
  /** The P6 conditions contract for the resort; adds the "Status and freshness" section when given. */
  conditions?: ResortConditionsView | null;
  /** Rendered timelapse clips per cam (`getResortTimelapses`), when the caller fetched them; null when the clip view is unavailable. */
  timelapses?: CamTimelapses[] | null;
}

/** "24 h clip, 96 frames (13.7 s), 2026-12-19T12:00Z to 2026-12-20T12:00Z: <url> (poster: <url>)" */
function clipLine(label: string, clip: CamTimelapseClip): string {
  const secs = clipDurationSeconds(clip.frames);
  const span = clip.startsAt && clip.endsAt ? `, ${clip.startsAt} to ${clip.endsAt}` : clip.endsAt ? `, last frame ${clip.endsAt}` : "";
  const poster = clip.posterUrl ? ` (poster: ${clip.posterUrl})` : "";
  return `${label}${clip.frames != null ? `, ${clip.frames} frames${secs != null ? ` (${secs} s)` : ""}` : ""}${span}: ${clip.url}${poster}`;
}

/** Clip lines for one cam, indented under its cam line; empty when the cam has no clip. */
function timelapseLines(cams: readonly CamTimelapses[] | null | undefined, camId: string): string[] {
  const own = cams?.find((t) => t.camId === camId);
  if (!own) return [];
  const out: string[] = [];
  if (own.current) out.push(`  - ${clipLine("Recent time-lapse (MP4)", own.current)}`);
  for (const s of own.storms) out.push(`  - ${clipLine(`Storm reel ${s.stormDate ?? ""} (MP4)`, s)}`);
  return out;
}

/**
 * Response headers for a markdown alternate: the public API set (CORS,
 * attribution, author/license Link) plus the canonical Link and a noindex so
 * the HTML page, not this document, is what search engines rank.
 */
export function markdownPageHeaders(canonicalUrl: string, options: { attribution?: string } = {}): Record<string, string> {
  return {
    ...publicApiHeaders({
      contentType: MARKDOWN_CONTENT_TYPE,
      extraLinks: [`<${canonicalUrl}>; rel="canonical"`],
      attribution: options.attribution,
    }),
    "X-Robots-Tag": "noindex",
  };
}

function mdCell(value: unknown): string {
  return String(value).replace(/\|/g, "\\|").replace(/[\r\n]+/g, " ").trim();
}

function cleanInline(value: string): string {
  return value.replace(/[\r\n]+/g, " ").trim();
}

function utcDay(iso: string | null | undefined): string {
  if (!iso) return "n/a";
  const ms = Date.parse(iso);
  return Number.isNaN(ms) ? "n/a" : new Date(ms).toISOString().slice(0, 10);
}

// ── Formatting helpers ───────────────────────────────────────

const MOUNTAIN_TIME = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Denver",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

/** "5:00 AM MT on Dec 20, 2026" — the site's data clock is Mountain Time. */
export function formatMountainTime(iso: string | Date): string {
  const d = typeof iso === "string" ? new Date(iso) : iso;
  if (Number.isNaN(d.getTime())) return "an unknown time";
  const parts = MOUNTAIN_TIME.formatToParts(d);
  const get = (type: Intl.DateTimeFormatPart["type"]) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("hour")}:${get("minute")} ${get("dayPeriod")} MT on ${get("month")} ${get("day")}, ${get("year")}`;
}

const LONG_DATE = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric", year: "numeric" });

/** "Nov 10, 2026" from a YYYY-MM-DD day; the input echoed back if it does not parse. */
function formatDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? day : LONG_DATE.format(d);
}

function inches(value: number | null | undefined): string {
  if (value == null || !Number.isFinite(value)) return "n/a";
  return `${Number.isInteger(value) ? value : Math.round(value * 10) / 10} in`;
}

function percent(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "n/a" : `${Math.round(value)}%`;
}

function feet(value: number | null | undefined): string | null {
  return value == null || !Number.isFinite(value) ? null : `${Math.round(value).toLocaleString("en-US")} ft`;
}

/** The parenthetical the resort page uses after a number: who measured it and where. */
export function sourceLabel(m: Pick<Measurement, "source" | "station"> | null | undefined): string {
  if (!m?.source) return "source unknown";
  switch (m.source) {
    case "snotel": {
      const bits = ["SNOTEL"];
      if (m.station?.name) bits.push(m.station.name);
      else if (m.station?.id) bits.push(`station ${m.station.id}`);
      const elev = feet(m.station?.elevationFt);
      if (elev) bits.push(elev);
      return bits.join(", ");
    }
    case "open_meteo":
      return "weather-model estimate";
    case "pipeline":
      return "PeakCam multi-source blend";
    case "manual":
      return "entered by hand";
    case "resort":
      return "resort-published";
  }
}

function sourceWord(source: MeasurementSource | null): string {
  return source === "snotel" ? "measured" : source === "open_meteo" ? "estimated" : "reported";
}

function camLine(cam: CamPublic): string {
  // The API field stays the operator's raw label ("11068"); text reads it as feet.
  const elevation = camElevationText(cam.elevation);
  const name = elevation ? `${cam.name} (${elevation})` : cam.name;
  const captured = cam.capturedAt
    ? `captured ${cam.capturedAt}`
    : cam.stillUrl
      ? "provider still, capture time unknown"
      : "no still image";
  const status = camHealthText(cam.embedType, cam.live).toLowerCase();
  return `- ${name}: ${status}, ${captured}, watch at ${cam.pageUrl}`;
}

function seasonLine(season: SeasonPublic): string {
  const label = season.seasonLabel ? ` (${season.seasonLabel} season)` : "";
  // audit #10: say what an open status rests on when it is not a date, and that a passed projection is unconfirmed.
  const notes = seasonStatusNotes(season, formatDay);
  const parts: string[] = [];
  if (season.openDate) {
    const verb = season.openDateKind === "confirmed" ? "opening date" : "projected opening";
    parts.push(`${verb} ${formatDay(season.openDate)}${notes.passed}`);
  }
  if (season.closingDate) parts.push(`closing ${formatDay(season.closingDate)}`);
  const all = [notes.basis, parts.join(", "), notes.today].filter(Boolean);
  const detail = all.length ? `; ${all.join("; ")}` : "";
  const src = season.sourceUrl ? ` Source: ${season.sourceUrl}` : "";
  return `Season: ${season.status}${label}${detail}, as of ${season.asOf}.${src}`;
}

function attributionBlock(canonicalUrl: string, attribution: string, license: string): string {
  return [
    `Canonical: ${canonicalUrl}`,
    "",
    `Data: ${attribution}. Cite the canonical URL when quoting these numbers.`,
    `License: ${license}`,
  ].join("\n");
}

// ── Status and freshness (P6) ────────────────────────────────

const FIELD_LABELS: Record<(typeof CONDITION_FIELD_NAMES)[number], { label: string; unit: string }> = {
  status: { label: "Status", unit: "" },
  seasonOpening: { label: "Season opening", unit: "" },
  seasonClosing: { label: "Season closing", unit: "" },
  baseDepthIn: { label: "Base depth (measured)", unit: " in" },
  operatorBaseDepthIn: { label: "Base depth (operator)", unit: " in" },
  newSnow24hIn: { label: "New snow, 24 h", unit: " in" },
  newSnow48hIn: { label: "New snow, 48 h", unit: " in" },
  sweIn: { label: "Snow water equivalent", unit: " in" },
  liftsOpen: { label: "Lifts open", unit: "" },
  liftsTotal: { label: "Lifts total", unit: "" },
  runsOpen: { label: "Runs open", unit: "" },
  runsTotal: { label: "Runs total", unit: "" },
  surface: { label: "Surface", unit: "" },
  snowQuality: { label: "Snow quality", unit: "" },
  tempF: { label: "Temperature", unit: " °F" },
  windMph: { label: "Wind", unit: " mph" },
  forecastNext48hCm: { label: "Blended forecast, next 48 h", unit: " cm" },
  percentOfNormal: { label: "Percent of normal", unit: " %" },
};

function tierCell(f: Field<unknown>): string {
  const age = f.freshness.ageHours == null ? "" : ` (${f.freshness.ageHours} h)`;
  return `${f.freshness.tier}${age}`;
}

/**
 * The "Status and freshness" section: the dated status sentence, one table
 * row per populated field with value, source, observation time and tier,
 * the verdict with its reasons, and the schema the JSON validates against.
 * With the resort's `headline`, a verdict that points the other way from the
 * Snow Score says in one sentence which rating it read.
 */
export function conditionsSection(view: ResortConditionsView, apiUrl: string, baseUrl: string = SITE_URL, headline: ResortPublic["headline"] = null): string[] {
  const c: ConditionsContract = view.contract;
  const lines: string[] = ["## Status and freshness", "", `**${c.status.value ?? "UNKNOWN"}** — ${view.sentence}`, ""];
  // For the snow-report fields the time is PeakCam's last read of the source, not the reading's own (audit #4).
  lines.push("| Field | Value | Source | Observed or last checked (UTC) | Freshness |", "| --- | --- | --- | --- | --- |");
  for (const name of CONDITION_FIELD_NAMES) {
    const f = c[name] as Field<unknown>;
    if (f.value == null) continue;
    const { label: baseLabel, unit } = FIELD_LABELS[name];
    // Before first chair a feed's "open" count is the day's plan, not lifts turning (lib/operator-day.ts).
    const label =
      name === "liftsOpen" && c.liftDay?.state === "scheduled"
        ? "Lifts marked open by the feed (before first chair; see status)"
        : name === "baseDepthIn"
          ? baseDepthLabel(f.source as FieldSource)
          : baseLabel;
    lines.push(`| ${mdCell(label)} | ${mdCell(`${String(f.value)}${unit}`)} | ${mdCell(f.source)} | ${mdCell(f.observedAt ?? "static")} | ${mdCell(tierCell(f))} |`);
  }
  const note = recommendationNote(c, headline);
  lines.push("", `Recommendable today: ${c.recommendableToday ? "yes" : "no"}. ${c.reasons.join("; ")}.${note ? ` ${note}` : ""}`);
  if (c.depthDisagreement) lines.push("", c.depthDisagreement.note);
  lines.push(
    "",
    `Tiers: live ≤ 3 h from an hourly source; recent ≤ 30 h; estimated = model value; stale > 30 h; unknown = nothing on file. Status is OPEN only on a fresh operator lift feed, a resort-confirmed opening date, a lift-feed opening recorded earlier this season, or a published closing date still ahead where no opening date is on file. Local day ${view.localDate} (${view.timeZone}). JSON: ${apiUrl}/conditions, schema ${schemaUrl("ResortConditions", baseUrl)}.`,
    "",
  );
  return lines;
}

// ── /resorts/{slug}/index.md ─────────────────────────────────

/** The dated opening sentence, in the same voice as the resort page's summary. */
export function resortSummarySentence(resort: ResortPublic, opts: MarkdownPageOptions = {}): string {
  const snow = resort.snow;
  if (!snow) {
    const when = formatMountainTime(opts.now ?? new Date());
    return `As of ${when}, PeakCam has no snow report for ${resort.name} yet.`;
  }
  const when = formatMountainTime(snow.reportedAt ?? opts.now ?? new Date());
  const src = `(${sourceLabel(snow.baseDepth.source ? snow.baseDepth : snow.newSnow24h)})`;
  const clauses: string[] = [];
  if (snow.baseDepth.value != null) clauses.push(`a ${inches(snow.baseDepth.value)} base`);
  if (snow.newSnow24h.value != null) clauses.push(`${inches(snow.newSnow24h.value)} of new snow in the last 24 hours`);
  if (snow.newSnow48h.value != null) clauses.push(`${inches(snow.newSnow48h.value)} over 48 hours`);
  let sentence: string;
  if (clauses.length === 0) {
    sentence = `As of ${when}, the latest ${sourceWord(snow.source)} report for ${resort.name} carries no depth or new-snow values ${src}.`;
  } else {
    const list = clauses.length === 1 ? clauses[0] : `${clauses.slice(0, -1).join(", ")} and ${clauses[clauses.length - 1]}`;
    // `when` is PeakCam's last read of the source; a station publishes one reading a day, so the sentence does not date the reading to it.
    sentence = snow.source === "snotel" ? `As of ${when}, the latest SNOTEL daily reading for ${resort.name} shows ${list} ${src}.` : `As of ${when}, ${resort.name} has ${list} ${src}.`;
  }
  if (snow.pctOfNormal.value != null) {
    sentence += ` Snow water equivalent is ${percent(snow.pctOfNormal.value)} of the station's 1991-2020 median for today's date.`;
  }
  if (snow.rating) {
    const tags = snow.tags.length ? `; ${snow.tags.join(", ")}` : "";
    // Beside a Snow Score the rating takes its demoted name, "Conditions today: Fair".
    sentence += ` ${conditionsClause(snow.rating, resort.headline)}${tags}.`;
  }
  if (snow.narrative) sentence += ` ${snow.narrative.replace(/\.{2,}$/, ".")}`;
  if (snow.officialDepth) {
    const o = snow.officialDepth;
    sentence += ` Official base report: ${formatOfficialDepth(o)} (${cleanInline(o.label)}, ${formatMountainTime(o.observedAt)}; ${cleanInline(o.url)}).`;
  }
  return sentence;
}

function snowTable(snow: NonNullable<ResortPublic["snow"]>): string {
  // Two times per number: the station reading's own day (day resolution, so only the day is printed; n/a for a
  // model estimate, which observes nothing) and the instant PeakCam last read the source.
  const row = (label: string, m: Measurement, fmt: (v: number | null) => string) =>
    `| ${mdCell(label)} | ${mdCell(fmt(m.value))} | ${mdCell(sourceLabel(m))} | ${mdCell(m.observedAt ? m.observedAt.slice(0, 10) : "n/a")} | ${mdCell(m.fetchedAt ?? m.measuredAt ?? "n/a")} |`;
  const officialRow = snow.officialDepth
    ? [`| Official base report | ${mdCell(formatOfficialDepth(snow.officialDepth))} | ${mdCell(`${snow.officialDepth.label} (${snow.officialDepth.url})`)} | ${mdCell(utcDay(snow.officialDepth.observedAt))} | n/a |`]
    : [];
  return [
    "| Measure | Value | Source | Observed (UTC day) | Fetched (UTC) |",
    "| --- | --- | --- | --- | --- |",
    row("Base depth", snow.baseDepth, inches),
    ...officialRow,
    row("New snow, 24 h", snow.newSnow24h, inches),
    row("New snow, 48 h", snow.newSnow48h, inches),
    row("Snow water equivalent", snow.swe, inches),
    // A missing percentage says why (audit #6b): "n/a (no station)", "n/a (under 2 in. of SWE)".
    row("Percent of normal", snow.pctOfNormal, (v) => (v == null ? pctOfNormalNullText(snow.pctOfNormalStatus, "n/a") : percent(v))),
  ].join("\n");
}

/** P7: the score tagline is dated by its own day and lists the components; the JSON link carries the 30-day history. Null without a score. */
function snowScoreLine(resort: ResortPublic): string | null {
  return resort.score ? `${SNOW_SCORE_LABEL}: ${resort.score.tagline} Algorithmic, formula ${resort.score.version}; components and 30-day history at ${resort.apiUrl}/score-components.` : null;
}

/** The headline rating under the H1, as on the page: the Snow Score, or a line saying the conditions rating stands in for it. Empty when no scores were loaded. */
function headlineBlock(resort: ResortPublic): string[] {
  const score = leadingScore(resort.headline) ? snowScoreLine(resort) : null;
  const between = score ? betweenSeasonsText(resort.season.operatingStatus) : null;
  const line = score ? `${score}${between ? ` ${resort.name} is ${between}.` : ""}` : conditionsLeadLine(resort);
  return line ? [line, ""] : [];
}

export function resortMarkdown(resort: ResortPublic, opts: MarkdownPageOptions = {}): string {
  const clips = recentTimelapses(opts.timelapses ?? [], (opts.now ?? new Date()).getTime());
  const place = stateLabel(resort.location.state);
  const snow = resort.snow;
  const lines: string[] = [
    `# ${resort.name}, ${place}: snow report and webcams`,
    "",
    ...headlineBlock(resort),
    resortSummarySentence(resort, opts),
    "",
  ];

  if (opts.description) {
    lines.push(`Description (${DESCRIPTION_SOURCE_LABELS[opts.description.source]}): ${opts.description.text}`, "");
  }

  if (snow) {
    lines.push(snowTable(snow), "");
    const extras: string[] = [];
    if (snow.trend7d.value) extras.push(`7-day trend: ${snow.trend7d.value}`);
    if (snow.outlook) extras.push(`outlook: ${snow.outlook.replace("_", " ")}`);
    if (extras.length) lines.push(`${extras.join("; ")}.`, "");
  }

  lines.push(seasonLine(resort.season), "");

  // A score that does not lead (computed with no snow report to read) stays down here, and only where the
  // opening line says the conditions rating leads: with no snow report today nothing says so, and a bare
  // "22 of 100 (poor)" would read as a verdict on the snow.
  const trailingScore = !leadingScore(resort.headline) && conditionsLeadLine(resort) ? snowScoreLine(resort) : null;
  if (trailingScore) lines.push(trailingScore, "");

  if (opts.conditions) lines.push(...conditionsSection(opts.conditions, resort.apiUrl, opts.baseUrl, resort.headline));

  if (resort.measuredNow && resort.measuredNow.length > 0) {
    lines.push("## What the instruments say", "");
    lines.push("| Band | Station | Network | Elevation | Depth | New snow | Temp | Wind | Read |", "| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    const band = { summit: "Summit", mid: "Mid-mountain", base: "Base", approach: "Approach" } as const;
    for (const m of resort.measuredNow) {
      lines.push(
        `| ${band[m.role]} | ${m.name ?? m.sourceId} | ${STATION_SOURCES[m.source].label} | ${feet(m.elevationFt) ?? "–"} | ${inches(m.snowDepthIn)} | ${inches(m.newSnowIn)} | ${m.tempF != null ? `${m.tempF} °F` : "–"} | ${m.windMph != null ? `${m.windMph} mph` : "–"} | ${formatMountainTime(m.observedAt)} |`,
      );
    }
    lines.push("", "One sensor per row at its own elevation. Daily networks (SNOTEL, GHCN-Daily) read once a day; hourly networks (NWS, ECCC, BC ASWS) carry temperature and wind, not depth.", "");
  }

  lines.push(`## Webcams (${resort.cams.length})`, "");
  if (resort.cams.length === 0) {
    lines.push("No active webcams.", "");
  } else {
    lines.push(...resort.cams.flatMap((cam) => [camLine(cam), ...timelapseLines(clips, cam.id)]), "");
    lines.push(
      "Each status reflects the last check. A camera can go online or offline between checks. A capture time is given only for frames PeakCam captured itself. Provider snapshots are served as published, and their age is unknown." +
        (clips.length ? " Timelapse clips are PeakCam renders of its own archived frames of operator-permitted cams (7 fps, 720p max). The 24 h clip is replaced every render, and storm reels are kept a year." : ""),
      "",
    );
  }

  lines.push("## Links", "");
  lines.push(`- Page: ${resort.canonicalUrl}`);
  lines.push(`- API: ${resort.apiUrl}`);
  lines.push(`- Cams API: ${resort.apiUrl}/cams`);
  lines.push(`- Timelapses API: ${resort.apiUrl}/timelapses`);
  lines.push(`- Powder feed (Atom): ${resort.canonicalUrl}/powder.xml`);
  if (resort.websiteUrl) lines.push(`- Resort website: ${resort.websiteUrl}`);
  lines.push(...subpageLinks(resort, opts.baseUrl));
  lines.push("");

  lines.push(attributionBlock(resort.canonicalUrl, resort.attribution, resort.license), "");
  return lines.join("\n");
}

/** "- Snow report: …/snow-report (markdown: …/snow-report/index.md)" for every subpage in the family. */
function subpageLinks(resort: Pick<ResortPublic, "slug">, baseUrl: string = SITE_URL): string[] {
  return RESORT_SUBPAGES.map(
    (tab) => `- ${tab.label}: ${baseUrl}${resortTabPath(resort.slug, tab.key)} (markdown: ${baseUrl}${resortTabMarkdownPath(resort.slug, tab.key)})`,
  );
}

// ── /resorts/{slug}/snow-report/index.md ─────────────────────

export interface SnowReportMarkdownExtras extends MarkdownPageOptions {
  /** `snowpack_daily` rows, newest first (the 7-day history table). */
  history: readonly SnowHistoryRow[];
  /** NWS (US) or Open-Meteo daily periods, or null when the service did not answer. */
  forecast: readonly WeatherPeriod[] | null;
  /** Unflagged on-mountain user reports in the last 48 hours. */
  userReportCount48h: number;
  /** True for station readings, false for model estimates, null for other or missing reports. */
  measured?: boolean | null;
}

function degrees(value: number | null | undefined): string {
  return value == null || !Number.isFinite(value) ? "n/a" : `${Math.round(value)}°F`;
}

function historyTable(rows: readonly SnowHistoryRow[], measured: boolean | null): string[] {
  if (!rows.length) return [emptySnowHistoryText(measured)];
  const out = ["| Date | Snow depth | SWE | Precip (accum.) | High / low | QC |", "| --- | --- | --- | --- | --- | --- |"];
  for (const r of rows) {
    out.push(
      `| ${r.date} | ${inches(r.snow_depth_in)} | ${inches(r.swe_in)} | ${inches(r.precip_accum_in)} | ${degrees(r.temp_max_f)} / ${degrees(r.temp_min_f)} | ${r.qc_flag} |`,
    );
  }
  const station = rows[0].station_id;
  out.push(
    "",
    station === "open-meteo"
      ? "Rows are weather-model estimates (Open-Meteo), one per day, written by PeakCam's model sync."
      : `Rows are daily readings from NRCS station ${station}, quality-controlled (range and spike checks; \`suspect\` rows are kept but flagged).`,
  );
  return out;
}

function forecastTable(periods: readonly WeatherPeriod[] | null, country: string): string[] {
  if (!periods || !periods.length) return ["Forecast unavailable at render time."];
  const out = ["| Day | Forecast | High / low | Est. snow | Precip chance |", "| --- | --- | --- | --- | --- |"];
  for (const p of periods) {
    const chance = p.precipProbability == null ? "n/a" : `${Math.round(p.precipProbability)}%`;
    out.push(`| ${mdCell(p.dow)} | ${mdCell(p.shortForecast)} | ${mdCell(`${degrees(p.high)} / ${degrees(p.low)}`)} | ${mdCell(inches(p.snowInches))} | ${mdCell(chance)} |`);
  }
  out.push(
    "",
    country === "US"
      ? "Source: National Weather Service point forecast. Snow amounts are keyword estimates from the forecast text, not a quantitative precipitation forecast."
      : "Source: Open-Meteo model forecast for the resort's coordinates. Snow amounts are model estimates. Weather data by Open-Meteo.com (CC BY 4.0, https://open-meteo.com).",
  );
  return out;
}

export function snowReportMarkdown(resort: ResortPublic, extras: SnowReportMarkdownExtras): string {
  const base = extras.baseUrl ?? SITE_URL;
  const canonical = `${base}${resortTabPath(resort.slug, "snow-report")}`;
  const snow = resort.snow;
  const measured = extras.measured !== undefined ? extras.measured : snow?.source === "snotel" ? true : snow?.source === "open_meteo" ? false : null;
  const lines: string[] = [
    `# ${resort.name} snow report${measured == null ? "" : measured ? ": measured conditions" : ": model-estimated conditions"}`,
    "",
    ...headlineBlock(resort),
    resortSummarySentence(resort, extras),
    "",
  ];
  if (snow) {
    lines.push("## Today's numbers", "", snowTable(snow), "");
    const extrasLine: string[] = [];
    if (snow.trend7d.value) extrasLine.push(`7-day trend: ${snow.trend7d.value}`);
    if (snow.outlook) extrasLine.push(`outlook: ${snow.outlook.replace("_", " ")}`);
    if (extrasLine.length) lines.push(`${extrasLine.join("; ")}.`, "");
  } else {
    lines.push("## Today's numbers", "", "No snow report yet this season.", "");
  }
  lines.push(seasonLine(resort.season), "");
  if (extras.conditions) lines.push(...conditionsSection(extras.conditions, resort.apiUrl, base, resort.headline));
  lines.push(`## Last ${extras.history.length || 7} days`, "", ...historyTable(extras.history, measured), "");
  lines.push("## Forecast", "", ...forecastTable(extras.forecast, resort.location.country), "");
  const n = extras.userReportCount48h;
  lines.push(
    "## On-mountain reports",
    "",
    n === 0
      ? "No user-submitted conditions reports in the last 48 hours."
      : `${n} user-submitted conditions report${n === 1 ? "" : "s"} in the last 48 hours; read them on the resort page.`,
    "",
  );
  const station = snow?.baseDepth.station ?? snow?.newSnow24h.station;
  lines.push("## Links", "");
  lines.push(`- Resort page: ${resort.canonicalUrl}`);
  lines.push(...subpageLinks(resort, base));
  lines.push(`- API: ${resort.apiUrl}`);
  lines.push(`- Powder feed (Atom): ${resort.canonicalUrl}/powder.xml`);
  lines.push(
    measured
      ? `- How the station is read: ${base}/methodology#snotel${station ? ` (station ${station.id}${station.name ? `, ${station.name}` : ""})` : ""}`
      : measured === false
        ? `- How model estimates work: ${base}/methodology#limits`
        : `- How PeakCam reports snow: ${base}/methodology`,
  );
  lines.push("");
  lines.push(attributionBlock(canonical, resort.attribution, resort.license), "");
  return lines.join("\n");
}

// ── /resorts/{slug}/webcams/index.md ─────────────────────────

export interface WebcamsMarkdownExtras extends MarkdownPageOptions {
  /** camId → still-archive timeline (only cams with frames on tape). */
  timelines: Readonly<Record<string, CamTimeline>>;
}

function timelineLines(timeline: CamTimeline | undefined): string[] {
  if (!timeline) return [];
  const out: string[] = [];
  if (timeline.frames.length) {
    out.push(`  - Last ${timeline.hours} h on tape (${timeline.frames.length} frame${timeline.frames.length === 1 ? "" : "s"}):`);
    for (const f of timeline.frames) {
      const snow = f.snow24hAtCapture == null ? "" : `, ${inches(f.snow24hAtCapture)} new in 24 h at capture`;
      out.push(`    - ${f.capturedAt}${snow}: ${f.url}`);
    }
  }
  if (timeline.lastStorm) {
    const s = timeline.lastStorm;
    out.push(`  - Last storm on tape: ${s.capturedAt}${s.snow24hAtCapture == null ? "" : ` (${inches(s.snow24hAtCapture)} in 24 h)`}: ${s.url}`);
  }
  return out;
}

export function webcamsMarkdown(resort: ResortPublic, extras: WebcamsMarkdownExtras): string {
  const clips = recentTimelapses(extras.timelapses ?? [], (extras.now ?? new Date()).getTime());
  const base = extras.baseUrl ?? SITE_URL;
  const canonical = `${base}${resortTabPath(resort.slug, "webcams")}`;
  const cams = resort.cams;
  const lines: string[] = [`# ${resort.name} webcams: ${cams.length} cam${cams.length === 1 ? "" : "s"}`, ""];
  lines.push(camHealthSummary(resort.name, cams, formatMountainTime), "");
  if (cams.length > 0) {
    for (const cam of cams) {
      lines.push(camLine(cam), ...timelapseLines(clips, cam.id), ...timelineLines(extras.timelines[cam.id]));
    }
    lines.push(
      "",
      "Each status reflects the last check. A camera can go online or offline between checks. Frames on tape are PeakCam's own captures (every 15 minutes) of cams whose operators allow archiving. Provider snapshots are served as published, and their age is unknown." +
        (clips.length ? " Timelapse clips are rendered from those frames (H.264, 7 fps, 720p max, at most 3 MB). The 24 h clip is replaced every render, and storm reels are kept a year." : ""),
      "",
    );
  }
  lines.push("## Links", "");
  lines.push(`- Resort page: ${resort.canonicalUrl}`);
  lines.push(...subpageLinks(resort, base));
  lines.push(`- Cams API: ${resort.apiUrl}/cams`);
  lines.push(`- Timelapses API: ${resort.apiUrl}/timelapses`);
  if (resort.websiteUrl) lines.push(`- Resort website: ${resort.websiteUrl}`);
  lines.push("");
  lines.push(attributionBlock(canonical, resort.attribution, resort.license), "");
  return lines.join("\n");
}

// ── /index.md ────────────────────────────────────────────────

const num = (v: number | null | undefined) => (v == null || !Number.isFinite(v) ? -Infinity : v);

/** Resorts with a measured (SNOTEL) 24 h value above zero, most snow first, at most `limit`. */
export function topMeasured24h(list: ResortListPublic, limit = 10): ResortLightPublic[] {
  return list.resorts
    .filter((r) => r.snow?.source === "snotel" && r.snow.newSnow24h != null && r.snow.newSnow24h > 0)
    .sort(
      (a, b) =>
        num(b.snow!.newSnow24h) - num(a.snow!.newSnow24h) ||
        num(b.snow!.newSnow48h) - num(a.snow!.newSnow48h) ||
        num(b.snow!.baseDepth) - num(a.snow!.baseDepth) ||
        a.name.localeCompare(b.name, "en"),
    )
    .slice(0, limit);
}

/**
 * Resorts with a leading Snow Score, highest first, at most `limit`. A resort
 * the list calls pre-season or closed for the season is left out, as on the
 * homepage strip: its score can be high before a lift turns. So is one out of
 * season for its hemisphere on the list's own day (the strip's other gate):
 * most resorts have no closing date on file, so in July their status is
 * "unknown", or still "open", and only the calendar rules them out.
 */
export function topSnowScores(list: ResortListPublic, limit = 10): ResortLightPublic[] {
  const listed = new Date(list.generatedAt);
  const day = Number.isNaN(listed.getTime()) ? new Date() : listed;
  return list.resorts
    .filter((r) => leadingScore(r.headline) && r.operatingStatus !== "PRE_SEASON" && r.operatingStatus !== "OFF_SEASON" && !isOffSeason(r.location.lat, day))
    .sort((a, b) => b.headline!.score! - a.headline!.score! || a.name.localeCompare(b.name, "en"))
    .slice(0, limit);
}

/** "## Best Snow Scores today" for the index document; empty when no resort has one (or no scores were loaded). */
function snowScoresSection(list: ResortListPublic, base: string): string[] {
  const top = topSnowScores(list);
  if (!top.length) return [];
  const leaders = top.map((r) => ({ name: r.name, slug: r.slug, score: r.headline!.score!, date: r.headline!.date ?? "" }));
  return [
    `## Best ${SNOW_SCORE_LABEL}s today`,
    "",
    `${scoreLeadersSentence(leaders).text} The ${SNOW_SCORE_LABEL} (0 to 100) is the rating PeakCam leads with: ${base}/methodology#headline`,
    "",
    `| # | Resort | ${SNOW_SCORE_LABEL} | 24 h | Base | Markdown |`,
    "| --- | --- | --- | --- | --- | --- |",
    ...top.map(
      (r, i) =>
        `| ${i + 1} | [${r.name}](${r.canonicalUrl}), ${stateLabel(r.location.state)} | ${r.headline!.score} (${r.headline!.rating}) | ${snowCell(r, "newSnow24h")} | ${snowCell(r, "baseDepth")} | ${r.canonicalUrl}/index.md |`,
    ),
    "",
    `Resorts that are pre-season, closed for the season or out of season are left out. Every resort by ${SNOW_SCORE_LABEL}: ${base}/api/v1/snow-report?sort=score`,
    "",
  ];
}

/** An inches cell that marks a model number: this table mixes station-measured and model-estimated resorts. */
function snowCell(r: ResortLightPublic, key: "newSnow24h" | "baseDepth"): string {
  const value = r.snow?.[key];
  return value == null ? "n/a" : `${inches(value)}${r.snow!.source === "open_meteo" ? " (model)" : ""}`;
}

export function indexMarkdown(list: ResortListPublic, opts: MarkdownPageOptions = {}): string {
  const base = opts.baseUrl ?? SITE_URL;
  const when = formatMountainTime(list.generatedAt || opts.now || new Date());
  const measured = list.resorts.filter((r) => r.snow?.source === "snotel");
  const top = topMeasured24h(list);
  const leader = top[0];

  const dated = leader
    ? `As of ${when}, ${top.length === 10 ? "at least 10" : top.length} of ${measured.length} station-measured resorts report new snow in the last 24 hours; the most is ${inches(leader.snow!.newSnow24h)} at ${leader.name}, ${stateLabel(leader.location.state)} (SNOTEL).`
    : `As of ${when}, none of the ${measured.length} station-measured resorts reports new snow in the last 24 hours.`;

  const lines: string[] = [
    "# PeakCam: ski resort snow reports and live webcams",
    "",
    `> Snow reports and live webcams for ${list.count} ski resorts across North and South America. Where a resort has an assigned NRCS SNOTEL/SCAN station its numbers are sensor telemetry, quality-controlled and synced every six hours; resorts without one use weather-model estimates and are labelled as such.`,
    "",
    dated,
    "",
    ...snowScoresSection(list, base),
    "## Most new snow in the last 24 hours (measured only)",
    "",
  ];

  if (top.length) {
    lines.push("| # | Resort | 24 h | 48 h | Base | Markdown |", "| --- | --- | --- | --- | --- | --- |");
    top.forEach((r, i) => {
      lines.push(
        `| ${i + 1} | [${r.name}](${r.canonicalUrl}), ${stateLabel(r.location.state)} | ${inches(r.snow!.newSnow24h)} | ${inches(r.snow!.newSnow48h)} | ${inches(r.snow!.baseDepth)} | ${r.canonicalUrl}/index.md |`,
      );
    });
  } else {
    lines.push("No measured new snow in the last 24 hours.");
  }
  lines.push("", `Full ranking, including model-estimated resorts: ${base}/api/v1/powder?window=24h`, "");

  // State hubs: the same groups as /ski-cams, counted from the list itself.
  const byState = new Map<string, number>();
  for (const r of list.resorts) byState.set(r.location.state, (byState.get(r.location.state) ?? 0) + 1);
  const states = [...byState.entries()].sort((a, b) => b[1] - a[1] || stateLabel(a[0]).localeCompare(stateLabel(b[0]), "en"));
  lines.push("## Resorts by state, province and country", "");
  lines.push(`Each hub lists its resorts ranked by base depth with live cams. Index: ${base}${HUB_BASE_PATH}`, "");
  for (const [code, count] of states) {
    lines.push(`- [${stateLabel(code)}](${base}${stateHubPath(code)}): ${count} resort${count === 1 ? "" : "s"}`);
  }
  lines.push("");

  lines.push("## Per-resort documents", "");
  lines.push(`- Markdown: ${base}/resorts/{slug}/index.md`);
  lines.push(`- JSON: ${base}/api/v1/resorts/{slug} (cams at /cams)`);
  lines.push(`- Powder feed (Atom): ${base}/resorts/{slug}/powder.xml`);
  lines.push(`- HTML page: ${base}/resorts/{slug}`);
  lines.push("", `Slugs: ${base}/api/v1/resorts`, "");

  lines.push("## Machine-readable entry points", "");
  lines.push(`- API base: ${base}/api/v1`);
  lines.push(`- OpenAPI 3.1: ${base}/api/v1/openapi.json`);
  lines.push(`- API catalog (RFC 9727): ${base}/.well-known/api-catalog`);
  lines.push(`- llms.txt: ${base}/llms.txt`);
  lines.push(`- Sitemap: ${base}/sitemap.xml`);
  lines.push("");

  lines.push(attributionBlock(`${base}/`, list.attribution, list.license), "");
  return lines.join("\n");
}

// ── P5: /resorts/{slug}/history/index.md ─────────────────────


function inchesMd(value: number | null | undefined): string {
  if (value == null) return "–";
  const r = Math.round(value * 10) / 10;
  return `${Number.isInteger(r) ? r : r.toFixed(1)} in`;
}

/**
 * The history page as one markdown document: the dated season sentence,
 * the season-to-date numbers on both baselines, the current curve at
 * month ends against the band, the past-seasons table and the monthly
 * climatology. Every number is the API's; nothing is recomputed here.
 */
export function historyMarkdown(history: ResortHistoryPublic, stats: SeasonStatsPublic, monthly: MonthlyClimatologyPublic, coverage: SnowfallCoverage): string {
  const p = stats.percentOfNormal;
  const station = history.station ? `${history.station.name ?? history.station.id}${history.station.elevationFt ? `, ${Math.round(history.station.elevationFt).toLocaleString("en-US")} ft` : ""}` : null;
  const sourceLine = !stats.daysMeasured && !history.pastSeasons.length
    ? "No daily record yet."
    : history.source === "snotel"
      ? `Source: NRCS SNOTEL station ${station ?? history.station?.id} (measured, quality-controlled by PeakCam, synced every 6 h). Daily new snow = positive change in station depth, a floor on what fell.`
      : history.source === "open_meteo"
        ? "Source: Open-Meteo weather-model daily estimates. Weather data by Open-Meteo.com."
        : "No daily record yet.";
  // "Measured" is said of station days only; an Open-Meteo curve is a model estimate; with no daily record (source null) neither is said.
  const [daysWord, curveHeader] =
    history.source === "snotel" ? ["measured", "Measured so far"] : history.source === "open_meteo" ? ["of model data", "Model estimate so far"] : ["on file", "Snowfall so far"];
  const bandAt = (day: number) => history.curve.band.find((b) => b.dayOfSeason === day);
  const points = history.curve.points.filter((pt) => coverage.dates.has(pt.date));
  const monthEnds = points.filter((pt, i, arr) => i === arr.length - 1 || pt.date.slice(0, 7) !== arr[i + 1].date.slice(0, 7));
  const lines: string[] = [
    `# ${history.name} snow history, season ${history.season.label}`,
    "",
    `Canonical page: ${history.pageUrl}  ·  Resort: ${history.canonicalUrl}  ·  JSON: ${history.apiUrl}`,
    "",
    stats.sentence,
    "",
    sourceLine,
    "",
    "## This season to date",
    "",
  ];
  if (stats.daysMeasured && monthEnds.length) {
    lines.push(
      `- Snow since ${history.season.startDate}: ${inchesMd(stats.seasonToDateIn)} (${stats.daysMeasured} days ${daysWord}, ${stats.snowDays} snow days, ${stats.powderDays} powder days at ≥ ${stats.powderDayThresholdIn} in)`,
      `- Base now: ${inchesMd(stats.currentBaseIn)}${stats.deepestBase ? `; deepest ${inchesMd(stats.deepestBase.depthIn)} on ${stats.deepestBase.date}` : ""}`,
      p.thirtyYear != null
        ? `- Percent of normal to date: ${p.thirtyYear}% of the ${p.normalYears ?? 30}-winter mean (${inchesMd(p.normalToDateIn)})${p.recentDecade != null ? `; ${p.recentDecade}% of the last ${p.recentYears ?? 10} winters (${inchesMd(p.recentNormalToDateIn)})` : ""}`
        : "- Percent of normal: not available (no station normal)",
      ...(p.baselineNote ? [`- ${p.baselineNote}`] : []),
      stats.lastYear
        ? `- Same day last season (${stats.lastYear.season.label}): ${inchesMd(stats.lastYear.seasonToDateIn)}, ${stats.lastYear.powderDays} powder days${stats.lastYear.baseOnSameDayIn != null ? `, base ${inchesMd(stats.lastYear.baseOnSameDayIn)}` : ""}; this season ${stats.lastYear.diffIn >= 0 ? "+" : ""}${stats.lastYear.diffIn} in`
        : "- No comparable snowfall data for last season",
      coverage.last7Days < 7 || coverage.prior7Days < 7
        ? "- Trend unavailable until both weeks have daily snowfall data."
        : `- Trend: ${stats.trend.direction} (last 7 days ${inchesMd(stats.trend.last7In)}, the 7 before ${inchesMd(stats.trend.prior7In)})`,
      "",
      "## Season curve vs normal",
      "",
    );
    lines.push(`| Date | Day | ${curveHeader} | 30-winter mean | p25–p75 | Last 10 winters |`, "| --- | --- | --- | --- | --- | --- |");
    for (const pt of monthEnds) {
      const b = bandAt(pt.dayOfSeason);
      lines.push(`| ${pt.date} | ${pt.dayOfSeason} | ${inchesMd(pt.cumulativeIn)} | ${b ? inchesMd(b.meanIn) : "–"} | ${b ? `${inchesMd(b.p25In)} – ${inchesMd(b.p75In)}` : "–"} | ${b?.recentMeanIn != null ? inchesMd(b.recentMeanIn) : "–"} |`);
    }
    lines.push("", `Full daily curve (${history.curve.points.length} points) and the band for days 1–273: ${history.apiUrl}`);
  } else {
    if (stats.currentBaseIn != null && stats.asOf) lines.push(`- Base on ${stats.asOf}: ${inchesMd(stats.currentBaseIn)}`);
    lines.push(`Season totals and the chart will appear once daily snowfall is available. [View the snow report](${history.canonicalUrl}/snow-report).`);
  }
  lines.push("", `## Past seasons (${history.pastSeasons.length})`, "");
  if (history.pastSeasons.length) {
    lines.push("| Season | Snowfall | % of normal | Snow days | Powder days | Biggest storm | Deepest base | ENSO |", "| --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const s of history.pastSeasons) {
      lines.push(
        `| ${s.season.label} | ${inchesMd(s.totalIn)} | ${s.percentOfNormal != null ? `${s.percentOfNormal}%` : "–"} | ${s.snowDays} | ${s.powderDays} | ${s.maxStorm ? `${inchesMd(s.maxStorm.totalIn)} (${s.maxStorm.start}${s.maxStorm.days > 1 ? ` to ${s.maxStorm.end}` : ""})` : "–"} | ${s.deepestBase ? `${inchesMd(s.deepestBase.depthIn)} (${s.deepestBase.date})` : "–"} | ${s.enso ? `${s.enso.label} (ONI ${s.enso.oni > 0 ? "+" : ""}${s.enso.oni})` : "–"} |`,
      );
    }
    lines.push("", "Weekly cumulative totals per season are in the JSON (`pastSeasons[].weeklyCumulativeIn`).");
  } else {
    lines.push("No past seasons on file yet.");
  }
  lines.push("", "## Monthly climatology", "");
  if (monthly.available) {
    lines.push("| Month | Avg snowfall (30 winters) | Last 10 winters | Snow days | Avg depth | Biggest storm | Winters |", "| --- | --- | --- | --- | --- | --- | --- |");
    for (const m of monthly.months.filter((x) => x.thirtyYear.yearsTracked > 0 || x.recentDecade.yearsTracked > 0)) {
      lines.push(
        `| ${m.label} | ${inchesMd(m.thirtyYear.avgSnowfallIn)} | ${inchesMd(m.recentDecade.avgSnowfallIn)}${m.recentVsThirtyPct != null ? ` (${m.recentVsThirtyPct}%)` : ""} | ${m.thirtyYear.avgSnowDays ?? "–"} | ${inchesMd(m.thirtyYear.avgDepthIn)} | ${m.thirtyYear.maxStormIn != null ? `${inchesMd(m.thirtyYear.maxStormIn)} (${m.thirtyYear.maxStormStart})` : "–"} | ${m.thirtyYear.yearsTracked} |`,
      );
    }
    for (const m of monthly.months.filter((x) => x.baselineNote)) lines.push(`- ${m.label}: ${m.baselineNote}`);
  }
  lines.push(monthly.note, "", `Methodology: ${SITE_URL}/methodology#history  ·  Attribution: PeakCam (https://www.peakcam.io), SNOTEL data: USDA NRCS  ·  Terms: ${SITE_URL}/about#terms`, "");
  return lines.join("\n");
}

// ── /resorts/{slug}/snow-forecast/index.md ───────────────────

export interface ForecastMarkdownInput {
  /** The blended document for the summit point (or whatever point the resort has). */
  summit: ForecastPublic;
  /** The base point when the resort has both; null when it does not. */
  base: ForecastPublic | null;
  accuracy: ForecastAccuracyPublic;
  pageUrl: string;
}

function tempsMd(day: { tempMaxF: number | null; tempMinF: number | null }): string {
  if (day.tempMaxF == null && day.tempMinF == null) return "–";
  return `${day.tempMaxF ?? "–"}° / ${day.tempMinF ?? "–"}°`;
}

function blendTableMd(doc: ForecastPublic): string[] {
  if (!doc.available || !doc.summary) return [doc.note ?? "No current model run stored for this point."];
  const s = doc.summary;
  const totals = forecastTotals(doc.daily, s).map(t => `${t.span} · ${inchesMd(t.inches)}`).join(" / ");
  const lines = [
    `Issued ${formatMountainTime(s.issuedAt)} · ${s.models.map(modelLabel).join(", ")} · ${totals}${s.peak ? ` · peak ${inchesMd(s.peak.in)} on ${s.peak.date}` : ""}`,
    "",
    "| Date | Snow (median) | Low – high (p25–p75) | High / low °F | Precip % | Gust mph | Models |",
    "| --- | --- | --- | --- | --- | --- | --- |",
  ];
  for (const d of doc.daily) {
    lines.push(`| ${d.date} | ${inchesMd(d.snowfallIn)} | ${inchesMd(d.snowfallLoIn)} – ${inchesMd(d.snowfallHiIn)} | ${tempsMd(d)} | ${d.precipProb ?? "–"} | ${d.windGustMph ?? "–"} | ${d.modelCount} |`);
  }
  return lines;
}

function byModelMd(doc: ForecastPublic): string[] {
  if (!doc.available || !doc.byModel.length) return [];
  const dates = doc.daily.map((d) => d.date);
  const lines = [
    `| Model | Issued | Horizon | ${dates.map((d) => d.slice(5)).join(" | ")} |`,
    `| --- | --- | --- | ${dates.map(() => "---").join(" | ")} |`,
  ];
  for (const run of doc.byModel) {
    const byDate = new Map(run.days.map((d) => [d.date, d.snowfallCm]));
    const cells = dates.map((date) => {
      const cm = byDate.get(date);
      return cm == null ? "–" : String(Math.round(cm * 10) / 10);
    });
    lines.push(`| ${modelLabel(run.model)} | ${formatMountainTime(run.issuedAt)} | ${run.horizonDays} d | ${cells.join(" | ")} |`);
  }
  lines.push("", "Per-model values are snowfall in cm per day as the provider stores them; a dash means the model does not reach that day.");
  return lines;
}

/** The forecast subpage as markdown: the blend at each point, every model run, and the verification table. */
export function forecastMarkdown(input: ForecastMarkdownInput): string {
  const { summit, base, accuracy, pageUrl } = input;
  const apiUrl = `${summit.canonicalUrl.replace("/resorts/", "/api/v1/resorts/")}/forecast`;
  const lines: string[] = [
    `# ${summit.name} snow forecast${summit.daily.length ? `, ${summit.daily.length}-day multi-model blend` : ""}`,
    "",
    `Canonical page: ${pageUrl}  ·  Resort: ${summit.canonicalUrl}  ·  JSON: ${apiUrl}  ·  Accuracy JSON: ${apiUrl}-accuracy`,
    "",
    summit.method,
    "",
    `## Blend at the ${summit.point}`,
    "",
    ...blendTableMd(summit),
  ];
  if (base) {
    lines.push("", `## Blend at the ${base.point}`, "", ...blendTableMd(base));
  }
  const models = byModelMd(summit);
  if (models.length) lines.push("", `## Every model, ${summit.point} point`, "", ...models);
  lines.push("", `## How the models have verified here (${accuracy.periodDays} days)`, "");
  if (accuracy.models.length) {
    lines.push(
      `Truth: ${accuracy.truthBasis === "snotel" ? `24 h depth change at ${accuracy.station?.name ?? accuracy.station?.id ?? "the resort's SNOTEL station"}` : "no measured series"}; ${accuracy.measuredDays} measured days${accuracy.scoredPoint ? `; graded at the ${accuracy.scoredPoint} point` : ""}.`,
      "",
      "| Rank | Model | Day-1 MAE cm | Day-3 MAE cm | Day-7 MAE cm | Bias ratio | Samples |",
      "| --- | --- | --- | --- | --- | --- | --- |",
    );
    for (const m of accuracy.models) {
      lines.push(`| ${m.rank ?? "–"} | ${modelLabel(m.model)} | ${m.day1Mae ?? "–"} | ${m.day3Mae ?? "–"} | ${m.day7Mae ?? "–"} | ${m.biasRatio ?? "–"} | ${m.samples ?? "–"} |`);
    }
    lines.push("", accuracy.method);
  } else {
    lines.push(accuracy.measuredDays > 0 ? "No scores computed yet; the scorer runs daily once a model run has been graded against a measured day." : "No measured snow series at this resort, so the models cannot be verified here.");
  }
  const credit = summit.credits[0];
  lines.push("", `Weather data by Open-Meteo.com (${credit?.license ?? "CC BY 4.0"}, ${credit?.url ?? "https://open-meteo.com"}). Methodology: ${SITE_URL}/methodology#forecast  ·  Attribution: PeakCam (${SITE_URL})  ·  Terms: ${SITE_URL}/about#terms`, "");
  return lines.join("\n");
}
