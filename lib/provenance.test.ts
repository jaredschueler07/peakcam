import { test } from "node:test";
import assert from "node:assert/strict";
import { endOfDayUtc } from "./stations/types";
import {
  EMPTY_SNOWPACK_DAYS,
  OBSERVED_DAY_CLOCK_SLACK_MS,
  SOURCE_KINDS,
  reportObservedAt,
  reportObservedDate,
  sourceKindOf,
  withObservedDate,
  withObservedDates,
  type ObservedReport,
  type SnowpackDayRef,
  type SnowpackDaysIndex,
} from "./provenance";
import { FIELD_SOURCES, reportFieldSource } from "./conditions-contract";
import { reportScoreSource } from "./score";
import type { SnowReport } from "./types";

// The shape of production on 2026-12-09: the sync that first saw the Dec 7
// AWDB day ran on Dec 8 at 11:15 UTC and wrote the snowpack_daily row a few
// seconds before the report; four more runs re-read the same day.

const STATION = "766:UT:SNTL";
const FIRST_SYNC = "2026-12-08T11:15:07.000Z";
const LATER_SYNC = "2026-12-09T00:15:07.000Z";

const day = (date: string, createdAt: string | null, stationId = STATION): SnowpackDayRef => ({ date, stationId, createdAt });

/** Newest first, as lib/supabase.ts getLatestSnowpackDays returns them. */
const DAYS: SnowpackDayRef[] = [day("2026-12-07", "2026-12-08T11:15:02.000Z"), day("2026-12-06", "2026-12-07T11:15:03.000Z"), day("2026-12-05", "2026-12-06T11:15:01.000Z")];

const snotel = (updated_at: string, observed_date?: string | null): ObservedReport => ({ source: "snotel", updated_at, ...(observed_date !== undefined ? { observed_date } : {}) });

test("a station report takes the newest station day first written no later than the report", () => {
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, DAYS), "2026-12-07");
  // The same day for every later re-read of that value.
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, DAYS), "2026-12-07");
  // Row order does not matter.
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [...DAYS].reverse()), "2026-12-07");
});

test("a model estimate, and a SNOTEL-labelled report on a resort without a station, observe nothing", () => {
  assert.equal(reportObservedDate({ source: "open_meteo", updated_at: LATER_SYNC }, false, DAYS), null);
  assert.equal(reportObservedDate({ source: "open_meteo", updated_at: LATER_SYNC }, STATION, DAYS), null);
  assert.equal(reportObservedDate({ source: "open_meteo", updated_at: LATER_SYNC, observed_date: "2026-12-07" }, STATION, DAYS), null);
  assert.equal(reportObservedDate(snotel(LATER_SYNC), false, DAYS), null);
  assert.equal(reportObservedDate({ source: "resort", updated_at: LATER_SYNC }, STATION, DAYS), null);
  assert.equal(reportObservedDate(null, STATION, DAYS), null);
});

test("a report served from an older cache never takes a day that arrived after it", () => {
  // Yesterday evening's report, read back after this morning's sync wrote Dec 7.
  const cached = snotel("2026-12-08T00:15:09.000Z");
  assert.equal(reportObservedDate(cached, STATION, DAYS), "2026-12-06");
  // Inside the clock slack the day still counts (sync host and database clocks differ by seconds).
  const within = new Date(Date.parse("2026-12-08T11:15:02.000Z") - OBSERVED_DAY_CLOCK_SLACK_MS + 1000).toISOString();
  assert.equal(reportObservedDate(snotel(within), STATION, DAYS), "2026-12-07");
  const outside = new Date(Date.parse("2026-12-08T11:15:02.000Z") - OBSERVED_DAY_CLOCK_SLACK_MS - 1000).toISOString();
  assert.equal(reportObservedDate(snotel(outside), STATION, DAYS), "2026-12-06");
});

test("a day after the report's own UTC day is rejected, with or without created_at", () => {
  const future = [day("2026-12-10", null), ...DAYS];
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, future), "2026-12-07");
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [day("2026-12-10", "2026-12-08T00:00:00.000Z")]), null);
});

test("model-sync rows in the same table are never a station day", () => {
  const mixed = [day("2026-12-08", "2026-12-08T12:45:00.000Z", "open-meteo"), ...DAYS];
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, mixed), "2026-12-07");
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [day("2026-12-08", null, "open-meteo")]), null);
});

// review r1-4: this test used to pin "the newest day up to the report's day is used". Matched by date alone,
// a report served from an older cache takes a day a later sync wrote: `created_at` is the only proof a day was
// on file when the report was written. Without it the answer is "not known".
test("without created_at (the column missing) no day can be proven, so none is served", () => {
  const bare = DAYS.map((d) => ({ ...d, createdAt: null }));
  // The reviewer's case: the report's own UTC day is on file, written by a later sync the same day.
  assert.equal(reportObservedDate(snotel("2026-12-06T18:15:00.000Z"), STATION, bare), null);
  assert.equal(reportObservedDate(snotel("2026-12-07T06:15:00.000Z"), STATION, [day("2026-12-07", null), ...DAYS.slice(1)], "2026-12-07T11:20:00.000Z"), null);
  // The production schedule: the 06:15 report on Dec 8 was built from Dec 6, and Dec 7 arrived at 11:15.
  // Dec 7 is before the report's UTC day and still newer than its reading.
  assert.equal(reportObservedDate(snotel("2026-12-08T06:15:09.000Z"), STATION, bare, "2026-12-08T11:20:00.000Z"), null);
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, bare), null);
  // With the column the same two reports are dated, each from the day that was on file.
  assert.equal(reportObservedDate(snotel("2026-12-08T06:15:09.000Z"), STATION, DAYS, "2026-12-08T11:20:00.000Z"), "2026-12-06");
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, DAYS), "2026-12-07");
  // A newer undated row is never skipped in favour of an older dated one: that would be a day early.
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [day("2026-12-07", null), ...DAYS.slice(1)]), null);
  // An undated row older than a proven day changes nothing.
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [...DAYS.slice(0, 2), day("2026-12-05", null)]), "2026-12-07");
  // A day already on the report needs no proof.
  assert.equal(reportObservedDate(snotel(LATER_SYNC, "2026-12-07"), STATION, bare), "2026-12-07");
});

test("a day already on the report wins over the join; a malformed one does not", () => {
  assert.equal(reportObservedDate(snotel(LATER_SYNC, "2026-12-05"), STATION, DAYS), "2026-12-05");
  assert.equal(reportObservedDate(snotel(LATER_SYNC, "2026-12-05"), true), "2026-12-05");
  assert.equal(reportObservedDate(snotel(LATER_SYNC, "yesterday"), STATION, DAYS), "2026-12-07");
  assert.equal(reportObservedDate(snotel(LATER_SYNC, "2026-13-45"), true), null);
  assert.equal(reportObservedDate(snotel(LATER_SYNC, null), true), null);
});

test("no days, an unparseable report time, or malformed rows give null, never a guess", () => {
  assert.equal(reportObservedDate(snotel(LATER_SYNC), true), null);
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, []), null);
  assert.equal(reportObservedDate(snotel("not a time"), STATION, DAYS), null);
  assert.equal(reportObservedDate(snotel(LATER_SYNC), STATION, [day("12/07/2026", null), day("2026-12-07", "garbage")]), null);
});

test("a report newer than the index snapshot is unknown rather than a day early", () => {
  // The index was read before this morning's sync: it does not hold Dec 7 yet.
  const stale = DAYS.slice(1);
  const readAt = "2026-12-08T11:05:00.000Z";
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, stale, readAt), null);
  // Without the snapshot time the rule can only answer from what it was given.
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, stale), "2026-12-06");
  // A snapshot read after the report (past the clock slack) is trusted.
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, DAYS, "2026-12-08T11:30:00.000Z"), "2026-12-07");
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, DAYS, new Date(Date.parse(FIRST_SYNC) + OBSERVED_DAY_CLOCK_SLACK_MS - 1000).toISOString()), null);
  // An unparseable snapshot time does not block the lookup.
  assert.equal(reportObservedDate(snotel(FIRST_SYNC), STATION, DAYS, "garbage"), "2026-12-07");
});

test("reportObservedAt stamps the day like the station layer does, and reads only the report", () => {
  assert.equal(reportObservedAt(snotel(LATER_SYNC, "2026-12-07"), true), "2026-12-07T23:59:59.000Z");
  assert.equal(reportObservedAt(snotel(LATER_SYNC, "2026-12-07"), true), endOfDayUtc("2026-12-07"));
  assert.equal(reportObservedAt(snotel(LATER_SYNC), true), null);
  assert.equal(reportObservedAt({ source: "open_meteo", updated_at: LATER_SYNC, observed_date: "2026-12-07" }, false), null);
  assert.equal(reportObservedAt(undefined, true), null);
});

// ── Attaching the day to the catalogue ───────────────────────

function fullReport(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "sr", resort_id: "r", base_depth: 34, new_snow_24h: 0, new_snow_48h: 0, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: null, source: "snotel", updated_at: LATER_SYNC, swe_in: 8.1, pct_of_normal: 107, trend_7d: "stable", outlook: "stable", auto_cond_rating: "fair", snowing_now: false,
    ...over,
  };
}

const INDEX: SnowpackDaysIndex = { readAt: "2026-12-09T00:40:00.000Z", byResort: { snowbird: DAYS, apex: [day("2026-12-08", "2026-12-08T12:45:00.000Z", "open-meteo")] } };

test("withObservedDates fills station reports, leaves model rows and reportless resorts alone, and never overwrites", () => {
  const snowbird = { id: "snowbird", snotel_station_id: STATION, snow_report: fullReport() };
  const apex = { id: "apex", snotel_station_id: null, snow_report: fullReport({ source: "open_meteo", pct_of_normal: null }) };
  const silent = { id: "silent", snotel_station_id: STATION, snow_report: null };
  const stored = { id: "snowbird", snotel_station_id: STATION, snow_report: fullReport({ observed_date: "2026-12-04" }) };
  const unknown = { id: "not-in-index", snotel_station_id: STATION, snow_report: fullReport() };

  const out = withObservedDates([snowbird, apex, silent, stored, unknown], INDEX);
  assert.equal(out[0].snow_report?.observed_date, "2026-12-07");
  assert.equal(snowbird.snow_report.observed_date, undefined, "the input row is not mutated");
  assert.equal(out[0].snow_report?.updated_at, LATER_SYNC);
  assert.equal(out[1], apex);
  assert.equal(out[2], silent);
  assert.equal(out[3], stored);
  assert.equal(out[3].snow_report?.observed_date, "2026-12-04");
  assert.equal(out[4], unknown);
});

test("an empty or missing index changes nothing, so a failed read cannot break a page", () => {
  const snowbird = { id: "snowbird", snotel_station_id: STATION, snow_report: fullReport() };
  assert.equal(withObservedDate(snowbird, EMPTY_SNOWPACK_DAYS), snowbird);
  assert.equal(withObservedDate(snowbird, null), snowbird);
  assert.equal(withObservedDate(snowbird, undefined), snowbird);
  assert.deepEqual(withObservedDates([snowbird], EMPTY_SNOWPACK_DAYS), [snowbird]);
  assert.deepEqual(EMPTY_SNOWPACK_DAYS, { readAt: null, byResort: {} });
});

test("the catalogue join honours the snapshot time: a report newer than the index stays unknown", () => {
  const fresh = { id: "snowbird", snotel_station_id: STATION, snow_report: fullReport({ updated_at: "2026-12-09T00:45:00.000Z" }) };
  assert.equal(withObservedDate(fresh, INDEX), fresh);
});

// review r1-3: snowpack_daily holds one row per (resort, date), so after a resort is moved to another station
// the old station's rows stay in the ten-day window beside the new one's. The join took the newest of them.
test("after a station change only the resort's current station counts", () => {
  const OLD = "100:CO:SNTL";
  const NEW = "200:CO:SNTL";
  // Station A wrote Dec 7 early on Dec 8. The resort then moved to station B, which runs a day behind: the
  // 12:15 sync upserted Dec 6 under B and built the report from it. A's Dec 7 row is still in the window.
  const days = [day("2026-12-07", "2026-12-08T00:15:00.000Z", OLD), day("2026-12-06", "2026-12-08T12:15:02.000Z", NEW), day("2026-12-05", "2026-12-06T11:15:00.000Z", OLD)];
  const report = snotel("2026-12-08T12:15:07.000Z");
  assert.equal(reportObservedDate(report, NEW, days), "2026-12-06");
  assert.equal(reportObservedDate(report, OLD, days), "2026-12-07", "the same rows read for the old station give its own day");
  // Before station B's first sync nothing of B's is on file: unknown, never A's day under B's name.
  const beforeFirstSync = [days[0], days[2]];
  assert.equal(reportObservedDate(snotel("2026-12-08T06:15:07.000Z"), NEW, beforeFirstSync), null);
  // Without the station id there is no join at all, only a day already on the report.
  assert.equal(reportObservedDate(report, true, days), null);
  assert.equal(reportObservedDate(snotel("2026-12-08T12:15:07.000Z", "2026-12-06"), true, days), "2026-12-06");

  // The catalogue join passes the resort's own id.
  const moved = { id: "moved", snotel_station_id: NEW, snow_report: fullReport({ updated_at: "2026-12-08T12:15:07.000Z" }) };
  assert.equal(withObservedDate(moved, { readAt: "2026-12-08T12:40:00.000Z", byResort: { moved: days } }).snow_report?.observed_date, "2026-12-06");
  const early = { id: "moved", snotel_station_id: NEW, snow_report: fullReport({ updated_at: "2026-12-08T06:15:07.000Z" }) };
  assert.equal(withObservedDate(early, { readAt: "2026-12-08T06:40:00.000Z", byResort: { moved: beforeFirstSync } }), early);
});

// ── Source kind (audit #5) ───────────────────────────────────

test("sourceKindOf maps every source word the API serves onto one vocabulary", () => {
  assert.deepEqual([...SOURCE_KINDS], ["station", "model", "operator", "derived", "profile"]);
  const table: Record<string, string | null> = {
    // MeasurementSource: the raw snow_reports.source.
    snotel: "station",
    open_meteo: "model",
    pipeline: "derived",
    manual: "operator",
    resort: "operator",
    // ScoreSource (lib/score.ts) and the plain conditions sources.
    model: "model",
    operator: "operator",
    profile: "profile",
    derived: "derived",
    none: null,
    // StationSource: the observation networks.
    ghcn: "station",
    nws: "station",
    bc_asws: "station",
    eccc: "station",
  };
  for (const [source, kind] of Object.entries(table)) assert.equal(sourceKindOf(source), kind, source);
  // Every conditions-contract source, the `station:<network>` forms included.
  for (const source of FIELD_SOURCES) {
    const expected = source.startsWith("station:") ? "station" : table[source];
    assert.equal(sourceKindOf(source), expected, source);
    assert.ok(expected === null || (SOURCE_KINDS as readonly string[]).includes(expected), source);
  }
  assert.equal(sourceKindOf(null), null);
  assert.equal(sourceKindOf(undefined), null);
  assert.equal(sourceKindOf(""), null);
  assert.equal(sourceKindOf("something new"), null);
  // A SNOTEL-labelled report on a resort without a station is not a station reading; nothing else depends on the flag.
  assert.equal(sourceKindOf("snotel", false), "derived");
  assert.equal(sourceKindOf("open_meteo", true), "model");
  assert.equal(sourceKindOf("station:snotel", false), "station");
});

test("the two existing report-source mappers agree with sourceKindOf for every raw source, so the three cannot drift", () => {
  for (const raw of ["snotel", "open_meteo", "pipeline", "manual", "resort", "unheard-of", null]) {
    for (const hasStation of [true, false]) {
      const kind = sourceKindOf(raw, hasStation);
      assert.equal(sourceKindOf(reportScoreSource(raw, hasStation)), kind, `score mapper, ${raw}, station ${hasStation}`);
      assert.equal(sourceKindOf(reportFieldSource(raw, hasStation)), kind, `contract mapper, ${raw}, station ${hasStation}`);
    }
  }
});
