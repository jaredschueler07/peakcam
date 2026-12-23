// ─────────────────────────────────────────────────────────────
// Compact display metadata for telemetry snow `base_depth` values.
//
// Dependency-free beyond `lib/snow-source.ts` and `lib/types.ts`, so both
// Server Components and Client Components can import it without pulling
// server code into the browser bundle.
// ─────────────────────────────────────────────────────────────

import { visibleBaseDepth } from "./depth/public";
import { MODEL_ESTIMATE_TITLE, isModelEstimate } from "./snow-source";
import type { SnowReportSource } from "./types";

export { visibleBaseDepth };

export type DepthOriginLabel = "Station" | "Est." | "Base";

export interface DepthDisplay {
  /** Base depth in inches, or null when absent or a suppressed modeled zero. */
  value: number | null;
  /** Formatted text: e.g. `36″`, `0″` (measured/non-model zero), or `—` (null). */
  formatted: string;
  /** Compact origin label for tight UI slots. */
  label: DepthOriginLabel;
  /** Tooltip explaining the reading origin, or undefined when generic/absent. */
  title: string | undefined;
  /** Screen-reader expansion paired with `label` so touch/AT users get the origin. */
  srNote: string | undefined;
  /** True only when `value != null` and the source is `open_meteo`. */
  isEstimated: boolean;
  /** True only when `value != null` and the source is `snotel`. */
  isStation: boolean;
}

export const STATION_DEPTH_TITLE = "SNOTEL station snow depth (single-point sensor reading)";
const RESORT_DEPTH_TITLE = "Resort-reported base depth";
const BLEND_DEPTH_TITLE = "PeakCam blended base depth";

/**
 * Compact value, origin label (`Station` / `Est.` / `Base`), tooltip, and
 * screen-reader note for a telemetry `base_depth` reading.
 */
export function depthDisplay(
  baseDepth: number | null | undefined,
  source?: SnowReportSource | null,
): DepthDisplay {
  const value = visibleBaseDepth({ base_depth: baseDepth, source });
  if (value == null) {
    return {
      value: null,
      formatted: "—",
      label: "Base",
      title: undefined,
      srNote: undefined,
      isEstimated: false,
      isStation: false,
    };
  }
  if (source === "snotel") {
    return {
      value,
      formatted: `${value}″`,
      label: "Station",
      title: STATION_DEPTH_TITLE,
      srNote: " (SNOTEL station snow depth)",
      isEstimated: false,
      isStation: true,
    };
  }
  if (isModelEstimate(source)) {
    return {
      value,
      formatted: `${value}″`,
      label: "Est.",
      title: MODEL_ESTIMATE_TITLE,
      srNote: " (weather-model estimate)",
      isEstimated: true,
      isStation: false,
    };
  }
  const title =
    source === "manual" || source === "resort"
      ? RESORT_DEPTH_TITLE
      : source === "pipeline"
        ? BLEND_DEPTH_TITLE
        : undefined;
  const srNote =
    source === "manual" || source === "resort"
      ? " (resort-reported base depth)"
      : source === "pipeline"
        ? " (PeakCam blended base depth)"
        : undefined;
  return {
    value,
    formatted: `${value}″`,
    label: "Base",
    title,
    srNote,
    isEstimated: false,
    isStation: false,
  };
}
