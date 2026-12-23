import { test } from "node:test";
import assert from "node:assert/strict";
import { checkCamOnce, countsTowardDisable } from "./cam-health-check.mjs";

const UID = "0123456789abcdef0123456789abcdef";
const EMBED = `https://api.wetmet.net/widgets/stream/frame.php?uid=${UID}`;
const RUC = "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-01-01";
const TOKEN = "TEST_NO_LOG";
const HOSTS = ["wmso-us-ea1.wetmet.net", "wms-prod-3.wetmet.net", "wms-prod-5.wetmet.net"];
const vurl = (host = HOSTS[0], tail = "/live/260-01-01/playlist.m3u8") => `https://${host}${tail}?token=${TOKEN}`;
const VURL = vurl();
const MASTER = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\nchunklist_w1.m3u8\n";
const MEDIA = "#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:6\n#EXTINF:6.0,\nseg001.ts\n";
const NOV = new Date("2026-11-15T12:00:00Z");
const cam = (embed_url = EMBED) => ({ id: "w1", name: "WetMet", embed_type: "iframe", embed_url, is_active: true, auto_disabled: false, consecutive_failures: 0 });
const html = (body, type = "text/html", status = 200) => new Response(body, { status, headers: { "content-type": type } });
const page = (u, pad = 0, status = 200) => {
  const s = `<html><script>var vurl = "${u}";</script></html>`;
  return html(pad ? s + " ".repeat(pad + 1 - s.length) : s, "text/html", status);
};
const hls = (body, status = 200, type = "application/vnd.apple.mpegurl") => new Response(body, { status, headers: { "content-type": type } });
const redir = (loc) => new Response(null, { status: 302, headers: { location: loc } });
const timeoutErr = () => { throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); };

async function run(embedUrl, first, second) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url: String(url), method: (init.method ?? "GET").toUpperCase(), redirect: init.redirect, hasSignal: Boolean(init.signal) });
    if (calls.length === 1) return first();
    if (calls.length === 2 && second) return second();
    throw new Error(`unexpected request #${calls.length}: ${url}`);
  };
  const res = await checkCamOnce(cam(embedUrl), 10_000, { fetchImpl });
  assert.ok(!JSON.stringify(res).includes(TOKEN), `token leaked in ${JSON.stringify(res).replaceAll(TOKEN, "[REDACTED]")}`);
  return { res, calls };
}

function assertManual(calls, expectedUrls) {
  assert.ok(calls.length <= 2, `expected <= 2 calls, got ${calls.length}`);
  assert.deepStrictEqual(calls.map((c) => c.url), expectedUrls);
  for (const c of calls) {
    assert.strictEqual(c.redirect, "manual", c.url);
    assert.strictEqual(c.hasSignal, true, c.url);
  }
}

test("wetmet uid: valid hosts and real HLS master/media playlists succeed without fetching segments", async () => {
  const cases = [
    ["ea1 master", HOSTS[0], MASTER],
    ["prod-3 media", HOSTS[1], MEDIA],
    ["prod-5 master", HOSTS[2], MASTER],
  ];
  for (const [label, host, body] of cases) {
    const u = vurl(host);
    const { res, calls } = await run(EMBED, () => page(u), () => hls(body));
    assertManual(calls, [EMBED, u]);
    assert.strictEqual(res.ok, true, label);
    assert.notStrictEqual(res.inconclusive, true, label);
  }
});

test("wetmet uid: playlist-only 404/410 reports noStream with seasonal countsTowardDisable", async () => {
  for (const status of [404, 410]) {
    const { res, calls } = await run(EMBED, () => page(VURL), () => hls("", status));
    assertManual(calls, [EMBED, VURL]);
    assert.deepStrictEqual({ ok: res.ok, noStream: res.noStream, retryable: res.retryable, inconclusive: Boolean(res.inconclusive) }, { ok: false, noStream: true, retryable: false, inconclusive: false }, `playlist ${status}`);
    assert.strictEqual(countsTowardDisable(res, 45.33, NOV), true, `playlist ${status} in season`);
    assert.strictEqual(countsTowardDisable(res, -33.35, NOV), false, `playlist ${status} off season`);
  }
});

test("wetmet uid: rejected pages, URLs, redirects, limits, invalid HLS, 5xx and timeouts are inconclusive", async () => {
  const cases = [
    ["embed 404", () => page(VURL, 0, 404), null, [EMBED]],
    ["embed 410", () => page(VURL, 0, 410), null, [EMBED]],
    ["embed 503", () => page(VURL, 0, 503), null, [EMBED]],
    ["embed redirect", () => redir("https://evil.example/"), null, [EMBED]],
    ["embed timeout", timeoutErr, null, [EMBED]],
    ["embed non-html", () => html(`{"vurl":"${VURL}"}`, "application/json"), null, [EMBED]],
    ["missing vurl", () => html("<html>no stream</html>"), null, [EMBED]],
    ["overlong page", () => page(VURL, 256 * 1024), null, [EMBED]],
    ["bad host", () => page(vurl("evil.example")), null, [EMBED]],
    ["bad path", () => page(vurl(HOSTS[0], "/vod/260-01-01/playlist.m3u8")), null, [EMBED]],
    ["credentials", () => page(`https://u:p@${HOSTS[0]}/live/260-01-01/playlist.m3u8?token=${TOKEN}`), null, [EMBED]],
    ["fragment", () => page(`${VURL}#frag`), null, [EMBED]],
    ["port", () => page(`https://${HOSTS[0]}:8443/live/260-01-01/playlist.m3u8?token=${TOKEN}`), null, [EMBED]],
    ["playlist redirect", () => page(VURL), () => redir("https://evil.example/p.m3u8"), [EMBED, VURL]],
    ["playlist 503", () => page(VURL), () => hls("", 503), [EMBED, VURL]],
    ["playlist timeout", () => page(VURL), timeoutErr, [EMBED, VURL]],
    ["overlong playlist", () => page(VURL), () => hls(MEDIA + "#".repeat(64 * 1024 + 1 - MEDIA.length)), [EMBED, VURL]],
    ["non-hls body", () => page(VURL), () => hls("<html>err</html>"), [EMBED, VURL]],
    ["extm3u only", () => page(VURL), () => hls("#EXTM3U\n#EXT-X-VERSION:3\n"), [EMBED, VURL]],
    ["extinf no url", () => page(VURL), () => hls("#EXTM3U\n#EXTINF:6.0,\n#EXT-X-ENDLIST\n"), [EMBED, VURL]],
    ["stream-inf no url", () => page(VURL), () => hls("#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1200000\n"), [EMBED, VURL]],
    ["url without tags", () => page(VURL), () => hls("#EXTM3U\nseg001.ts\n"), [EMBED, VURL]],
  ];
  for (const [label, first, second, expectedUrls] of cases) {
    const { res, calls } = await run(EMBED, first, second);
    assertManual(calls, expectedUrls);
    assert.deepStrictEqual({ ok: res.ok, inconclusive: res.inconclusive, retryable: res.retryable, noStream: Boolean(res.noStream) }, { ok: false, inconclusive: true, retryable: false, noStream: false }, label);
    assert.strictEqual(countsTowardDisable(res, 45.33, NOV), false, `${label} in season`);
    assert.strictEqual(countsTowardDisable(res, -33.35, NOV), false, `${label} off season`);
  }
});

test("wetmet ruc: stays a single generic GET with redirect follow", async () => {
  const { res, calls } = await run(RUC, () => html("<html>ok</html>"));
  assert.deepStrictEqual(calls, [{ url: RUC, method: "GET", redirect: "follow", hasSignal: true }]);
  assert.strictEqual(res.ok, true);
  assert.strictEqual(res.status, 200);
});
