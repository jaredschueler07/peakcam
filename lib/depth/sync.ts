// Official operator snow-depth collection and validation (writes only to public.resort_depths).
import { classifyResponse, robotsDecision } from "../../scripts/liftie-worker/core.mjs";
import { readTextCapped, sleep as defaultSleep, supabaseHeaders } from "../../scripts/rest-helpers.mjs";
import { freshOfficialDepth, safeHttpsUrl } from "./public";
import type { DepthSource, ParsedDepth } from "./types";

export const DEPTH_USER_AGENT = "PeakCam/1.0 (+https://www.peakcam.io; hello@peakcam.io)";
export const SKIP_RECENT_MS = 2 * 60 * 60 * 1000;
export const DEFAULT_DOMAIN_DELAY_MS = 600;
const MAX_AGE_MS = 36 * 60 * 60 * 1000;
const MAX_FUTURE_MS = 15 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 15_000;
const DEFAULT_MAX_BODY_BYTES = 2 * 1024 * 1024;
const DEFAULT_MAX_ROBOTS_BYTES = 200 * 1024;
const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
const CODE_RE = /^[A-Z0-9]{5,8}$/;
const ERR_NAME_RE = /^[A-Za-z][A-Za-z0-9]*$/;
const VETTED_ROBOTS_REDIRECTS = new Map<string, string>([
  ["https://api.mtbachelor.com", "https://www.mtbachelor.com"],
  ["https://api.snowbird.com", "https://www.snowbird.com"],
  ["https://api.coppercolorado.com", "https://www.coppercolorado.com"],
  ["https://api.eldora.com", "https://www.eldora.com"],
  ["https://api.rideboreal.com", "https://www.rideboreal.com"],
]);

export type DepthFailureReason =
  | "invalid_source" | "robots" | "blocked" | "redirect" | "http" | "timeout"
  | "too_large" | "network" | "parse_empty" | "parse_error" | "invalid_data" | "stale" | "db_error";
export interface DepthActiveResort { id: string; slug: string; }
export interface DepthExistingRow { resort_id: string; observed_at: string; fetched_at: string; }
export interface ResortDepthRow {
  resort_id: string; min_in: number; max_in: number; observed_at: string;
  fetched_at: string; label: string; source_url: string;
}
export interface DepthSupabaseConfig { url: string; serviceKey: string; }
export type DepthSyncResult =
  | { slug: string; status: "upserted"; row: ResortDepthRow }
  | { slug: string; status: "dry_run_ok"; parsed: ParsedDepth; sourceUrl: string }
  | { slug: string; status: "skipped_recent"; fetchedAt: string }
  | { slug: string; status: "skipped_inactive" }
  | { slug: string; status: "failed"; reason: DepthFailureReason; httpStatus: number | null; detail: string };
export interface DepthSyncSummary {
  results: DepthSyncResult[]; upserted: number; dryRunOk: number;
  skippedRecent: number; skippedInactive: number; failed: number; failuresByReason: Record<string, number>;
}
export interface SyncOfficialDepthsOptions {
  sources: readonly DepthSource[]; activeResorts?: readonly DepthActiveResort[]; supabase?: DepthSupabaseConfig;
  dryRun?: boolean; userAgent?: string; domainDelayMs?: number; timeoutMs?: number;
  maxBodyBytes?: number; maxRobotsBytes?: number; skipRecentMs?: number;
  now?: () => Date; sleep?: (ms: number) => Promise<void>; fetchImpl?: typeof fetch; log?: (line: string) => void;
}
export class MissingDepthTableError extends Error {
  constructor() { super("public.resort_depths is missing (apply migration 045)"); this.name = "MissingDepthTableError"; }
}
type RobotsEntry =
  | { origin: string; status: number; body: string }
  | { origin: string; failReason: "robots" | "timeout" | "network"; detail: string };

/** True only for full, unfiltered, non-dry operator-sync runs. */
export const shouldRunOfficialDepthSync = (flags: {
  dryRun: boolean; onlySlug: string | null; onlyState: string | null; onlyList: readonly string[] | null;
}): boolean => !flags.dryRun && !flags.onlySlug && !flags.onlyState && !flags.onlyList?.length;

const safeErrName = (err: unknown): string => (err instanceof Error && ERR_NAME_RE.test(err.name) ? err.name : "Error");
const cancelQuietly = (res: Response): Promise<void> => res.body?.cancel().catch(() => {}) ?? Promise.resolve();
const fmtRange = (minIn: number, maxIn: number): string => (minIn === maxIn ? `${minIn}"` : `${minIn}–${maxIn}"`);
const isOverflowError = (err: unknown, maxBytes: number): boolean =>
  err instanceof Error && err.name === "Error" && err.message === `Response exceeded ${maxBytes} byte limit`;
const tooLargeHeader = (headers: Headers, maxBytes: number): boolean => {
  const raw = headers.get("content-length")?.trim();
  return Boolean(raw && /^\d+$/.test(raw) && Number(raw) > maxBytes);
};
function netFailure(err: unknown, verb: "request" | "read" = "request"): { reason: "timeout" | "redirect" | "network"; detail: string } {
  const name = err instanceof Error ? err.name : "";
  const msg = err instanceof Error ? err.message : "";
  const cause = err instanceof Error && err.cause instanceof Error ? err.cause.message : "";
  if (name === "TimeoutError" || name === "AbortError") return { reason: "timeout", detail: `${verb} timed out` };
  if (verb === "request" && (/redirect/i.test(msg) || /redirect/i.test(cause))) return { reason: "redirect", detail: "unexpected redirect refused" };
  return { reason: "network", detail: `${verb} failed (${safeErrName(err)})` };
}
function classifyInvalidDepth(parsed: ParsedDepth, reportUrl: string, fetchedAt: Date): { reason: "invalid_data" | "stale"; detail: string } {
  if (typeof parsed !== "object" || Array.isArray(parsed)) return { reason: "invalid_data", detail: "invalid depth reading" };
  const shapeValid = freshOfficialDepth(
    { official_depth: { minIn: parsed.minIn, maxIn: parsed.maxIn, observedAt: fetchedAt.toISOString(), label: parsed.label, url: reportUrl } },
    fetchedAt,
  );
  if (!shapeValid) return { reason: "invalid_data", detail: "invalid depth reading" };
  const observedMs = typeof parsed.observedAt === "string" ? Date.parse(parsed.observedAt) : NaN;
  const tsValid = Number.isFinite(observedMs)
    ? freshOfficialDepth(
      { official_depth: { minIn: 0, maxIn: 0, observedAt: parsed.observedAt, label: "ok", url: reportUrl } },
      new Date(observedMs),
    )
    : null;
  if (!tsValid) return { reason: "invalid_data", detail: "invalid observation timestamp" };
  if (fetchedAt.getTime() - observedMs > MAX_AGE_MS) return { reason: "stale", detail: "depth reading is stale (>36h)" };
  if (observedMs - fetchedAt.getTime() > MAX_FUTURE_MS) return { reason: "invalid_data", detail: "observation timestamp is in the future" };
  return { reason: "invalid_data", detail: "invalid depth reading" };
}
async function readPgCode(res: Response): Promise<string | null> {
  try {
    const doc = JSON.parse(await readTextCapped(res, { maxBytes: 8 * 1024, throwOnOverflow: false })) as unknown;
    return doc && typeof doc === "object" && "code" in doc && typeof doc.code === "string" && CODE_RE.test(doc.code) ? doc.code : null;
  } catch { return null; }
}
async function sbGet<T>(sb: DepthSupabaseConfig, table: string, query: string, timeoutMs: number, fetchImpl: typeof fetch, checkTable = false): Promise<T[]> {
  const res = await fetchImpl(`${sb.url.replace(/\/+$/, "")}/rest/v1/${table}?${query}`, {
    headers: supabaseHeaders(sb.serviceKey), redirect: "error", signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) {
    const code = await readPgCode(res);
    if (checkTable && (code === "PGRST205" || code === "42P01")) throw new MissingDepthTableError();
    throw new Error(`Supabase GET ${table} failed (${res.status}${code ? ` ${code}` : ""})`);
  }
  const rows = (await res.json()) as unknown;
  if (!Array.isArray(rows)) throw new Error(`Supabase GET ${table} expected array`);
  return rows as T[];
}
async function upsertDepth(sb: DepthSupabaseConfig, row: ResortDepthRow, timeoutMs: number, fetchImpl: typeof fetch) {
  let res: Response;
  try {
    res = await fetchImpl(`${sb.url.replace(/\/+$/, "")}/rest/v1/resort_depths?on_conflict=resort_id`, {
      method: "POST",
      headers: { ...supabaseHeaders(sb.serviceKey, { json: true }), Prefer: "resolution=merge-duplicates,return=representation" },
      body: JSON.stringify(row), redirect: "error", signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) { return { ok: false as const, httpStatus: null, detail: netFailure(err).detail }; }
  if (!res.ok) {
    const code = await readPgCode(res);
    if (code === "PGRST205" || code === "42P01") throw new MissingDepthTableError();
    return { ok: false as const, httpStatus: res.status, detail: `upsert failed (HTTP ${res.status}${code ? ` ${code}` : ""})` };
  }
  try {
    const data = (await res.json()) as unknown;
    return { ok: true as const, stored: Array.isArray(data) && data[0] && typeof data[0] === "object" ? (data[0] as ResortDepthRow) : null };
  } catch { return { ok: true as const, stored: null }; }
}

/** Collect, validate, and optionally upsert official depth reports sequentially with per-host pacing and robots caching. */
export async function syncOfficialDepths(options: SyncOfficialDepthsOptions): Promise<DepthSyncSummary> {
  const dryRun = options.dryRun ?? false;
  const userAgent = options.userAgent?.trim() || DEPTH_USER_AGENT;
  const domainDelayMs = Math.max(0, options.domainDelayMs ?? DEFAULT_DOMAIN_DELAY_MS);
  const timeoutMs = Math.max(100, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const maxBodyBytes = Math.max(1, options.maxBodyBytes ?? DEFAULT_MAX_BODY_BYTES);
  const maxRobotsBytes = Math.max(1, options.maxRobotsBytes ?? DEFAULT_MAX_ROBOTS_BYTES);
  const skipRecentMs = Math.max(0, options.skipRecentMs ?? SKIP_RECENT_MS);
  const now = options.now ?? (() => new Date());
  const sleep = options.sleep ?? defaultSleep;
  const fetchImpl = options.fetchImpl ?? fetch;
  const log = options.log ?? ((line: string) => console.log(line));
  if (!dryRun && !options.supabase) throw new Error("Supabase configuration is required for non-dry depth sync runs");

  const summary: DepthSyncSummary = { results: [], upserted: 0, dryRunOk: 0, skippedRecent: 0, skippedInactive: 0, failed: 0, failuresByReason: {} };
  const fail = (slug: string, reason: DepthFailureReason, httpStatus: number | null, detail: string) => {
    summary.results.push({ slug, status: "failed", reason, httpStatus, detail });
    summary.failed++;
    summary.failuresByReason[reason] = (summary.failuresByReason[reason] ?? 0) + 1;
    log(`  FAIL ${slug} — ${reason}${httpStatus ? ` ${httpStatus}` : ""}: ${detail}`);
  };

  const slugCounts = new Map<string, number>();
  for (const s of options.sources) {
    const slug = typeof s?.slug === "string" ? s.slug.trim() : "";
    if (slug) slugCounts.set(slug, (slugCounts.get(slug) ?? 0) + 1);
  }
  const resortBySlug = new Map<string, DepthActiveResort>();
  const existingById = new Map<string, DepthExistingRow>();
  if (!dryRun && options.sources.length) {
    const active = options.activeResorts ?? (await sbGet<DepthActiveResort>(options.supabase!, "resorts", "select=id,slug&is_active=eq.true", timeoutMs, fetchImpl));
    for (const r of active) if (r.slug && !resortBySlug.has(r.slug)) resortBySlug.set(r.slug, r);
    for (const r of await sbGet<DepthExistingRow>(options.supabase!, "resort_depths", "select=resort_id,observed_at,fetched_at", timeoutMs, fetchImpl, true)) {
      existingById.set(r.resort_id, r);
    }
  }

  const lastHostAt = new Map<string, number>();
  const robotsCache = new Map<string, RobotsEntry>();
  async function pacedFetch(origin: string, url: string, accept: string, redirect: "error" | "manual" = "error"): Promise<Response> {
    const last = lastHostAt.get(origin);
    if (last !== undefined && domainDelayMs > 0) {
      const wait = domainDelayMs - (now().getTime() - last);
      if (wait > 0) await sleep(wait);
    }
    try {
      return await fetchImpl(url, { headers: { "User-Agent": userAgent, Accept: accept }, redirect, signal: AbortSignal.timeout(timeoutMs) });
    } finally { lastHostAt.set(origin, now().getTime()); }
  }
  async function loadRobots(origin: string, allowVettedRedirect: boolean): Promise<RobotsEntry> {
    const cached = robotsCache.get(origin);
    if (cached) return cached;
    const vetted = allowVettedRedirect ? VETTED_ROBOTS_REDIRECTS.get(origin) : undefined;
    let entry: RobotsEntry;
    try {
      const res = await pacedFetch(origin, `${origin}/robots.txt`, "text/plain,*/*", vetted ? "manual" : "error");
      const location = res.headers.get("location");
      if (vetted && res.status === 301 && (location === vetted || location === `${vetted}/`)) {
        await cancelQuietly(res);
        entry = await loadRobots(vetted, false);
      } else if (res.status >= 200 && res.status < 300) {
        if (tooLargeHeader(res.headers, maxRobotsBytes)) {
          await cancelQuietly(res);
          entry = { origin, failReason: "robots", detail: `robots.txt exceeded size limit (${origin})` };
        } else {
          try {
            entry = { origin, status: res.status, body: await readTextCapped(res, { maxBytes: maxRobotsBytes, throwOnOverflow: true }) };
          } catch (err) {
            if (isOverflowError(err, maxRobotsBytes)) {
              entry = { origin, failReason: "robots", detail: `robots.txt exceeded size limit (${origin})` };
            } else {
              const net = netFailure(err, "read");
              entry = { origin, failReason: net.reason === "redirect" ? "robots" : net.reason, detail: `robots.txt ${net.detail} (${origin})` };
            }
          }
        }
      } else {
        await cancelQuietly(res);
        entry = { origin, status: res.status, body: "" };
      }
    } catch (err) {
      const net = netFailure(err);
      entry = { origin, failReason: net.reason === "redirect" ? "robots" : net.reason, detail: `robots.txt ${net.detail} (${origin})` };
    }
    robotsCache.set(origin, entry);
    return entry;
  }
  async function checkRobots(target: URL): Promise<{ ok: true } | { ok: false; reason: DepthFailureReason; status: number | null; detail: string }> {
    const entry = await loadRobots(target.origin, true);
    if ("failReason" in entry) return { ok: false, reason: entry.failReason, status: null, detail: entry.detail };
    if (entry.status === 401 || entry.status === 403) {
      return { ok: false, reason: "robots", status: entry.status, detail: `robots.txt answered HTTP ${entry.status} (${entry.origin}${target.pathname})` };
    }
    const decision = robotsDecision(entry.status, entry.body, userAgent, `${target.pathname}${target.search}`);
    return decision.allowed ? { ok: true } : { ok: false, reason: "robots", status: entry.status, detail: `${decision.basis} (${entry.origin}${target.pathname})` };
  }

  for (const source of options.sources) {
    const slug = typeof source?.slug === "string" ? source.slug.trim() : "";
    if (!slug || !SLUG_RE.test(slug)) { fail(slug || "<invalid>", "invalid_source", null, "invalid source slug"); continue; }
    if ((slugCounts.get(slug) ?? 0) > 1) { fail(slug, "invalid_source", null, "duplicate depth source slug"); continue; }
    if (typeof source.parse !== "function") { fail(slug, "invalid_source", null, "missing parser function"); continue; }
    const checkNow = now();
    const reportUrl = safeHttpsUrl(source.url);
    const feedUrl = safeHttpsUrl(source.feedUrl ?? source.url);
    if (!reportUrl || !feedUrl) { fail(slug, "invalid_source", null, "URL rejected (must be safe HTTPS)"); continue; }

    let resort: DepthActiveResort | undefined;
    let existing: DepthExistingRow | undefined;
    if (!dryRun) {
      resort = resortBySlug.get(slug);
      if (!resort) { summary.results.push({ slug, status: "skipped_inactive" }); summary.skippedInactive++; log(`  SKIP ${slug} — inactive or unknown resort`); continue; }
      existing = existingById.get(resort.id);
      const fetchedMs = existing ? Date.parse(existing.fetched_at) : NaN;
      if (skipRecentMs > 0 && Number.isFinite(fetchedMs) && fetchedMs > checkNow.getTime() - skipRecentMs && fetchedMs <= checkNow.getTime() + MAX_FUTURE_MS) {
        summary.results.push({ slug, status: "skipped_recent", fetchedAt: existing!.fetched_at });
        summary.skippedRecent++;
        log(`  SKIP ${slug} — fetched recently (${existing!.fetched_at})`);
        continue;
      }
    }

    const target = new URL(feedUrl);
    const robots = await checkRobots(target);
    if (!robots.ok) { fail(slug, robots.reason, robots.status, robots.detail); continue; }

    let res: Response;
    const pdf = source.format === "pdf";
    const accept = pdf ? "application/pdf" :
      source.feedUrl ? "application/json,text/html;q=0.9,*/*;q=0.5" : "text/html,application/json;q=0.9,*/*;q=0.5";
    try { res = await pacedFetch(target.origin, target.href, accept); }
    catch (err) { const net = netFailure(err); fail(slug, net.reason, null, net.detail); continue; }
    if (res.status >= 300 && res.status < 400) { await cancelQuietly(res); fail(slug, "redirect", res.status, `unexpected redirect (HTTP ${res.status})`); continue; }
    if (res.status === 401 || res.status === 403 || res.status === 429) { await cancelQuietly(res); fail(slug, "blocked", res.status, `HTTP ${res.status}`); continue; }
    if (res.status < 200 || res.status >= 300) { await cancelQuietly(res); fail(slug, "http", res.status, `HTTP ${res.status}`); continue; }
    if (tooLargeHeader(res.headers, maxBodyBytes)) { await cancelQuietly(res); fail(slug, "too_large", res.status, `Content-Length exceeded ${maxBodyBytes} bytes`); continue; }

    let body: string;
    try { body = await readTextCapped(res, { maxBytes: maxBodyBytes, throwOnOverflow: true, encoding: pdf ? "latin1" : "utf8" }); }
    catch (err) {
      if (isOverflowError(err, maxBodyBytes)) fail(slug, "too_large", res.status, `response exceeded ${maxBodyBytes} bytes`);
      else { const net = netFailure(err, "read"); fail(slug, net.reason, res.status, net.detail); }
      continue;
    }
    const refused = classifyResponse(res.status, res.headers, body.slice(0, 20_000), false);
    if (refused) { fail(slug, refused.reason === "blocked" ? "blocked" : "http", res.status, refused.detail); continue; }
    if (pdf && (!/^application\/pdf(?:\s*;|$)/i.test(res.headers.get("content-type") ?? "") || !body.startsWith("%PDF-"))) {
      fail(slug, "invalid_data", res.status, "expected a PDF report");
      continue;
    }
    if (!body.trim()) { fail(slug, "parse_empty", res.status, "empty response body"); continue; }

    let parsed: ParsedDepth | null;
    try { parsed = source.parse(body, now()); }
    catch (err) { fail(slug, "parse_error", res.status, `parser threw ${safeErrName(err)}`); continue; }
    if (parsed == null) { fail(slug, "parse_empty", res.status, "parser returned no depth"); continue; }

    const fetchedAt = now();
    const valid = typeof parsed === "object" && !Array.isArray(parsed)
      ? freshOfficialDepth({ official_depth: { minIn: parsed.minIn, maxIn: parsed.maxIn, observedAt: parsed.observedAt, label: parsed.label, url: reportUrl } }, fetchedAt)
      : null;
    if (!valid) {
      const bad = classifyInvalidDepth(parsed, reportUrl, fetchedAt);
      fail(slug, bad.reason, res.status, bad.detail);
      continue;
    }

    const observedMs = Date.parse(valid.observedAt);
    const observedAt = new Date(observedMs).toISOString();
    const value: ParsedDepth = { minIn: valid.minIn, maxIn: valid.maxIn, observedAt, label: valid.label };
    if (dryRun) {
      summary.results.push({ slug, status: "dry_run_ok", parsed: value, sourceUrl: valid.url });
      summary.dryRunOk++;
      log(`  OK   ${slug} — ${fmtRange(value.minIn, value.maxIn)} (${value.label}) @ ${observedAt} [dry run]`);
      continue;
    }
    if (existing) {
      const prevObs = Date.parse(existing.observed_at);
      const prevFetch = Date.parse(existing.fetched_at);
      if ((Number.isFinite(prevObs) && observedMs < prevObs) || (Number.isFinite(prevFetch) && fetchedAt.getTime() < prevFetch)) {
        fail(slug, "stale", res.status, "older than stored row");
        continue;
      }
    }
    const row: ResortDepthRow = {
      resort_id: resort!.id, min_in: value.minIn, max_in: value.maxIn,
      observed_at: observedAt, fetched_at: fetchedAt.toISOString(), label: value.label, source_url: valid.url,
    };
    const upsert = await upsertDepth(options.supabase!, row, timeoutMs, fetchImpl);
    if (!upsert.ok) { fail(slug, "db_error", upsert.httpStatus, upsert.detail); continue; }
    if (upsert.stored && Date.parse(upsert.stored.observed_at) > observedMs) { fail(slug, "stale", res.status, "kept fresher stored row"); continue; }
    summary.results.push({ slug, status: "upserted", row });
    summary.upserted++;
    log(`  OK   ${slug} — ${fmtRange(row.min_in, row.max_in)} (${row.label}) @ ${row.observed_at}`);
  }
  return summary;
}

export function formatDepthSummary(summary: DepthSyncSummary, dryRun: boolean): string {
  const failures = Object.entries(summary.failuresByReason).map(([k, n]) => `${k} ${n}`).join(", ");
  const ok = dryRun ? `${summary.dryRunOk} validated (dry run, nothing written)` : `${summary.upserted} upserted`;
  const skips = [summary.skippedRecent && `${summary.skippedRecent} recent`, summary.skippedInactive && `${summary.skippedInactive} inactive`].filter(Boolean);
  return `${ok}${skips.length ? `, skipped: ${skips.join(", ")}` : ""}, failures: ${failures || "none"}.`;
}
