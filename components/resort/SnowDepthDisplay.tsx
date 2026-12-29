// ─────────────────────────────────────────────────────────────
// Shared snow-depth presentation & pure helpers.
//
// Keeps resort-reported depth strictly separate from station readings and
// weather-model estimates, with no client hooks so Server Components and
// Client Components share one set of labels, URL checks, and timestamps.
// ─────────────────────────────────────────────────────────────

import { formatOfficialDepth, publicSnowReport, type OfficialDepth } from "@/lib/depth/public";
import { reportObservedDate } from "@/lib/provenance";
import type { StationInfo } from "@/lib/quotable";
import { resortClockZone } from "@/lib/resort-timezone";
import { formatFeet } from "@/lib/resort-profile";
import type { SnowReport, SnowReportSource } from "@/lib/types";

export type SnowReportWithOfficial = SnowReport & { official_depth?: OfficialDepth | null };

export const OFFICIAL_DEPTH_LABEL = "Resort-reported depth";
export const STATION_DEPTH_LABEL = "Station depth";
export const ESTIMATED_DEPTH_LABEL = "Estimated depth";

const UTC_DAY_WITH_YEAR = new Intl.DateTimeFormat("en-US", {
  timeZone: "UTC",
  month: "short",
  day: "numeric",
  year: "numeric",
});

const DATE_TIME_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** Allows only absolute http/https URLs from untrusted operator/fixture data. */
export function safeExternalUrl(raw: string | null | undefined): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed.toString() : null;
  } catch {
    return null;
  }
}

/** Deterministic UTC day label ("Dec 23, 2026") for YYYY-MM-DD strings. */
export function formatIsoDayUtc(isoDay: string): string {
  const d = new Date(`${isoDay}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? isoDay : UTC_DAY_WITH_YEAR.format(d);
}

/**
 * Deterministic instant label ("Dec 23, 7:00 AM PST") in an explicit IANA time
 * zone. Assembled via formatToParts so SSR and browser hydration agree.
 */
export function formatDateTimeInZone(iso: string | Date, timeZone: string): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return typeof iso === "string" ? iso : "";
  const formatZone = resortClockZone(d, timeZone);
  let fmt = DATE_TIME_FORMATS.get(formatZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: formatZone,
      month: "short",
      day: "numeric",
      hour: "numeric",
      minute: "2-digit",
      hour12: true,
      timeZoneName: "short",
    });
    DATE_TIME_FORMATS.set(formatZone, fmt);
  }
  const parts = fmt.formatToParts(d);
  const part = (type: Intl.DateTimeFormatPart["type"]) => parts.find((p) => p.type === type)?.value ?? "";
  const tz = formatZone === timeZone ? part("timeZoneName") : formatZone.replace("Etc/GMT+", "UTC−");
  return `${part("month")} ${part("day")}, ${part("hour")}:${part("minute")} ${part("dayPeriod")}${tz ? ` ${tz}` : ""}`;
}

/** "Copper Mountain, 10,555 ft", or a plain fallback when station metadata is absent. */
export function formatStationLabel(station: StationInfo | null | undefined): string {
  if (!station?.name) return "NRCS SNOTEL station";
  return station.elevationFt != null ? `${station.name}, ${formatFeet(station.elevationFt)}` : station.name;
}

export interface TelemetryDepthMeta {
  /** Normalized base depth in inches; model zero is nulled, station zero is kept. */
  baseDepth: number | null;
  kind: "station" | "model" | "other";
  /** Single concise label shared across stats, tables, and JSON-LD. */
  label: string;
  /** Station name (+ elevation when known) for SNOTEL rows on a stationed resort. */
  stationLabel: string | null;
  /** YYYY-MM-DD of the station reading, or null when unavailable or non-station. */
  observedDay: string | null;
}

export function telemetryDepthMeta(
  report: { source: SnowReportSource; base_depth: number | null; updated_at: string; observed_date?: string | null },
  hasStation: boolean,
  station?: StationInfo | null,
): TelemetryDepthMeta {
  const safe = publicSnowReport(report);
  const isStation = safe.source === "snotel" && hasStation;
  const isModel = safe.source === "open_meteo";
  const kind = isStation ? "station" : isModel ? "model" : "other";
  return {
    baseDepth: safe.base_depth,
    kind,
    label: kind === "station" ? STATION_DEPTH_LABEL : kind === "model" ? ESTIMATED_DEPTH_LABEL : "Base depth",
    stationLabel: isStation ? formatStationLabel(station) : null,
    observedDay: reportObservedDate(safe, hasStation),
  };
}

/** Structured LocationFeatureSpecification for a fresh resort-reported depth, or null. */
function reportDate(depth: OfficialDepth): string {
  // Date-only adapters age their reports from the start of the local day.
  // All current date-only sources are in North America and retain the same UTC day.
  return depth.label.endsWith("(date only)") ? depth.observedAt.slice(0, 10) : depth.observedAt;
}

export function officialDepthAmenityFeature(
  depth: OfficialDepth | null | undefined,
): Record<string, string> | null {
  if (!depth) return null;
  const label = depth.label.trim();
  const url = safeExternalUrl(depth.url);
  return {
    "@type": "LocationFeatureSpecification",
    name: label ? `${OFFICIAL_DEPTH_LABEL} (${label})` : OFFICIAL_DEPTH_LABEL,
    value: formatOfficialDepth(depth),
    ...(url ? { url } : {}),
    description: `${OFFICIAL_DEPTH_LABEL}${label ? ` (${label})` : ""}, reported ${reportDate(depth)}.`,
  };
}

/** Newest valid ISO timestamp across inputs, preserving the winning string; null if none. */
export function latestModifiedIso(values: ReadonlyArray<string | null | undefined>): string | null {
  let best: { iso: string; ms: number } | null = null;
  for (const value of values) {
    if (!value) continue;
    const ms = Date.parse(value);
    if (Number.isNaN(ms)) continue;
    if (!best || ms > best.ms) best = { iso: value, ms };
  }
  return best ? best.iso : null;
}

export interface OfficialDepthCalloutProps {
  depth: OfficialDepth;
  /** IANA time zone for the observation timestamp (defaults to UTC). */
  timeZone?: string;
  /** Used in the descriptive external report link label when provided. */
  resortName?: string;
  headingAs?: "h2" | "h3";
  headingId?: string;
  sourceLinkText?: string;
  className?: string;
}

/**
 * Poster-styled callout for fresh resort-reported snow depth, visually distinct
 * from station readings and weather-model estimates.
 */
export function OfficialDepthCallout({
  depth,
  timeZone = "UTC",
  resortName,
  headingAs = "h3",
  headingId,
  sourceLinkText,
  className,
}: OfficialDepthCalloutProps) {
  const Heading = headingAs;
  const date = reportDate(depth);
  const label = depth.label.trim();
  const safeUrl = safeExternalUrl(depth.url);
  const linkLabel = sourceLinkText ?? (resortName ? `${resortName} snow report ↗` : "Resort snow report ↗");

  return (
    <div
      data-testid="official-depth"
      className={`rounded-[18px] border-[1.5px] border-forest-dk bg-cream-50 p-4 shadow-stamp-forest md:p-5${className ? ` ${className}` : ""}`}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0">
          <Heading
            id={headingId}
            className="font-mono text-[11px] font-bold uppercase tracking-[0.14em] text-forest-dk"
          >
            {OFFICIAL_DEPTH_LABEL}
          </Heading>
          <div className="mt-1.5 flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className="font-display text-4xl font-black leading-none tracking-[-0.02em] text-ink tabular-nums">
              {formatOfficialDepth(depth)}
            </span>
            {label && (
              <span className="text-sm font-medium text-bark-dk">
                {label}
              </span>
            )}
          </div>
          <p className="mt-2 text-xs text-bark">
            Reported <time dateTime={date}>{date.length === 10 ? formatIsoDayUtc(date) : formatDateTimeInZone(date, timeZone)}</time>
          </p>
        </div>
        {safeUrl && (
          <a
            href={safeUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg border border-forest-dk/40 bg-cream px-3 py-2 text-xs font-bold text-forest-dk transition-colors hover:border-forest-dk hover:bg-forest/10"
          >
            {linkLabel}
          </a>
        )}
      </div>
    </div>
  );
}
