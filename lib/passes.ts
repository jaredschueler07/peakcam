// ─────────────────────────────────────────────────────────────
// Season-pass pages (parity plan P10): /passes/{pass} lists every resort on
// PeakCam whose profile names the pass (resorts.passes, from the official
// pass resort lists in data/resort-profiles.csv) with today's measured
// numbers. Pure: no Next.js, no database, no Date.now.
// ─────────────────────────────────────────────────────────────

import type { ResortWithData, SeasonPass } from "./types";
import { PASS_LABELS, SEASON_PASSES, profilePasses } from "./resort-profile";
import { datedMarkdownCell, hasSnowBase, liftsMarkdownCell, measuredRow, rankByBase, rowBaseText, snowHubSentence, sourceMarkdownCell, type MeasuredRow } from "./snow-hubs";
import { inches, type Quotable } from "./quotable";
import { stateLabel } from "./hubs";
import { SITE_URL } from "./site";
import { PUBLIC_API_ATTRIBUTION } from "./public-api/headers";
import { liftsFootnote, type HubLiftsIndex } from "./hub-lifts";

export const PASS_BASE_PATH = "/passes";

export interface PassInfo {
  pass: SeasonPass;
  label: PassLabel;
  /** The pass operator's site, for sameAs and the outbound link. */
  url: string;
  /** One line on what the pass is, written here, not copied from the operator. */
  blurb: string;
}

type PassLabel = (typeof PASS_LABELS)[SeasonPass];

export const PASS_INFO: Record<SeasonPass, PassInfo> = {
  ikon: { pass: "ikon", label: PASS_LABELS.ikon, url: "https://www.ikonpass.com", blurb: "Alterra Mountain Company's multi-resort pass; access rules (unlimited, 5- or 7-day, blackout dates) differ by resort and pass tier." },
  epic: { pass: "epic", label: PASS_LABELS.epic, url: "https://www.epicpass.com", blurb: "Vail Resorts' multi-resort pass; Epic Local and the day products carry blackout dates and limited days at some resorts." },
  "mountain-collective": { pass: "mountain-collective", label: PASS_LABELS["mountain-collective"], url: "https://mountaincollective.com", blurb: "Two days at each partner resort plus discounted extra days, with no blackout dates." },
  indy: { pass: "indy", label: PASS_LABELS.indy, url: "https://www.indyskipass.com", blurb: "Two days at each independent partner resort; some partners have blackout dates on the base pass." },
  power: { pass: "power", label: PASS_LABELS.power, url: "https://www.powerpass.com", blurb: "Mountain Capital Partners' pass for its own resorts in the Southwest and Mexico, plus partner days." },
};

export function isSeasonPassSlug(value: string): value is SeasonPass {
  return (SEASON_PASSES as readonly string[]).includes(value);
}

export function passPath(pass: SeasonPass): string {
  return `${PASS_BASE_PATH}/${pass}`;
}

export function passMarkdownPath(pass: SeasonPass): string {
  return `${passPath(pass)}/index.md`;
}

export interface PassPage {
  info: PassInfo;
  rows: MeasuredRow[];
  count: number;
  reported: number;
  /** Distinct states/provinces/countries the pass's resorts sit in, labelled. */
  places: string[];
  asOf: string | null;
  sentence: Quotable;
  pageUrl: string;
  markdownUrl: string;
}

/** Resorts whose profile names the pass, ranked by base. Empty when the profiles have not been imported. */
export function resortsOnPass(resorts: readonly ResortWithData[], pass: SeasonPass): ResortWithData[] {
  return resorts.filter((r) => profilePasses(r.passes).includes(pass));
}

export function buildPassPage(pass: SeasonPass, resorts: readonly ResortWithData[], baseUrl: string = SITE_URL, lifts: HubLiftsIndex = {}, now: Date = new Date()): PassPage {
  const info = PASS_INFO[pass];
  const members = resortsOnPass(resorts, pass);
  const rows = rankByBase(members.map((r) => measuredRow(r, lifts, now)));
  const reported = rows.filter((r) => r.source || r.officialDepth);
  const places = [...new Set(members.map((r) => stateLabel(r.state)))].sort((a, b) => a.localeCompare(b, "en"));
  const sentence = snowHubSentence(rows, { where: `among ${info.label} resorts`, group: info.label });
  return {
    info,
    rows,
    count: rows.length,
    reported: reported.length,
    places,
    asOf: sentence.asOf,
    sentence,
    pageUrl: `${baseUrl}${passPath(pass)}`,
    markdownUrl: `${baseUrl}${passMarkdownPath(pass)}`,
  };
}

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Ikon Pass Snow Report — 38 Resorts, Measured Base & Webcams | PeakCam" */
export function passTitle(page: Pick<PassPage, "info" | "count">): string {
  return `${page.info.label} Snow Report — ${plural(page.count, "Resort")}, Measured Base & Webcams | PeakCam`;
}

export function passDescription(page: Pick<PassPage, "info" | "count" | "rows" | "places">): string {
  const lead = page.rows.find(hasSnowBase);
  const leadBase = lead ? rowBaseText(lead) : null;
  const where = page.places.length ? ` across ${page.places.length === 1 ? page.places[0] : `${page.places.length} states and provinces`}` : "";
  const head = `Today's snow at the ${page.count} ${page.info.label} resorts PeakCam tracks${where}: base depth from fresh resort reports where available, station base depth and new snow from NRCS SNOTEL where one exists, weather-model estimates elsewhere, dated to the latest check, with live webcams.`;
  if (!lead || !leadBase) return head;
  // No period after rowBaseText(): it already ends with the one in "in.".
  const suffix = lead.officialDepth ? " (resort-reported)." : lead.depth.isEstimated ? " (model estimate)." : "";
  return `${head} Deepest base right now: ${lead.name}, ${leadBase}${suffix}`;
}

/**
 * The line under a pass card on /passes: "Deepest base: Alta Ski Area, 60 in."
 * Resort-reported and weather-model leads say so. Null when no resort on the
 * pass has snow on the ground. rowBaseText() already ends with the period of
 * "in.", so only the parenthetical source note adds one.
 */
export function passLeadLine(page: Pick<PassPage, "rows">): string | null {
  const lead = page.rows.find(hasSnowBase);
  const baseText = lead ? rowBaseText(lead) : null;
  if (!lead || !baseText) return null;
  const suffix = lead.officialDepth ? " (resort-reported)." : lead.depth.isEstimated ? " (model estimate)." : "";
  return `Deepest base: ${lead.name}, ${baseText}${suffix}`;
}

function cell(v: number | null): string {
  return v == null ? "–" : inches(v);
}

/** The pass page as one markdown document for agents (the HTML page's rel=alternate). */
export function passMarkdown(page: PassPage, baseUrl: string = SITE_URL): string {
  const lines: string[] = [
    `# ${page.info.label} snow report, ${plural(page.count, "resort")} on PeakCam`,
    "",
    `Canonical page: ${page.pageUrl}  ·  Pass operator: ${page.info.url}  ·  All passes: ${baseUrl}${PASS_BASE_PATH}`,
    "",
    page.sentence.text,
    "",
    `${page.info.blurb} Membership here comes from the operator's published resort list; PeakCam does not sell passes or know your pass tier.`,
    "",
    "| # | Resort | State | Base | New 24 h | New 48 h | Source | Dated | Cams | Lifts open (operator feed) |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];
  page.rows.forEach((r, i) => {
    lines.push(`| ${i + 1} | [${r.name}](${baseUrl}/resorts/${r.slug}) | ${stateLabel(r.state)} | ${rowBaseText(r) ?? "–"} | ${cell(r.new24In)} | ${cell(r.new48In)} | ${sourceMarkdownCell(r)} | ${datedMarkdownCell(r)} | ${r.liveCams} | ${liftsMarkdownCell(r.lifts)} |`);
  });
  const liftsNote = liftsFootnote(page.rows.map((r) => r.lifts));
  if (liftsNote) lines.push("", liftsNote);
  if (!page.rows.length) lines.push("", "No resort on PeakCam currently names this pass; the profile import fills the column.");
  lines.push("", `Attribution: ${PUBLIC_API_ATTRIBUTION}  ·  Terms: ${baseUrl}/about#terms`, "");
  return lines.join("\n");
}
