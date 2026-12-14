import { test } from "node:test";
import assert from "node:assert/strict";
import { buildSnowReportRow, createSnowReportWriter, packConditions, type SnowReportInput } from "./snow-report-writer";

const NOW = new Date("2026-11-28T12:00:00.000Z");
const HEADERS = { apikey: "k", Authorization: "Bearer k", "Content-Type": "application/json" };

const conditions = {
  tags: ["powder", "fresh"],
  narrative: "Eight inches overnight.",
  trend7d: "rising",
  outlook: "more_snow",
  condRating: "great",
} as unknown as SnowReportInput["conditions"];

const input: SnowReportInput = {
  resortId: "r1",
  source: "snotel",
  baseDepthIn: 41.6,
  newSnow24hIn: 8,
  newSnow48hIn: 11,
  sweIn: 9.4,
  pctOfNormal: 112,
  conditions,
  snowingNow: true,
};

interface Call { url: string; init: RequestInit | undefined }

function recorder(respond: () => Response) {
  const calls: Call[] = [];
  const fetchImpl = (async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    return respond();
  }) as typeof fetch;
  return { calls, writer: createSnowReportWriter({ supabaseUrl: "https://db.test", headers: HEADERS, fetchImpl }) };
}

test("packConditions joins the tags and keeps the narrative behind ||", () => {
  assert.equal(packConditions(["a", "b"], "Story."), "a,b||Story.");
  assert.equal(packConditions([], "Story."), "||Story.");
});

test("buildSnowReportRow rounds the base depth and stores new snow as given", () => {
  assert.deepEqual(buildSnowReportRow(input, NOW), {
    resort_id: "r1",
    base_depth: 42,
    new_snow_24h: 8,
    new_snow_48h: 11,
    swe_in: 9.4,
    pct_of_normal: 112,
    trend_7d: "rising",
    outlook: "more_snow",
    auto_cond_rating: "great",
    conditions: "powder,fresh||Eight inches overnight.",
    snowing_now: true,
    source: "snotel",
    updated_at: "2026-11-28T12:00:00.000Z",
  });
});

test("buildSnowReportRow keeps a missing depth null and carries the model source", () => {
  const row = buildSnowReportRow({ ...input, source: "open_meteo", baseDepthIn: null, sweIn: null, pctOfNormal: null }, NOW);
  assert.equal(row.base_depth, null);
  assert.equal(row.swe_in, null);
  assert.equal(row.pct_of_normal, null);
  assert.equal(row.source, "open_meteo");
});

test("insertSnowReport posts the built row to snow_reports", async () => {
  const { calls, writer } = recorder(() => new Response(null, { status: 201 }));
  await writer.insertSnowReport(input, NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://db.test/rest/v1/snow_reports");
  assert.equal(calls[0].init?.method, "POST");
  assert.deepEqual(calls[0].init?.headers, HEADERS);
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), buildSnowReportRow(input, NOW));
});

test("upsertSnowpackDaily merges duplicates and sends the row untouched", async () => {
  const { calls, writer } = recorder(() => new Response(null, { status: 201 }));
  const row = { resort_id: "r1", station_id: "842:CO:SNTL", date: "2026-11-28", snow_depth_in: 41, new_snow_in: null };
  await writer.upsertSnowpackDaily(row);
  assert.equal(calls[0].url, "https://db.test/rest/v1/snowpack_daily");
  assert.deepEqual(calls[0].init?.headers, { ...HEADERS, Prefer: "resolution=merge-duplicates" });
  assert.deepEqual(JSON.parse(String(calls[0].init?.body)), row);
});

test("updateResortRating patches cond_rating on the one resort", async () => {
  const { calls, writer } = recorder(() => new Response(null, { status: 204 }));
  await writer.updateResortRating("r1", "good");
  assert.equal(calls[0].url, "https://db.test/rest/v1/resorts?id=eq.r1");
  assert.equal(calls[0].init?.method, "PATCH");
  assert.equal(calls[0].init?.body, JSON.stringify({ cond_rating: "good" }));
});

test("a failed write throws with the status and the response text", async () => {
  const { writer } = recorder(() => new Response("permission denied", { status: 403 }));
  await assert.rejects(writer.insertSnowReport(input, NOW), /snow_reports insert failed \(403\): permission denied/);
  await assert.rejects(writer.upsertSnowpackDaily({ resort_id: "r1", station_id: "s", date: "2026-11-28" }), /snowpack_daily upsert failed \(403\)/);
  await assert.rejects(writer.updateResortRating("r1", "good"), /resorts\.cond_rating update failed \(403\)/);
});

test("fetchUserReports asks for unflagged reports from the last 24 h", async () => {
  const reports = [{ snow_quality: "powder", visibility: "good", wind: "calm", trail_conditions: "groomed" }];
  const { calls, writer } = recorder(() => Response.json(reports));
  assert.deepEqual(await writer.fetchUserReports("r1", NOW), reports);
  assert.equal(
    calls[0].url,
    "https://db.test/rest/v1/user_conditions?resort_id=eq.r1&is_flagged=eq.false&created_at=gte.2026-11-27T12:00:00.000Z&select=snow_quality,visibility,wind,trail_conditions",
  );
});

test("fetchUserReports fails soft to an empty list", async () => {
  const { writer } = recorder(() => new Response("boom", { status: 500 }));
  assert.deepEqual(await writer.fetchUserReports("r1", NOW), []);
});
