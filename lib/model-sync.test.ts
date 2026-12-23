import { test } from "node:test";
import assert from "node:assert/strict";

import type { OpenMeteoResponse } from "./open-meteo";
import { createSnowReportWriter, type SnowReportInput, type SnowpackDailyRow } from "./snow-report-writer";
import { runModelSync, type ModelResort, type ModelSyncWriter } from "./model-sync";

const START = new Date("2026-12-23T12:45:00.000Z");
const json = (body: unknown, status = 200, headers?: HeadersInit) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const resort = (id: string, name: string, lat = 40.5, lng = -111.6): ModelResort => ({
  id, name, lat, lng, resort_metadata: { elevation_base_ft: 8000, elevation_summit_ft: 10000 },
});

function buildPayload(opts: { startMs?: number; snowDepthM?: number | null; snowDepthLen?: number; snowfallCm?: number | null; dropHourIso?: string } = {}): OpenMeteoResponse {
  const { startMs = Date.UTC(2026, 11, 21, 0, 0), snowDepthM = 0.8, snowDepthLen, snowfallCm = 0.5, dropHourIso } = opts;
  const time: string[] = [];
  for (let i = 0; i < 144; i++) {
    const t = new Date(startMs + i * 3600_000).toISOString().slice(0, 16);
    if (t !== dropHourIso) time.push(t);
  }
  const n = time.length;
  const fill = <T>(v: T) => new Array<T>(n).fill(v);
  return {
    utc_offset_seconds: -7 * 3600,
    hourly_units: { time: "iso8601", snow_depth: "m", snowfall: "cm" },
    elevation: 2500,
    hourly: {
      time,
      snowfall: fill(snowfallCm),
      snow_depth: new Array(snowDepthLen ?? n).fill(snowDepthM),
      temperature_2m: fill(-4),
      wind_gusts_10m: fill(25),
      wind_speed_10m: fill(12),
      wind_direction_10m: fill(270),
      cloud_cover: fill(50),
      freezing_level_height: fill(2000),
      weathercode: fill(71),
      precipitation_probability: fill(70),
    },
    daily: {
      time: ["2026-12-21", "2026-12-22", "2026-12-23", "2026-12-24", "2026-12-25"],
      weathercode: [71, 71, 71, 3, 0],
      temperature_2m_max: [-2, -2, -2, 0, 2],
      temperature_2m_min: [-8, -8, -8, -6, -4],
      snowfall_sum: [12, 12, 12, 0, 0],
      precipitation_probability_max: [70, 70, 70, 20, 10],
      wind_gusts_10m_max: [25, 25, 25, 15, 10],
      wind_direction_10m_dominant: [270, 270, 270, 180, 90],
    },
  };
}

function makeWriter(events: string[] = []) {
  const daily = new Map<string, SnowpackDailyRow>();
  const reports: SnowReportInput[] = [];
  const ratings = new Map<string, string>();
  const writer: ModelSyncWriter = {
    fetchUserReports: async () => (events.push("fetchUserReports"), []),
    upsertSnowpackDaily: async (row) => { events.push(`upsert:${row.resort_id}`); daily.set(`${row.resort_id}:${row.date}`, row); },
    insertSnowReport: async (input) => { events.push(`report:${input.resortId}`); reports.push(input); },
    updateResortRating: async (id, rating) => { events.push(`rating:${id}`); ratings.set(id, rating); },
  };
  return { writer, daily, reports, ratings };
}

test("runModelSync paces politely, recovers 429/timeout via withOpenMeteoRetry, skips trailing sleep, and reads history after upsert", async () => {
  let clockMs = START.getTime();
  const sleeps: number[] = [];
  const events: string[] = [];
  const logs: string[] = [];
  const errors: string[] = [];
  const { writer, daily, reports, ratings } = makeWriter(events);
  const calls = new Map<string, number>();
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const key = String(input).includes("40.5000") ? "r1" : "r2";
    const n = (calls.get(key) ?? 0) + 1;
    calls.set(key, n);
    if (key === "r1" && n === 1) return json({ error: true, reason: "Minutely API request limit exceeded." }, 429, { "Retry-After": "5" });
    if (key === "r2" && n === 1) throw new DOMException("timed out", "TimeoutError");
    return json(buildPayload());
  }) as typeof fetch;

  const result = await runModelSync({
    resorts: [resort("r1", "Alpha"), resort("r2", "Beta", 41.5, -112.6)],
    fetchDepthHistory: async (id) => (events.push(`history:${id}`), [30, 31, 32]),
    writer, fetchImpl, dryRun: false, callGapMs: 1_000, callGapJitterMs: 200, random: () => 0.5,
    now: () => new Date(clockMs),
    sleep: async (ms) => { sleeps.push(ms); clockMs += ms; },
    log: (m) => logs.push(m), error: (m) => errors.push(m),
  });

  assert.equal(result.synced, 2);
  assert.equal(result.missingDepth, 0);
  assert.equal(result.providerAttempts, 4);
  assert.equal(result.providerRetries, 2);
  assert.equal(result.providerRecovered, 2);
  assert.equal(result.totalRetryWaitMs, 7_700);
  assert.equal(result.exitCode, 0);
  assert.deepEqual(sleeps, [5_500, 1_100, 2_200]);
  assert.deepEqual(events.slice(0, 4), ["upsert:r1", "history:r1", "fetchUserReports", "report:r1"]);
  assert.equal(daily.get("r1:2026-12-23")?.snow_depth_in, 32);
  assert.equal(reports.length, 2);
  assert.equal(ratings.size, 2);
  assert.ok(errors.some((e) => e.includes("Alpha") && e.includes("action=retry")));
  assert.ok(logs.some((l) => l.includes("2 synced, 0 no data (0 missing depth), 0 failed (0 provider, 0 processing) of 2 total")));
});

test("runModelSync never overwrites an existing valid reading on null or absent depth, preserves genuine 0, and counts missingDepth", async () => {
  const { writer, daily, reports, ratings } = makeWriter();
  const logs: string[] = [];
  daily.set("r-null:2026-12-23", { resort_id: "r-null", station_id: "open-meteo", date: "2026-12-23", snow_depth_in: 32, swe_in: null });
  daily.set("r-absent:2026-12-23", { resort_id: "r-absent", station_id: "open-meteo", date: "2026-12-23", snow_depth_in: 28, swe_in: null });
  ratings.set("r-null", "fair");
  ratings.set("r-absent", "fair");
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const lat = Number(new URL(String(input)).searchParams.get("latitude"));
    if (lat === 40) return json(buildPayload({ snowDepthM: null }));
    if (lat === 41) return json(buildPayload({ snowDepthLen: 48 }));
    return json(buildPayload({ snowDepthM: 0 }));
  }) as typeof fetch;

  const result = await runModelSync({
    resorts: [resort("r-null", "NullPeak", 40), resort("r-absent", "AbsentPeak", 41), resort("r-zero", "ZeroPeak", 42)],
    fetchDepthHistory: async () => [], writer, fetchImpl, dryRun: false, callGapMs: 0, callGapJitterMs: 0,
    now: () => START, sleep: async () => {}, log: (m) => logs.push(m), error: () => {},
  });

  assert.equal(result.synced, 1);
  assert.equal(result.noData, 2);
  assert.equal(result.missingDepth, 2);
  assert.equal(result.failed, 0);
  assert.equal(result.exitCode, 0);
  assert.equal(daily.get("r-null:2026-12-23")?.snow_depth_in, 32);
  assert.equal(daily.get("r-absent:2026-12-23")?.snow_depth_in, 28);
  assert.equal(ratings.get("r-null"), "fair");
  assert.equal(ratings.get("r-absent"), "fair");
  assert.equal(daily.get("r-zero:2026-12-23")?.snow_depth_in, 0);
  assert.deepEqual(reports.map((r) => [r.resortId, r.baseDepthIn]), [["r-zero", 0]]);
  assert.ok(logs.some((l) => l.includes("1 synced, 2 no data (2 missing depth)")));
});

test("runModelSync splits exhausted/non-retryable provider failures from missing data and stops at retry budget", async () => {
  let clockMs = START.getTime();
  const calls = new Map<string, number>();
  const errors: string[] = [];
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const lat = Number(new URL(String(input)).searchParams.get("latitude"));
    calls.set(String(lat), (calls.get(String(lat)) ?? 0) + 1);
    if (lat === 41) return json({ error: true, reason: "Minutely API request limit exceeded." }, 429, { "Retry-After": "2" });
    if (lat === 42) throw new DOMException("timed out", "TimeoutError");
    if (lat === 43) return new Response("{not-json", { status: 200 });
    if (lat === 44) return json(buildPayload({ dropHourIso: "2026-12-23T05:00" }));
    if (lat === 45) return json(buildPayload({ snowfallCm: null }));
    return json({ error: true, reason: "Daily API request limit exceeded." }, 429);
  }) as typeof fetch;

  const result = await runModelSync({
    resorts: [
      resort("r1", "RatePeak", 41), resort("r2", "TimeoutPeak", 42), resort("r3", "MalformedPeak", 43),
      resort("r4", "StalePeak", 44), resort("r5", "NullSnowPeak", 45), resort("r6", "DailyPeak", 46),
    ],
    fetchDepthHistory: async () => [], writer: makeWriter().writer, fetchImpl, dryRun: true,
    callGapMs: 0, callGapJitterMs: 0, random: () => 0,
    now: () => new Date(clockMs), sleep: async (ms) => void (clockMs += ms),
    log: () => {}, error: (m) => errors.push(m),
  });

  assert.equal(result.noData, 2);
  assert.equal(result.missingDepth, 0);
  assert.equal(result.providerFailed, 4);
  assert.equal(result.exitCode, 1);
  assert.deepEqual([calls.get("41"), calls.get("42"), calls.get("43"), calls.get("46")], [3, 3, 1, 1]);
  assert.deepEqual([result.failures["429"], result.failures.timeout, result.failures.other], [2, 1, 1]);
  assert.ok(errors.some((e) => e.includes("MalformedPeak") && e.includes("stop=non_retryable")));
  assert.ok(errors.some((e) => e.includes("DailyPeak") && e.includes("stop=daily_limit")));

  const budgeted = await runModelSync({
    resorts: [resort("b1", "One", 40), resort("b2", "Two", 41)],
    fetchDepthHistory: async () => [], writer: makeWriter().writer,
    fetchImpl: (async () => json({ error: true, reason: "Minutely API request limit exceeded." }, 429)) as typeof fetch,
    dryRun: true, callGapMs: 0, callGapJitterMs: 0, maxTotalRetryWaitMs: 65_000, random: () => 0,
    now: () => START, sleep: async () => {}, log: () => {}, error: () => {},
  });
  assert.equal(budgeted.totalRetryWaitMs, 60_000);
  assert.equal(budgeted.providerRetries, 1);
  assert.equal(budgeted.exitCode, 1);
});

test("runModelSync honors dryRun and classifies processing errors separately from provider failures", async () => {
  const events: string[] = [];
  const { writer } = makeWriter(events);
  const dry = await runModelSync({
    resorts: [resort("r-dry", "DryPeak")], fetchDepthHistory: async () => [], writer,
    fetchImpl: (async () => json(buildPayload())) as typeof fetch,
    dryRun: true, callGapMs: 0, callGapJitterMs: 0, now: () => START, sleep: async () => {}, log: () => {}, error: () => {},
  });
  assert.equal(dry.synced, 1);
  assert.equal(dry.exitCode, 0);
  assert.deepEqual(events, ["fetchUserReports"]);

  const failed = await runModelSync({
    resorts: [resort("r-wf", "WriteFailPeak")], fetchDepthHistory: async () => [],
    writer: { ...writer, upsertSnowpackDaily: async () => { throw new Error("boom 500"); } },
    fetchImpl: (async () => json(buildPayload())) as typeof fetch,
    dryRun: false, callGapMs: 0, callGapJitterMs: 0, now: () => START, sleep: async () => {}, log: () => {}, error: () => {},
  });
  assert.deepEqual([failed.providerFailed, failed.writeFailed, failed.failed, failed.exitCode], [0, 1, 1, 1]);
});

test("runModelSync forwards snapshot.currentHour as modelValidAt, normalizes to UTC via writer, and preserves updated_at and daily key", async () => {
  const syncNow = new Date("2026-12-23T02:45:00.000Z"); // 2026-12-22T19:45:00-07:00 locally
  const postedReports: Record<string, unknown>[] = [];
  const postedDaily: SnowpackDailyRow[] = [];
  const recordedInputs: Array<{ input: SnowReportInput; now: Date | undefined }> = [];
  const baseWriter = createSnowReportWriter({
    supabaseUrl: "https://db.test",
    headers: { apikey: "k", Authorization: "Bearer k", "Content-Type": "application/json" },
    fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
      const target = String(url);
      if (target.endsWith("/snowpack_daily")) postedDaily.push(JSON.parse(String(init?.body)));
      if (target.endsWith("/snow_reports")) postedReports.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 201 });
    }) as typeof fetch,
  });
  const writer: ModelSyncWriter = {
    fetchUserReports: async () => [],
    upsertSnowpackDaily: (row) => baseWriter.upsertSnowpackDaily(row),
    insertSnowReport: (input, now) => {
      recordedInputs.push({ input, now });
      return baseWriter.insertSnowReport(input, now);
    },
    updateResortRating: (id, rating) => baseWriter.updateResortRating(id, rating),
  };

  const result = await runModelSync({
    resorts: [resort("r-tz", "LocalDayPeak")],
    fetchDepthHistory: async () => [32],
    writer,
    // Dec 22 19:00 local needs >=48 preceding hours (Dec 20 00:00 start gives 67 past hours).
    fetchImpl: (async () => json(buildPayload({ startMs: Date.UTC(2026, 11, 20, 0, 0) }))) as typeof fetch,
    dryRun: false, callGapMs: 0, callGapJitterMs: 0,
    now: () => syncNow, sleep: async () => {}, log: () => {}, error: () => {},
  });

  assert.equal(result.synced, 1);
  assert.equal(recordedInputs.length, 1);
  assert.equal(recordedInputs[0].input.modelValidAt, "2026-12-22T19:00:00-07:00");
  assert.equal(recordedInputs[0].now?.toISOString(), "2026-12-23T02:45:00.000Z");
  assert.equal(postedReports.length, 1);
  assert.equal(postedReports[0].model_valid_at, "2026-12-23T02:00:00.000Z");
  assert.equal(postedReports[0].updated_at, "2026-12-23T02:45:00.000Z");
  assert.equal(postedDaily.length, 1);
  assert.equal(postedDaily[0].date, "2026-12-23");
});
