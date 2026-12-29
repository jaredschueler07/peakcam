import { test } from "node:test";
import assert from "node:assert/strict";
import { conditionsResponse } from "../app/api/mobile/conditions/conditions";

const id = "df7772ca-1f03-43ee-b768-991da5d58926";
const other = "d8c89a8f-a350-40b7-bd41-ad280257b2d2";
const now = Date.parse("2026-12-22T20:00:00Z");
const row = {
  id: other, resort_id: id, snow_quality: "powder", visibility: "clear", wind: "calm",
  trail_conditions: "groomed", notes: "Soft snow", created_at: "2026-12-22T19:30:00Z",
};
const url = "https://www.peakcam.io/api/mobile/conditions?resort_id=";
type Reader = Parameters<typeof conditionsResponse>[1];
const get = (read: Reader, query = id) => conditionsResponse(new Request(url + query), read, () => now);

test("only accepts one well-formed public resort id, before touching a reader", async () => {
  let calls = 0;
  for (const suffix of ["", "not-an-id", id + "&resort_id=" + id, id + "&select=*", id + "%0a"]) {
    const response = await get(async () => { calls++; return null; }, suffix);
    assert.equal(response.status, 400);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  assert.equal(calls, 0);
});

test("projects public view fields even if the upstream shape expands", async () => {
  const response = await get(async resort => {
    assert.equal(resort, id);
    return {
      live: { resort_id: id, top_snow_quality: "powder", total_votes_12h: 2, session_id: "secret" },
      reports: [{ ...row, user_id: "secret", flags: "secret", ip_hash: "secret", is_flagged: false }],
    };
  }, id.toUpperCase());
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), {
    resort_id: id, live: { resort_id: id, top_snow_quality: "powder", total_votes_12h: 2 },
    reports: [row],
  });
});

test("never leaks cross-resort, flagged, future, expired or duplicate rows", async () => {
  const response = await get(async () => ({ live: null, reports: [
    { ...row, resort_id: other }, { ...row, is_flagged: true },
    { ...row, created_at: "2026-12-20T19:59:59Z" }, { ...row, created_at: "2030-01-01T00:00:00Z" },
    { ...row, created_at: "invalid" }, row, row,
  ] }));
  assert.deepEqual((await response.json()).reports, [row]);
});

test("returns at most ten reports, with most recent first", async () => {
  const reports = Array.from({ length: 15 }, (_, index) => ({
    ...row, id: id.slice(0, -2) + (10 + index), created_at: new Date(now - (15 - index) * 1000).toISOString(),
  }));
  const data = await (await get(async () => ({ live: null, reports }))).json();
  assert.deepEqual(data.reports, reports.reverse().slice(0, 10));
});

test("inactive or unknown resorts reveal no reports or upstream details", async () => {
  const response = await get(async () => "missing" as const);
  assert.equal(response.status, 404);
  assert.equal(response.headers.get("cache-control"), "no-store");
  assert.deepEqual(await response.json(), { error: "Resort not found." });
});

test("a failed read is never an empty success or a database diagnostic", async () => {
  for (const read of [
    async () => { throw new Error("private diagnostic"); },
    async () => null,
    async () => ({ live: null, reports: null as unknown as [] }),
    async () => ({ live: { resort_id: other, total_votes_12h: 2 }, reports: [] }),
  ]) {
    const response = await get(read);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.doesNotMatch(await response.text(), /diagnostic/);
  }
  const empty = await get(async () => ({ live: null, reports: [] }));
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { resort_id: id, live: null, reports: [] });
});
