// ─────────────────────────────────────────────────────────────
// Public helpers for operator-reported depth ranges (`resort_depths`)
// and public snow-report base-depth normalization.
// Browser-safe: no Node-only imports and no local module cycles.
// ─────────────────────────────────────────────────────────────

export interface OfficialDepth {
  minIn: number;
  maxIn: number;
  observedAt: string;
  label: string;
  url: string;
}

/** Date-only adapters age a report from local midnight. All current date-only
 * sources are in North America and retain that day in UTC. */
export function officialReportDate(depth: OfficialDepth): string {
  return depth.label.endsWith("(date only)") ? depth.observedAt.slice(0, 10) : depth.observedAt;
}

const MIN_DEPTH_IN = 0;
const MAX_DEPTH_IN = 600;
const MAX_LABEL_LEN = 80;
const MAX_URL_LEN = 2048;
const MAX_AGE_MS = 36 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 15 * 60 * 1000;

const CONTROL_CHAR_RE = /[\u0000-\u001f\u007f]/;
const WHITESPACE_OR_CONTROL_RE = /[\s\u0000-\u001f\u007f]/;
const ISO_TIMESTAMP_RE =
  /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?(Z|([+-])(\d{2}):(\d{2}))$/;
const SAFE_HOSTNAME_RE =
  /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/;
const RESERVED_HOST_RE = /(?:^|\.)(?:localhost|local|internal|home\.arpa)$/;
const NUMERIC_HOST_RE = /^\d+(?:\.\d+)*$/;

function isValidDepthInt(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isFinite(value) &&
    Number.isInteger(value) &&
    value >= MIN_DEPTH_IN &&
    value <= MAX_DEPTH_IN
  );
}

export function parseStrictIsoTimestamp(raw: unknown): number | null {
  if (typeof raw !== "string") return null;
  const match = ISO_TIMESTAMP_RE.exec(raw);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) {
    return null;
  }
  if (match[7] !== "Z" && (Number(match[9]) > 23 || Number(match[10]) > 59)) return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? ms : null;
}

/** Validate a strict ISO-8601 timestamp with explicit zone and normalize it to UTC. */
export function normalizeStrictIsoTimestamp(raw: unknown): string | null {
  const ms = parseStrictIsoTimestamp(raw);
  return ms === null ? null : new Date(ms).toISOString();
}

export function safeHttpsUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length < 1 || raw.length > MAX_URL_LEN) return null;
  if (WHITESPACE_OR_CONTROL_RE.test(raw)) return null;

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;

  const authority = raw.slice("https://".length).split(/[/?#]/, 1)[0];
  if (!authority || authority.includes("@")) return null;

  const host = parsed.hostname.toLowerCase();
  if (!host || host.includes(":") || host.endsWith(".") || NUMERIC_HOST_RE.test(host)) return null;
  if (!SAFE_HOSTNAME_RE.test(host) || RESERVED_HOST_RE.test(host)) return null;

  return parsed.href;
}

/**
 * Validate and return a fresh operator-reported depth range from a snow report,
 * or `null` when missing, malformed, unsafe, older than 36h, or more than 15m ahead.
 */
export function freshOfficialDepth(
  report: { official_depth?: OfficialDepth | null } | null | undefined,
  now: Date = new Date(),
): OfficialDepth | null {
  if (!report || !report.official_depth || typeof report.official_depth !== "object") return null;
  if (!(now instanceof Date)) return null;
  const nowMs = now.getTime();
  if (!Number.isFinite(nowMs)) return null;

  const { minIn, maxIn, observedAt, label, url } = report.official_depth;
  if (!isValidDepthInt(minIn) || !isValidDepthInt(maxIn) || maxIn < minIn) return null;

  const observedMs = parseStrictIsoTimestamp(observedAt);
  if (observedMs === null) return null;
  if (nowMs - observedMs > MAX_AGE_MS || observedMs - nowMs > MAX_FUTURE_MS) return null;

  if (typeof label !== "string" || label.length < 1 || label.length > MAX_LABEL_LEN) return null;
  if (CONTROL_CHAR_RE.test(label)) return null;
  const trimmedLabel = label.trim();
  if (trimmedLabel.length < 1) return null;

  const cleanUrl = safeHttpsUrl(url);
  if (!cleanUrl) return null;

  return {
    minIn: minIn === 0 ? 0 : minIn,
    maxIn: maxIn === 0 ? 0 : maxIn,
    observedAt,
    label: trimmedLabel,
    url: cleanUrl,
  };
}

/** Format an operator-reported base depth range in inches (e.g. `12–24″` or `24″`). */
export function formatOfficialDepth(depth: OfficialDepth): string {
  return depth.minIn === depth.maxIn
    ? `${depth.minIn}″`
    : `${depth.minIn}–${depth.maxIn}″`;
}

/**
 * Return the displayable base depth in inches, or `null` when missing,
 * non-numeric/non-finite, or a non-positive weather-model depth (`open_meteo`
 * or `model`). Keeps measured station zeros (`0`) intact and normalizes `-0` to `0`.
 */
export function visibleBaseDepth(
  report: { base_depth: number | null | undefined; source?: string | null } | null | undefined,
): number | null {
  if (!report || typeof report.base_depth !== "number" || !Number.isFinite(report.base_depth)) {
    return null;
  }
  if ((report.source === "open_meteo" || report.source === "model") && report.base_depth <= 0) {
    return null;
  }
  return report.base_depth === 0 ? 0 : report.base_depth;
}

/**
 * Hide non-positive model base depths and invalid numbers while keeping
 * station zeros intact. Returns the input reference unchanged when no adjustment is needed.
 */
export function publicSnowReport<T extends { source: string; base_depth: number | null }>(report: T): T {
  if (report.base_depth !== null && visibleBaseDepth(report) === null) {
    return { ...report, base_depth: null };
  }
  return report;
}
