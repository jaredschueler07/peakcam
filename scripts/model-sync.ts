#!/usr/bin/env tsx

/**
 * model-sync.ts
 * ─────────────
 * Snow sync for every resort WITHOUT a SNOTEL station (South
 * America + any other non-NRCS-network resort), using the
 * Open-Meteo global weather model. Mirrors scripts/snotel-sync.ts's
 * structure and writes to the same tables snotel-sync uses.
 *
 * Usage:
 *   npx tsx scripts/model-sync.ts
 *   npx tsx scripts/model-sync.ts --dry-run
 *
 * Reads:  .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
 * Writes: snowpack_daily, snow_reports, resorts.cond_rating
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { runModelSync, STATION_ID, type ModelResort } from "../lib/model-sync.js";
import { createSnowReportWriter } from "../lib/snow-report-writer.js";
import { loadEnv, sleep, supabaseHeaders } from "./rest-helpers.mjs";

// ─── Load .env.local manually ────────────────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");


loadEnv(path.join(ROOT, ".env.local"));
loadEnv(path.join(ROOT, ".env"));

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!SUPABASE_URL || !SERVICE_KEY) {
  console.error(
    "Missing env vars. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local",
  );
  process.exit(1);
}

const supaHeaders = supabaseHeaders(SERVICE_KEY, { json: true });
const writer = createSnowReportWriter({ supabaseUrl: SUPABASE_URL, headers: supaHeaders });

// ─── Parse args ────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");

// ─── Step 1: Fetch resorts with no SNOTEL station ─────────────────────────

async function fetchResorts(): Promise<ModelResort[]> {
  const url =
    `${SUPABASE_URL}/rest/v1/resorts?select=id,name,lat,lng,resort_metadata(elevation_base_ft,elevation_summit_ft)` +
    `&is_active=eq.true&snotel_station_id=is.null`;
  const resp = await fetch(url, { headers: supaHeaders });
  if (!resp.ok) throw new Error(`Supabase resorts fetch failed: ${resp.status}`);
  return resp.json();
}

// ─── Step 2: Depth history (last 7 days) ──────────────────────────────────

async function fetchDepthHistory(resortId: string): Promise<(number | null)[]> {
  const url =
    `${SUPABASE_URL}/rest/v1/snowpack_daily?resort_id=eq.${resortId}&station_id=eq.${STATION_ID}` +
    `&order=date.desc&limit=7&select=snow_depth_in`;
  const resp = await fetch(url, { headers: supaHeaders });
  if (!resp.ok) return [];
  const rows: { snow_depth_in: number | null }[] = await resp.json();
  return rows.map((r) => r.snow_depth_in).reverse(); // oldest-first
}

// ─── Steps 3–4: user reports and the report writes ────────────────────────
// Shared with scripts/snotel-sync.ts: lib/snow-report-writer.ts.
// Retry/pacing/orchestration live in lib/model-sync.ts for unit testing.

async function main(): Promise<void> {
  const resorts = await fetchResorts();
  const summary = await runModelSync({
    resorts,
    fetchDepthHistory,
    writer,
    dryRun,
    sleep,
  });
  process.exitCode = summary.exitCode;
}

main().catch((err) => {
  console.error("[model-sync] Fatal:", err instanceof Error ? err.message : err);
  process.exit(1);
});
