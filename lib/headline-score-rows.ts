// ─────────────────────────────────────────────────────────────
// Stored Snow Score rows → the light scores the headline verdict reads.
//
// Pure converters: no database, no clock. A page gets the light index from
// loadHeadlineScores() (lib/headline-scores.ts, which re-exports these) and
// hands it to its client component; the client asks lib/headline-rating.ts
// for each resort's verdict. The light index is about 28 KB for 318 resorts
// (8 KB gzipped). The raw rows carry every component's basis text (about
// 241 KB) and must never be passed to a client component.
//
// Two things are decided here because they need the stored components:
//  - a row scored with no snow report is not a verdict. It can earn forecast
//    and status points only (30 at most), so it would read "poor snow" when
//    it means "no data"; the resort falls back to its conditions rating.
//  - the operating status the score counted, for the caption beside the chip
//    ("Snow Score · Pre-season"). Only the two season-scale statuses are
//    passed on: a day-scale one (closed today, open) can be stale by the next
//    morning's page, and "status unknown" is most of the catalogue.
//
// This file must not import lib/supabase.ts, in any form: the API serializer
// (lib/public-api/serialize.ts) may import it, and that module is in a client
// component's graph. It does import lib/score.ts, so it is not for client
// components either; the client-safe half is lib/headline-rating.ts.
// ─────────────────────────────────────────────────────────────

import type { ResortStatus } from "@/lib/conditions-contract";
import type { HeadlineScoreIndex, HeadlineScoreInput, HeadlineStatus } from "@/lib/headline-rating";
import { STATUS_POINTS, scoreRating, statusComponent } from "@/lib/score";
import type { ResortScoreRow } from "@/lib/types";

/** The stored basis reads "<status words> (<where the status came from>)" (lib/score.ts statusComponent). */
const statusWords = (basis: string): string => basis.split(" (")[0].trim();

/**
 * The status each stored basis stands for. Built by asking lib/score.ts's own
 * statusComponent() for every status, so a reworded basis moves this lookup
 * with it instead of leaving a second copy of the five phrases behind.
 */
const STATUS_BY_WORDS: ReadonlyMap<string, ResortStatus> = new Map(
  (Object.keys(STATUS_POINTS) as ResortStatus[]).map((value) => [statusWords(statusComponent({ value, source: "none" }).basis), value]),
);

type StoredComponents = Record<string, { basis?: unknown; source?: unknown } | null | undefined>;

const storedComponents = (row: Pick<ResortScoreRow, "components">): StoredComponents =>
  row.components && typeof row.components === "object" ? (row.components as StoredComponents) : {};

/** The operating status a stored score counted, read from its operating-status component; null when the row does not say. */
export function scoredStatus(row: Pick<ResortScoreRow, "components">): ResortStatus | null {
  const basis = storedComponents(row).operatingStatus?.basis;
  return typeof basis === "string" ? (STATUS_BY_WORDS.get(statusWords(basis)) ?? null) : null;
}

/**
 * True when the row says it was scored with no snow report: the depth and the
 * recent-snow components both rest on nothing. A row that does not carry
 * those components at all proves nothing either way and keeps its score, as
 * it does on the resort page and in the API.
 */
function scoredWithoutSnowReport(row: Pick<ResortScoreRow, "components">): boolean {
  const components = storedComponents(row);
  return components.depthVsNormal?.source === "none" && components.recentSnow7d?.source === "none";
}

/** The stored number: a number, or a numeric string. `Number()` alone reads null and "" as 0, which would invent a score. */
function storedNumber(value: unknown): number {
  if (typeof value === "number") return value;
  return typeof value === "string" && value.trim() !== "" ? Number(value) : Number.NaN;
}

/**
 * One stored row as the light score a verdict reads, or null when the row is
 * not a usable verdict (scored with no snow report, or no number). The number
 * and the word are coerced exactly as the API's `score` object is
 * (serializeScoreLight), so the chip and the API never print different values.
 */
export function toHeadlineScore(row: ResortScoreRow): HeadlineScoreInput | null {
  const value = storedNumber(row.score);
  if (!Number.isFinite(value) || scoredWithoutSnowReport(row)) return null;
  const score = Math.max(0, Math.min(100, Math.round(value)));
  const counted = scoredStatus(row);
  const status: HeadlineStatus | null = counted === "PRE_SEASON" || counted === "OFF_SEASON" ? counted : null;
  // `status` is left off when there is none: 318 `"status":null` pairs are payload a browser never reads.
  return { date: row.date, score, rating: row.rating ?? scoreRating(score), ...(status ? { status } : {}) };
}

/** The whole index, light: one entry per resort with a usable score, keyed by resort id as the index is. */
export function toHeadlineScoreIndex(index: Readonly<Record<string, ResortScoreRow | null | undefined>> | null | undefined): HeadlineScoreIndex {
  const out: Record<string, HeadlineScoreInput> = {};
  for (const [resortId, row] of Object.entries(index ?? {})) {
    const light = row ? toHeadlineScore(row) : null;
    if (light) out[resortId] = light;
  }
  return out;
}
