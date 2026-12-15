import { test } from "node:test";
import assert from "node:assert/strict";
import { findSweeps, parseHourRows, sameHourBaseline, type HourRow } from "./isr-sweep";

// Measured from Supabase edge logs (Vercel function IPs only), Dec 2026.
// Dec 13 is an ordinary day; Dec 9, 11 and 14 carry the crawler sweeps.
const MEASURED: HourRow[] = [
  { hour: "2026-12-09T03:00:00", slugReads: 1416, distinctSlugs: 242, requests: 8726 },
  { hour: "2026-12-09T04:00:00", slugReads: 4275, distinctSlugs: 320, requests: 25597 },
  { hour: "2026-12-09T05:00:00", slugReads: 1101, distinctSlugs: 226, requests: 7101 },
  { hour: "2026-12-09T13:00:00", slugReads: 1801, distinctSlugs: 318, requests: 11929 },
  { hour: "2026-12-09T23:00:00", slugReads: 3794, distinctSlugs: 319, requests: 28770 },
  { hour: "2026-12-11T02:00:00", slugReads: 2099, distinctSlugs: 319, requests: 14393 },
  { hour: "2026-12-11T03:00:00", slugReads: 1408, distinctSlugs: 246, requests: 8865 },
  { hour: "2026-12-11T04:00:00", slugReads: 3655, distinctSlugs: 319, requests: 21659 },
  { hour: "2026-12-11T05:00:00", slugReads: 3759, distinctSlugs: 319, requests: 28396 },
  { hour: "2026-12-13T02:00:00", slugReads: 1750, distinctSlugs: 260, requests: 11126 },
  { hour: "2026-12-13T03:00:00", slugReads: 1464, distinctSlugs: 239, requests: 9266 },
  { hour: "2026-12-13T04:00:00", slugReads: 1684, distinctSlugs: 264, requests: 10961 },
  { hour: "2026-12-13T05:00:00", slugReads: 1841, distinctSlugs: 283, requests: 11725 },
  { hour: "2026-12-13T13:00:00", slugReads: 1752, distinctSlugs: 245, requests: 10341 },
  { hour: "2026-12-13T23:00:00", slugReads: 1876, distinctSlugs: 264, requests: 11105 },
  { hour: "2026-12-14T04:00:00", slugReads: 4017, distinctSlugs: 319, requests: 0 },
];

const OPTS = { catalogSize: 319, readsPerRender: 2 };

test("flags the measured sweep hours and nothing on the ordinary day", () => {
  const hours = findSweeps(MEASURED, OPTS).map((f) => f.hour);
  assert.deepEqual(hours, [
    "2026-12-09T04:00:00",
    "2026-12-09T23:00:00",
    "2026-12-11T04:00:00",
    "2026-12-11T05:00:00",
    "2026-12-14T04:00:00",
  ]);
  assert.ok(hours.every((h) => !h.startsWith("2026-12-13")));
});

test("full-coverage hours near baseline are not sweeps (Dec 9 13:00, Dec 11 02:00)", () => {
  const hours = new Set(findSweeps(MEASURED, OPTS).map((f) => f.hour));
  assert.equal(hours.has("2026-12-09T13:00:00"), false);
  assert.equal(hours.has("2026-12-11T02:00:00"), false);
});

test("compares against the same UTC hour on ordinary days only", () => {
  const dec14 = MEASURED.find((r) => r.hour === "2026-12-14T04:00:00")!;
  // Dec 9 and Dec 11 at 04:00 were sweeps too; only Dec 13 (1,684) is ordinary.
  assert.equal(sameHourBaseline(MEASURED, dec14, 0.95 * 319), 1684);
  assert.equal(sameHourBaseline(MEASURED, dec14), 3655); // unfiltered median hides the sweep
  const finding = findSweeps(MEASURED, OPTS).find((f) => f.hour === dec14.hour)!;
  assert.equal(finding.baselineSlugReads, 1684);
  assert.equal(finding.ratio, 2.39);
  assert.equal(finding.estRenders, 2009);
  assert.equal(finding.estExtraRenders, 1167);
});

test("render estimates follow reads per render (2 before the memo, 1 after)", () => {
  const ordinary = MEASURED.filter((r) => r.hour.startsWith("2026-12-13") || r.hour.startsWith("2026-12-14"));
  const before = findSweeps(ordinary, { catalogSize: 319, readsPerRender: 2 })[0];
  const after = findSweeps(ordinary, { catalogSize: 319, readsPerRender: 1 })[0];
  assert.equal(after.estRenders, before.estRenders * 2 - 1); // 4,017 vs round(2,008.5)
  assert.throws(() => findSweeps(ordinary, { catalogSize: 319, readsPerRender: 0 }));
});

test("parses the log query's export shape", () => {
  const rows = parseHourRows({ result: [{ t: "2026-12-13T04:00:00", slug_reads: 1684, slugs: 264, all_req: 10961 }] });
  assert.deepEqual(rows, [{ hour: "2026-12-13T04:00:00", slugReads: 1684, distinctSlugs: 264, requests: 10961 }]);
  assert.throws(() => parseHourRows([{ t: "2026-12-13T04:00:00" }]));
  assert.throws(() => parseHourRows({}));
});
