#!/usr/bin/env tsx

/**
 * pipeline-sync.ts
 * ────────────────
 * CLI wrapper for the multi-source pipeline orchestrator.
 * Fetches data from all sources, blends per resort, and writes
 * blended conditions to Supabase.
 *
 * Usage:
 *   npx tsx scripts/pipeline-sync.ts
 *   npx tsx scripts/pipeline-sync.ts --dry-run
 */

import path from "node:path";
import { fileURLToPath } from "node:url";

import { runPipelineSync } from "../lib/pipeline/orchestrator";
import { loadEnv } from "./rest-helpers.mjs";

// ─── Load .env.local manually ────────────────────────────────

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");


loadEnv(path.join(ROOT, ".env.local"));
loadEnv(path.join(ROOT, ".env"));

// ─── Parse args ──────────────────────────────────────────────

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const writeLegacySnowReports = args.includes("--legacy-snow-reports");

// ─── Run ─────────────────────────────────────────────────────

async function main(): Promise<void> {
  console.log("[pipeline-sync] PeakCam Multi-Source Pipeline (deprecated entrypoint)");
  console.log(`[pipeline-sync] Mode: ${dryRun ? "DRY RUN" : "LIVE"}, legacySnowReports=${writeLegacySnowReports}\n`);

  await runPipelineSync({ dryRun, writeLegacySnowReports });

  console.log("\n[pipeline-sync] Complete.");
}

main().catch((err) => {
  console.error(
    "[pipeline-sync] Fatal:",
    err instanceof Error ? err.message : err,
  );
  process.exit(1);
});
