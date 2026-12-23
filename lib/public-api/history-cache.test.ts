import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Where the resort history single flight sits (lib/public-api/data.ts).
 *
 * Mirrors season-aggregates-cache.test.ts: the single flight wraps the raw
 * read, `unstable_cache` wraps the single flight so every caller still gets
 * the 900 s revalidate and catalogue tag recorded in Next's request scope, and
 * the exported loader calls the cached wrapper.
 */
const source = readFileSync(fileURLToPath(new URL("./data.ts", import.meta.url)), "utf8");

function body(start: string, end: string): string {
  const from = source.indexOf(start);
  assert.ok(from >= 0, `${start} is in data.ts`);
  const to = source.indexOf(end, from);
  assert.ok(to > from, `${end} follows ${start}`);
  return source.slice(from, to);
}

test("the history single flight wraps the raw read and keys on resortId, stationId, and since", () => {
  const singleFlight = body("const fetchResortHistorySingleFlight = keyedSingleFlight(", ");\n");
  assert.match(singleFlight, /=>\s*fetchResortHistory\(resortId,\s*stationId,\s*since\)/);
  assert.match(singleFlight, /\(resortId,\s*stationId,\s*since\)\s*=>\s*JSON\.stringify\(\[resortId,\s*stationId,\s*since\]\)/);
  assert.doesNotMatch(singleFlight, /unstable_cache|Cached\(/);
});

test("the history cache wraps the single flight with its own key, 900s revalidate, and catalog tag", () => {
  const cached = body("const getResortHistoryCached = unstable_cache(", "});\n");
  assert.match(cached, /=>\s*fetchResortHistorySingleFlight\(resortId,\s*stationId,\s*since\)/);
  assert.match(cached, /\["peakcam:public-api:history:v1"\]/);
  assert.match(cached, /revalidate:\s*900/);
  assert.match(cached, /tags:\s*\["peakcam-resort-catalog"\]/);
  assert.equal(source.split('"peakcam:public-api:history:v1"').length - 1, 1);

  const loader = body("export function loadResortHistory(", "\n}\n");
  assert.match(loader, /return getResortHistoryCached\(resort\.id,\s*resort\.snotel_station_id \?\? null,\s*historySince\(now\)\);/);
});

test("fetchResortHistory propagates errors instead of catching and returning empties", () => {
  const fetcher = body("async function fetchResortHistory(", "\n}\n");
  assert.doesNotMatch(fetcher, /\bcatch\b/);
  assert.match(fetcher, /getSnowpackDailySince\(resortId,\s*since\)/);
});
