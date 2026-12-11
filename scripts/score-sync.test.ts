// Runs the real script against a stand-in for PostgREST on localhost. The
// script reads the database as it loads, so it cannot be imported; every
// address and key it could use is set here, and .env.local never overrides a
// variable that is already set.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { fileURLToPath } from "node:url";

import { computeScore, type ScoreComponents } from "../lib/score";
import { addDays } from "../lib/snow-history";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const mountainToday = (): string => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Denver", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

interface WrittenRow {
  date: string;
  score: number;
  components: ScoreComponents;
}

interface Run {
  /** Today, yesterday and the day before, as the script counted them. */
  days: [string, string, string];
  written: WrittenRow[];
  reads: string[];
  out: string;
}

/**
 * What the script upserts for one resort with no opening row, a 30 in base on
 * every day, and a stored score row on each of the last `stored` days that
 * recorded it open.
 */
async function run(args: string[], stored: number): Promise<Run> {
  const today = mountainToday();
  const days: Run["days"] = [today, addDays(today, -1), addDays(today, -2)];
  const written: WrittenRow[] = [];
  const reads: string[] = [];
  const tables: Record<string, unknown[]> = {
    resorts: [{ id: "r1", slug: "big-white", name: "Big White", state: "BC", country: "CA", lat: 49.7, lng: -118.9, snotel_station_id: null }],
    snow_reports: [...days].reverse().map((day) => ({ source: "open_meteo", updated_at: `${day}T19:00:00Z`, base_depth: 30, new_snow_24h: 0, new_snow_48h: 0, swe_in: null, pct_of_normal: null, conditions: null })),
    resort_scores: days.slice(0, stored).map((date) => ({ date, components: OPEN_DAY })),
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const table = url.pathname.replace("/rest/v1/", "");
    let body = "";
    req.on("data", (chunk) => (body += chunk));
    req.on("end", () => {
      if (req.method === "GET") reads.push(table);
      else written.push(...(JSON.parse(body) as WrittenRow[]));
      res.setHeader("content-type", "application/json");
      const offset = Number(url.searchParams.get("offset") ?? 0);
      res.end(JSON.stringify(req.method === "GET" && offset === 0 ? tables[table] ?? [] : []));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  try {
    const { port } = server.address() as AddressInfo;
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/score-sync.ts", ...args], {
      cwd: ROOT,
      timeout: 60_000,
      env: { ...process.env, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${port}`, SUPABASE_SERVICE_ROLE_KEY: "test", NEXT_PUBLIC_SUPABASE_ANON_KEY: "test" },
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    const code = await new Promise((resolve, reject) => {
      child.on("error", reject);
      child.on("close", resolve);
    });
    assert.equal(code, 0, out);
    // A run that crossed midnight counted other days than this one did: take it again.
    if (mountainToday() !== today) return await run(args, stored);
    return { days, written, reads, out };
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

/** The components of a day the lift feed showed the resort open, as the script stored them at the time. */
const OPEN_DAY = computeScore({
  date: "2026-12-06",
  depth: { baseDepthIn: 30, pctOfNormal: null, source: "model" },
  recent: { newSnow7dIn: null, newSnow24hIn: 0, newSnow48hIn: 0, daysSinceSnow: null, source: "model" },
  forecast: null,
  quality: { tempMaxF3d: null, tempSource: "none", tags: [] },
  status: { value: "OPEN", source: "operator" },
}).components;

test("a backfill keeps the status a past day was recorded with and rests on the dates where no row says", async () => {
  // Today's stored row must not count: today is always read afresh.
  const { days: [today, yesterday, twoDaysAgo], written, out } = await run(["--backfill", "3"], 2);
  const status = Object.fromEntries(written.map((r) => [r.date, r.components.operatingStatus.points]));
  assert.deepEqual(status, { [twoDaysAgo]: 0, [yesterday]: 10, [today]: 0 }, out);
  assert.deepEqual(written.find((r) => r.date === yesterday)?.components.operatingStatus, OPEN_DAY.operatingStatus);
  assert.equal(new Set(written.map((r) => r.components.depthVsNormal.points)).size, 1, "everything else is scored the same way on each day");
});

test("the scheduled run and a dry run: no stored scores are read for one day, and --dry-run writes nothing", async () => {
  const scheduled = await run([], 1);
  assert.deepEqual(scheduled.written.map((r) => r.date), [scheduled.days[0]]);
  assert.ok(!scheduled.reads.includes("resort_scores"));
  assert.deepEqual((await run(["--backfill", "3", "--dry-run"], 0)).written, []);
});
