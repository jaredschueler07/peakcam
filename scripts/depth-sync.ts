#!/usr/bin/env tsx
// Standalone CLI for collecting official operator snow depths into public.resort_depths.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { depthSources } from "../lib/depth/sources.js";
import type { DepthSource } from "../lib/depth/types.js";
import { DEPTH_USER_AGENT, SKIP_RECENT_MS, formatDepthSummary, syncOfficialDepths } from "../lib/depth/sync.js";
import { loadEnv } from "./rest-helpers.mjs";

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;
export interface DepthCliArgs { dryRun: boolean; only: string[] | null; }
export interface RunDepthCliOptions {
  sources?: readonly DepthSource[]; env?: Record<string, string | undefined>; fetchImpl?: typeof fetch;
  now?: () => Date; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void; errorLog?: (line: string) => void;
}

export function parseDepthCliArgs(argv: readonly string[]): DepthCliArgs {
  let dryRun = false;
  let only: string[] | null = null;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") { dryRun = true; continue; }
    if (arg === "--only" || arg.startsWith("--only=")) {
      if (only !== null) throw new Error("Duplicate --only flag");
      const raw = arg === "--only" ? argv[++i] : arg.slice("--only=".length);
      if (!raw || raw.startsWith("--")) throw new Error("Missing value for --only");
      const slugs = raw.split(",").map((s) => s.trim());
      if (slugs.some((s) => !SLUG_RE.test(s))) throw new Error("Invalid slug in --only");
      only = [...new Set(slugs)];
      continue;
    }
    throw new Error(`Unknown argument: ${arg}`);
  }
  return { dryRun, only };
}

export async function runDepthSyncCli(argv: readonly string[], options: RunDepthCliOptions = {}): Promise<number> {
  const log = options.log ?? ((line: string) => console.log(line));
  const errorLog = options.errorLog ?? ((line: string) => console.error(line));
  const env = options.env ?? process.env;
  let args: DepthCliArgs;
  try { args = parseDepthCliArgs(argv); } catch (err) {
    errorLog(`[depth-sync] ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
  const all = options.sources ?? depthSources;
  if (args.only) {
    const known = new Set(all.map((s) => s.slug));
    const unknown = args.only.filter((slug) => !known.has(slug));
    if (unknown.length) {
      errorLog(`[depth-sync] Unknown depth source slug(s) in --only: ${unknown.join(", ")}.`);
      return 1;
    }
  }
  const onlySet = args.only ? new Set(args.only) : null;
  const selected = onlySet ? all.filter((s) => onlySet.has(s.slug)) : all;
  if (!selected.length) {
    log("[depth-sync] No depth sources configured.");
    return 0;
  }
  if (!args.dryRun && (!env.NEXT_PUBLIC_SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY)) {
    errorLog("[depth-sync] Missing NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY (or pass --dry-run).");
    return 1;
  }
  log(`[depth-sync] ${args.dryRun ? "DRY RUN — " : ""}starting${args.only ? ` for ${args.only.join(",")}` : ""} (${selected.length} sources)`);
  try {
    const summary = await syncOfficialDepths({
      sources: selected, dryRun: args.dryRun, skipRecentMs: onlySet ? 0 : SKIP_RECENT_MS,
      supabase: args.dryRun ? undefined : { url: env.NEXT_PUBLIC_SUPABASE_URL!, serviceKey: env.SUPABASE_SERVICE_ROLE_KEY! },
      userAgent: env.DEPTH_SYNC_USER_AGENT?.trim() || env.OPERATOR_SYNC_USER_AGENT?.trim() || DEPTH_USER_AGENT,
      now: options.now, sleep: options.sleep, fetchImpl: options.fetchImpl, log,
    });
    log(`[depth-sync] Done. ${formatDepthSummary(summary, args.dryRun)}`);
    const ok = args.dryRun ? summary.dryRunOk : summary.upserted + summary.skippedRecent;
    if (onlySet) return summary.failed > 0 || summary.skippedInactive > 0 ? 1 : 0;
    return summary.failed > 0 && ok === 0 ? 1 : 0;
  } catch (err) {
    errorLog(`[depth-sync] Fatal: ${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

if (typeof process.argv[1] === "string" && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  const argv = process.argv.slice(2);
  let parsed: DepthCliArgs | null = null;
  try { parsed = parseDepthCliArgs(argv); } catch { /* reported below */ }
  if (parsed && !parsed.dryRun) {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    loadEnv(path.join(root, ".env.local"));
    loadEnv(path.join(root, ".env"));
  }
  runDepthSyncCli(argv).then((code) => { if (code !== 0) process.exit(code); });
}
