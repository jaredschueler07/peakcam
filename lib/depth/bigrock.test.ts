import assert from "node:assert/strict";
import test from "node:test";
import { bigRockSource } from "./bigrock";

const SAMPLE = JSON.stringify({
  current: true,
  revision: "20261229-094007-e5ki4m",
  integration_version: "8",
  generated_at: "2026-12-29 18:52:10",
  state: {
    report_date: "2026-12-29",
    mountain_status: "closed",
    base_depth: "18 inches",
    snow_24: "1 inches",
    snow_7: "1 inches",
    primary_surface: "Variable",
    public_note: "",
    approved_at: "2026-12-29 09:39:10",
    last_updated: "2026-12-29 09:40:07",
  },
  counts: {
    trails_open: 0,
    trails_race: 0,
    trails_total: 25,
    lifts_open: 0,
    lifts_total: 3,
  },
});

function samplePayload(
  rootOverrides: Record<string, unknown> = {},
  stateOverrides: Record<string, unknown> = {},
): string {
  const base = JSON.parse(SAMPLE) as { state: Record<string, unknown> } & Record<string, unknown>;
  return JSON.stringify({
    ...base,
    state: { ...base.state, ...stateOverrides },
    ...rootOverrides,
  });
}

test("bigRockSource metadata matches the official public report", () => {
  assert.equal(bigRockSource.slug, "bigrock-mountain");
  assert.equal(bigRockSource.url, "https://bigrockmaine.com/mountain/trail-report/");
  assert.equal(bigRockSource.feedUrl, "https://bigrockmaine.com/wp-json/bigrock-ops/v1/public-report");
});

test("parses the real closed-mountain sample using last_updated in EST", () => {
  assert.deepEqual(bigRockSource.parse(SAMPLE, new Date("2026-12-29T23:59:59.000Z")), {
    minIn: 18,
    maxIn: 18,
    observedAt: "2026-12-29T14:40:07.000Z",
    label: "Base",
  });
});

test("uses EDT offset in summer and accepts singular or plural inch wording", () => {
  const summer = samplePayload(
    { revision: "20260715-094007-Ab12Cd" },
    {
      report_date: "2026-07-15",
      last_updated: "2026-07-15 09:40:07",
      base_depth: "1 inch",
    },
  );
  assert.deepEqual(bigRockSource.parse(summer), {
    minIn: 1,
    maxIn: 1,
    observedAt: "2026-07-15T13:40:07.000Z",
    label: "Base",
  });

  const pluralOne = samplePayload({}, { base_depth: "1 inches" });
  assert.deepEqual(bigRockSource.parse(pluralOne), {
    minIn: 1,
    maxIn: 1,
    observedAt: "2026-12-29T14:40:07.000Z",
    label: "Base",
  });
});

test("rejects non-current reports", () => {
  for (const current of [false, "true", 1, null, undefined]) {
    assert.equal(bigRockSource.parse(samplePayload({ current })), null);
  }
});

test("rejects absent, malformed, or contradicting revision", () => {
  const invalidRevisions = [
    undefined,
    null,
    "",
    "20261229-094007-e5ki4",
    "20261229-094007-e5ki4m7",
    "20261229-094007-e5ki4_",
    "20261229-094008-e5ki4m",
    "20261228-094007-e5ki4m",
  ];
  for (const revision of invalidRevisions) {
    assert.equal(bigRockSource.parse(samplePayload({ revision })), null);
  }
});

test("rejects absent, malformed, invalid, or contradicting report_date and last_updated", () => {
  const cases: Array<Record<string, unknown>> = [
    { report_date: undefined },
    { last_updated: undefined },
    { report_date: "2026-12-28" },
    { last_updated: "2026-12-29T09:40:07" },
    { last_updated: "2026-12-29 09:40" },
    { last_updated: "2026-12-29 09:40:07 EST" },
    { last_updated: "2026-12-29 09:40:07Z" },
    { last_updated: " 2026-12-29 09:40:07" },
  ];
  for (const stateOverrides of cases) {
    assert.equal(bigRockSource.parse(samplePayload({}, stateOverrides)), null);
  }

  // Matching revisions isolate calendar and DST edge-case rejection.
  const springGap = samplePayload(
    { revision: "20260308-023000-e5ki4m" },
    { report_date: "2026-03-08", last_updated: "2026-03-08 02:30:00" },
  );
  const fallBack = samplePayload(
    { revision: "20261101-013000-e5ki4m" },
    { report_date: "2026-11-01", last_updated: "2026-11-01 01:30:00" },
  );
  const badLeap = samplePayload(
    { revision: "20260229-094007-e5ki4m" },
    { report_date: "2026-02-29", last_updated: "2026-02-29 09:40:07" },
  );
  assert.equal(bigRockSource.parse(springGap), null);
  assert.equal(bigRockSource.parse(fallBack), null);
  assert.equal(bigRockSource.parse(badLeap), null);
});

test("rejects missing or non-positive-integer-inch base_depth and ignores snowfall", () => {
  const invalidDepths = [
    undefined,
    null,
    18,
    "",
    "0 inches",
    "-4 inches",
    "18.5 inches",
    "18-24 inches",
    "18 in",
    "18",
    "18 cm",
    "18+ inches",
    "601 inches",
    "<b>18 inches</b>",
    "999999999999999999999 inches",
  ];
  for (const base_depth of invalidDepths) {
    assert.equal(bigRockSource.parse(samplePayload({}, { base_depth, snow_24: "12 inches" })), null);
  }
});

test("rejects empty, malformed, HTML, non-object, invalid-state, and oversized bodies", () => {
  const invalidBodies = [
    "",
    "not json",
    "<html><body>18 inches</body></html>",
    "[]",
    "null",
    samplePayload({ state: undefined }),
    samplePayload({ state: null }),
    samplePayload({ state: [] }),
    SAMPLE.padEnd(1_000_001, " "),
  ];
  for (const body of invalidBodies) {
    assert.equal(bigRockSource.parse(body), null);
  }
});
