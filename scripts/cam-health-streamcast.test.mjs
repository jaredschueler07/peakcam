import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { checkCamOnce, countsTowardDisable } from "./cam-health-check.mjs";

const WIDGET = "https://tv.streamcasthd.com/live-stream-video-widget/laslenas";
const OTHER = "https://example.com/live-stream-video-widget/laslenas";
const NOW = new Date("2026-12-23T15:00:00.000Z");
const now = () => NOW;
const makeCam = (over = {}) => ({
  id: "ll1", name: "Las Lenas", embed_type: "iframe", embed_url: WIDGET,
  is_active: false, auto_disabled: true, consecutive_failures: 3, ...over,
});
const noFetch = async () => { throw new Error("fetchImpl must not be called"); };

test("fetchAllCams selects still_captured_at", () => {
  const src = readFileSync(new URL("./cam-health-check.mjs", import.meta.url), "utf8");
  assert.match(src, /\/rest\/v1\/cams\?select=[^"`]*\bstill_captured_at\b/);
});

test("streamcasthd missing, invalid, >2h stale, or future still_captured_at is inconclusive", async () => {
  const cases = [
    ["missing", undefined],
    ["null", null],
    ["empty", ""],
    ["non-string", NOW.getTime()],
    ["invalid", "not-a-timestamp"],
    ["stale >2h", new Date(NOW.getTime() - 2 * 3_600_000 - 1).toISOString()],
    ["future", new Date(NOW.getTime() + 1).toISOString()],
  ];
  for (const [label, still_captured_at] of cases) {
    const res = await checkCamOnce(makeCam({ still_captured_at }), 1000, { fetchImpl: noFetch, now });
    assert.deepEqual(
      { ok: res.ok, inconclusive: res.inconclusive, retryable: res.retryable, counts: countsTowardDisable(res, -35.14, NOW) },
      { ok: false, inconclusive: true, retryable: false, counts: false },
      label
    );
    assert.ok(typeof res.error === "string" && res.error.length > 0, label);
  }
});

test("streamcasthd with fresh still_captured_at checks player HTTP status (200/404)", async () => {
  for (const [status, expectedOk, ageMs] of [[200, true, 30 * 60_000], [200, true, 2 * 3_600_000], [404, false, 1_000]]) {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return new Response("<html></html>", { status }); };
    const still_captured_at = new Date(NOW.getTime() - ageMs).toISOString();
    const res = await checkCamOnce(makeCam({ still_captured_at }), 1000, { fetchImpl, now });
    assert.deepEqual(calls, [WIDGET]);
    assert.equal(res.inconclusive, undefined);
    assert.equal(res.ok, expectedOk);
    assert.equal(res.status, status);
  }
});

test("unrelated iframe and non-iframe matching URL bypass the streamcasthd guard", async () => {
  for (const cam of [makeCam({ embed_url: OTHER }), makeCam({ embed_url: `${WIDGET}?x=1` }), makeCam({ embed_type: "link" })]) {
    const calls = [];
    const fetchImpl = async (url) => { calls.push(url); return new Response("ok", { status: 200 }); };
    const res = await checkCamOnce(cam, 1000, { fetchImpl, now });
    assert.deepEqual(calls, [cam.embed_url]);
    assert.equal(res.ok, true);
    assert.equal(res.status, 200);
    assert.equal(res.inconclusive, undefined);
  }
});
