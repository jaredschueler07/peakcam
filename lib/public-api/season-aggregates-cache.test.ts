import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Where the season aggregates' single flight sits (lib/public-api/data.ts).
 *
 * `unstable_cache` does its bookkeeping per caller: it lowers the calling
 * page's revalidate to this read's 900 s and adds the read's tags to that
 * page. A caller that joined a shared promise *outside* the wrapper would skip
 * it, and the second and third leaderboard page of a batch would keep their
 * own 3600 s. So the single flight wraps the raw read, the cache wraps the
 * single flight, and the exported loader returns the cached function.
 *
 * This is a source check because the behaviour needs Next's request scope,
 * which a unit test cannot enter without importing Next internals.
 */
const source = readFileSync(fileURLToPath(new URL("./data.ts", import.meta.url)), "utf8");

function body(start: string, end: string): string {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `${start} is in data.ts`);
  const to = source.indexOf(end, from);
  assert.ok(to > from, `${end} follows ${start}`);
  return source.slice(from, to);
}

test("the season aggregates single flight wraps the raw read, not the cache", () => {
  const singleFlight = body("const fetchSeasonAggregatesSingleFlight = keyedSingleFlight(", ");\n");
  assert.match(singleFlight, /=> getSeasonAggregates\(POWDER_DAY_IN, seasonStart, weekStart\)/);
  assert.doesNotMatch(singleFlight, /unstable_cache|Cached\(/);
});

test("the cache wraps the single flight and the loader returns the cached function", () => {
  const cached = body("const getSeasonAggregatesCached = unstable_cache(", ");\n");
  assert.match(cached, /=> fetchSeasonAggregatesSingleFlight\(seasonStart, weekStart\)/);
  assert.match(cached, /revalidate: 900, tags: \["peakcam-resort-catalog"\]/);

  const loader = body("export function loadSeasonAggregates(", "\n}\n");
  assert.match(loader, /return getSeasonAggregatesCached\(seasonStart, weekStart\);/);
});

test("nothing in data.ts calls a single flight around a cached function", () => {
  for (const match of source.matchAll(/keyedSingleFlight\(\s*\(([^)]*)\)\s*=>\s*([A-Za-z0-9_]+)\(/g)) {
    assert.doesNotMatch(match[2], /Cached$/, `keyedSingleFlight wraps ${match[2]}, a cached function`);
  }
});
