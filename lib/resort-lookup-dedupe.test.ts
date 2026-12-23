import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

// Regression guard for the per-render resort lookup memo (Dec 2026 invocation
// spike review). Four resort pages share getResortBySlug across generateMetadata
// and the page body; /webcams shares a React cache(getAllResorts) helper
// (getWebcamsResort). These tests read source and run offline with no database.

function stripComments(code: string): string {
  return code.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
}

function resortRouteFiles(dir = "app/resorts/[slug]"): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...resortRouteFiles(full));
    else if (/\.(tsx|ts)$/.test(name) && !name.endsWith(".test.ts")) out.push(full);
  }
  return out;
}

test("getResortBySlug is memoized per render with React cache()", () => {
  const code = stripComments(readFileSync("lib/supabase.ts", "utf8"));
  assert.match(code, /import\s*\{\s*cache\s*\}\s*from\s*"react"/);
  assert.match(code, /export const getResortBySlug = cache\(fetchResortBySlug\);/);
  // A second, unmemoized export would quietly bring the duplicate reads back.
  assert.doesNotMatch(code, /export (async )?function getResortBySlug\b/);
});

test("resort pages that look the resort up twice use the shared memoized lookup", () => {
  const twice = resortRouteFiles().filter((f) => f.endsWith("page.tsx")).filter((f) => {
    const calls = stripComments(readFileSync(f, "utf8")).match(/\bgetResortBySlug\(/g) ?? [];
    return calls.length >= 2;
  });
  // overview, history, snow-forecast, snow-report (webcams uses getWebcamsResort).
  const expected = ["history/page.tsx", "page.tsx", "snow-forecast/page.tsx", "snow-report/page.tsx"].map((p) => join("app/resorts/[slug]", p));
  assert.deepEqual(twice.sort(), expected);
  for (const f of twice) {
    const code = stripComments(readFileSync(f, "utf8"));
    assert.match(code, /import\s*\{[^}]*\bgetResortBySlug\b[^}]*\}\s*from\s*"@\/lib\/supabase"/, `${f} must import getResortBySlug from @/lib/supabase`);
    assert.doesNotMatch(code, /function getResortBySlug\b/, `${f} must not define its own lookup`);
  }
});

test("webcams page memoizes getAllResorts via React cache() in metadata and body", () => {
  const code = stripComments(readFileSync("app/resorts/[slug]/webcams/page.tsx", "utf8"));
  assert.match(code, /import\s*\{\s*cache\s*\}\s*from\s*"react"/);
  assert.match(code, /import\s*\{[^}]*\bgetAllResorts\b[^}]*\}\s*from\s*"@\/lib\/supabase"/);
  assert.match(code, /const getWebcamsResort = cache\(async \([^)]*\) => \{[^}]*\bgetAllResorts\(\)[^}]*\}\);/);
  const [, meta = "", body = ""] = code.match(/export async function generateMetadata\b([\s\S]*?)export default async function\b([\s\S]*)/) ?? [];
  assert.match(meta, /\bgetWebcamsResort\(/);
  assert.match(body, /\bgetWebcamsResort\(/);
  assert.doesNotMatch(code, /\bgetResortBySlug\b/);
});

test("freshness is unchanged: resort HTML pages keep hourly ISR and alternates keep 15 minutes", () => {
  for (const f of resortRouteFiles()) {
    const code = readFileSync(f, "utf8");
    const m = code.match(/export const revalidate = (\d+);/);
    if (!m) continue;
    const expected = f.endsWith("page.tsx") ? 3600 : 900;
    assert.equal(Number(m[1]), expected, `${f} revalidate changed`);
  }
});

test("alert delivery is unchanged: the daily alert trigger cron is still scheduled", () => {
  const config = JSON.parse(readFileSync("vercel.json", "utf8")) as { crons?: { path: string; schedule: string }[] };
  assert.deepEqual(config.crons?.find((c) => c.path === "/api/alerts/trigger"), { path: "/api/alerts/trigger", schedule: "0 13 * * *" });
});
