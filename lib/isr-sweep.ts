// Offline diagnostic for ISR crawler sweeps (Dec 2026 invocation-spike review).
//
// A sweep is an hour in which nearly every resort slug is regenerated and the
// resort lookups from Vercel run well above the same UTC hour on other days.
// Input rows come from the hourly Supabase edge-log query in
// docs/ops/isr-sweep.md; nothing here reads the network or the database.

export interface HourRow {
  /** Start of the UTC hour, ISO 8601 (e.g. "2026-12-14T04:00:00"). */
  hour: string;
  /** resorts?slug=eq.* reads from Vercel function IPs in that hour. */
  slugReads: number;
  /** Distinct slugs among those reads. */
  distinctSlugs: number;
  /** All Supabase requests from Vercel function IPs in that hour. */
  requests: number;
}

export interface SweepOptions {
  /** Active resorts in the catalogue (319 in Dec 2026). */
  catalogSize: number;
  /** Resort lookups per HTML regeneration: ~2 before the per-render memo, 1 after. */
  readsPerRender: number;
  /** Share of the catalogue an hour must touch to count (default 0.95). */
  minCoverage?: number;
  /** Slug reads over the same-hour baseline needed to count (default 1.8). */
  minRatio?: number;
}

export interface SweepFinding {
  hour: string;
  slugReads: number;
  distinctSlugs: number;
  /** Median slug reads for the same UTC hour on the other days given. */
  baselineSlugReads: number;
  ratio: number;
  /** Estimated HTML regenerations in the hour. */
  estRenders: number;
  /** Estimated regenerations above the same-hour baseline. */
  estExtraRenders: number;
}

function median(values: number[]): number {
  if (values.length === 0) return NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function utcHourOf(iso: string): number {
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(iso) ? iso : `${iso}Z`);
  return d.getUTCHours();
}

function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

/**
 * Median slug reads for the same UTC hour on other days, using only ordinary
 * hours (fewer than `minDistinct` distinct slugs), because sweeps recur at the
 * same hour and would otherwise hide each other. Falls back to the median of
 * every other ordinary hour when no other day has that hour.
 */
export function sameHourBaseline(rows: HourRow[], row: HourRow, minDistinct = Infinity): number {
  const ordinary = rows.filter((r) => r !== row && r.distinctSlugs < minDistinct);
  const sameHour = ordinary.filter((r) => dayOf(r.hour) !== dayOf(row.hour) && utcHourOf(r.hour) === utcHourOf(row.hour));
  return median((sameHour.length > 0 ? sameHour : ordinary).map((r) => r.slugReads));
}

export function findSweeps(rows: HourRow[], options: SweepOptions): SweepFinding[] {
  const minCoverage = options.minCoverage ?? 0.95;
  const minRatio = options.minRatio ?? 1.8;
  if (!(options.readsPerRender > 0)) throw new Error("readsPerRender must be positive");
  const findings: SweepFinding[] = [];
  for (const row of rows) {
    const minDistinct = minCoverage * options.catalogSize;
    if (row.distinctSlugs < minDistinct) continue;
    const baseline = sameHourBaseline(rows, row, minDistinct);
    if (!(baseline > 0)) continue;
    const ratio = row.slugReads / baseline;
    if (ratio < minRatio) continue;
    findings.push({
      hour: row.hour,
      slugReads: row.slugReads,
      distinctSlugs: row.distinctSlugs,
      baselineSlugReads: baseline,
      ratio: Math.round(ratio * 100) / 100,
      estRenders: Math.round(row.slugReads / options.readsPerRender),
      estExtraRenders: Math.round((row.slugReads - baseline) / options.readsPerRender),
    });
  }
  return findings.sort((a, b) => a.hour.localeCompare(b.hour));
}

/** Accepts rows as exported from the log query (t / slug_reads / slugs / all_req) or as HourRow. */
export function parseHourRows(input: unknown): HourRow[] {
  const list = Array.isArray(input) ? input : (input as { result?: unknown })?.result;
  if (!Array.isArray(list)) throw new Error("expected an array of hourly rows or { result: [...] }");
  return list.map((raw, i) => {
    const r = raw as Record<string, unknown>;
    const row: HourRow = {
      hour: String(r.hour ?? r.t ?? ""),
      slugReads: Number(r.slugReads ?? r.slug_reads),
      distinctSlugs: Number(r.distinctSlugs ?? r.slugs),
      requests: Number(r.requests ?? r.all_req ?? 0),
    };
    if (!row.hour || !Number.isFinite(row.slugReads) || !Number.isFinite(row.distinctSlugs)) {
      throw new Error(`row ${i} is missing hour, slug reads or distinct slugs`);
    }
    return row;
  });
}
