// ─────────────────────────────────────────────────────────────
// Where a snow-report number came from, in the words the UI prints.
//
// Dependency-free on purpose: client components (cards, map, compare) import
// these without pulling lib/quotable.ts and its sentence builders into the
// browser bundle. lib/quotable.ts re-exports all three for server code.
//
// Vocabulary: "measured" and "sensor" only for a SNOTEL station row; an
// Open-Meteo row is a "model estimate" in a sentence and "Model" or "est." in
// compact UI (components/ui/ModelBadge.tsx). No snow-report number is "live".
// ─────────────────────────────────────────────────────────────

import type { SnowReportSource } from "./types";

/** Source label for a parenthetical after a number. */
export function sourceLabel(source: SnowReportSource | null | undefined): string {
  switch (source) {
    case "snotel":
      return "SNOTEL";
    case "manual":
    case "resort":
      return "resort-reported";
    case "open_meteo":
      return "model estimate";
    case "pipeline":
      return "PeakCam blend";
    default:
      return "source unknown";
  }
}

/**
 * True when a snow report is an Open-Meteo weather-model estimate, not a
 * station reading. Strict on purpose (`open_meteo` only): it decides where the
 * compact "Model" / "est." mark is printed.
 */
export function isModelEstimate(source: SnowReportSource | null | undefined): boolean {
  return source === "open_meteo";
}

/** Tooltip behind the compact "Model" / "est." mark. */
export const MODEL_ESTIMATE_TITLE = "Weather-model estimate (no nearby station)";
