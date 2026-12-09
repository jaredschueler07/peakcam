import { test } from "node:test";
import assert from "node:assert";
import {
  CAMS_PAGE_SIZE,
  fetchAllPaged,
  computeCamUpdate,
  DISABLE_THRESHOLD,
  classifyFetchError,
  TLS_ERROR_CODES,
  ipcamliveStateUrl,
  ipcamliveVerdict,
  isOffSeasonAt,
  IPCAMLIVE_NO_STREAM,
  youtubeLiveness,
  YOUTUBE_ENDED,
  YOUTUBE_UNAVAILABLE,
  YOUTUBE_LOGIN_REQUIRED,
  YOUTUBE_NOT_EMBEDDABLE,
  YOUTUBE_NOT_LIVE,
  isCamstreamerUrl,
  youtubeIdFromEmbedPage,
  sniffImage,
  imageVerdict,
  IMAGE_STALE_DAYS,
  countsTowardDisable,
  UNCOUNTED_FAILURE,
  applyCamUpdate,
  brownriceSnapshotUrl,
  brownriceVerdict,
  BROWNRICE_INVALID_NAME,
} from "./cam-health-check.mjs";
// tsx hands a .ts module to an .mjs importer through CJS interop, so the named
// export may sit on `default`.
import * as mapUtils from "../lib/map-utils.ts";
import * as camPreview from "../lib/cam-preview.ts";
const isOffSeason = mapUtils.isOffSeason ?? mapUtils.default.isOffSeason;
const providerStill = camPreview.providerStill ?? camPreview.default.providerStill;

const cam = (over = {}) => ({ id: "c1", is_active: true, auto_disabled: false, consecutive_failures: 0, ...over });

test("threshold constant is 3", () => {
  assert.strictEqual(DISABLE_THRESHOLD, 3);
});

test("alive + healthy cam: resets counter, no transition", () => {
  const { body, transition } = computeCamUpdate(cam({ consecutive_failures: 2 }), true);
  assert.strictEqual(body.consecutive_failures, 0);
  assert.strictEqual(transition, null);
  assert.ok(!("is_active" in body));
});

test("dead cam below threshold: increments only", () => {
  const { body, transition } = computeCamUpdate(cam({ consecutive_failures: 1 }), false);
  assert.strictEqual(body.consecutive_failures, 2);
  assert.strictEqual(transition, null);
  assert.ok(!("is_active" in body));
});

test("dead cam reaching threshold: auto-disables", () => {
  const { body, transition } = computeCamUpdate(cam({ consecutive_failures: 2 }), false);
  assert.strictEqual(body.consecutive_failures, 3);
  assert.strictEqual(body.is_active, false);
  assert.strictEqual(body.auto_disabled, true);
  assert.strictEqual(transition, "disabled");
});

test("already auto-disabled + still dead: counts up, no re-transition", () => {
  const { body, transition } = computeCamUpdate(cam({ is_active: false, auto_disabled: true, consecutive_failures: 5 }), false);
  assert.strictEqual(body.consecutive_failures, undefined, "counter is frozen once auto-disabled");
  assert.ok(body.last_checked_at);
  assert.strictEqual(transition, null);
  assert.ok(!("is_active" in body));
});

test("auto-disabled cam comes back: recovers", () => {
  const { body, transition } = computeCamUpdate(cam({ is_active: false, auto_disabled: true, consecutive_failures: 4 }), true);
  assert.strictEqual(body.is_active, true);
  assert.strictEqual(body.auto_disabled, false);
  assert.strictEqual(body.consecutive_failures, 0);
  assert.strictEqual(transition, "recovered");
});

test("MANUALLY disabled cam is never re-enabled, alive or not", () => {
  const alive = computeCamUpdate(cam({ is_active: false, auto_disabled: false }), true);
  assert.ok(!("is_active" in alive.body));
  assert.strictEqual(alive.transition, null);
  const dead = computeCamUpdate(cam({ is_active: false, auto_disabled: false, consecutive_failures: 9 }), false);
  assert.ok(!("is_active" in dead.body));
  assert.strictEqual(dead.transition, null);
});

// ─── classifyFetchError ──────────────────────────────────────────────────
// undici wraps every transport failure as TypeError("fetch failed") with the
// real Node/OpenSSL error on `.cause`; build the fixtures the same way.

const fetchFailed = (cause) => new TypeError("fetch failed", { cause });
const nodeError = (message, code) => Object.assign(new Error(message), { code });

test("classifyFetchError: an expired certificate is a permanent TLS failure (A-Basin Base, browser-test D4)", () => {
  const c = classifyFetchError(fetchFailed(nodeError("certificate has expired", "CERT_HAS_EXPIRED")));
  assert.strictEqual(c.kind, "tls");
  assert.strictEqual(c.code, "CERT_HAS_EXPIRED");
  assert.strictEqual(c.retryable, false);
  assert.strictEqual(c.message, "TLS CERT_HAS_EXPIRED: certificate has expired");
});

test("classifyFetchError: every listed certificate code and the ERR_TLS_/ERR_SSL_/ERR_CERT_ prefixes are TLS", () => {
  for (const code of TLS_ERROR_CODES) {
    const c = classifyFetchError(fetchFailed(nodeError("boom", code)));
    assert.strictEqual(c.kind, "tls", code);
    assert.strictEqual(c.retryable, false, code);
  }
  for (const code of ["ERR_TLS_CERT_ALTNAME_INVALID", "ERR_CERT_DATE_INVALID", "ERR_SSL_PROTOCOL_ERROR"]) {
    const c = classifyFetchError(fetchFailed(nodeError("boom", code)));
    assert.strictEqual(c.kind, "tls", code);
    assert.strictEqual(c.code, code);
    assert.strictEqual(c.retryable, false, code);
  }
});

test("classifyFetchError: ECONNRESET during the handshake is TLS; a plain reset is a retryable network error", () => {
  const handshake = classifyFetchError(
    fetchFailed(nodeError("Client network socket disconnected before secure TLS connection was established", "ECONNRESET")),
  );
  assert.strictEqual(handshake.kind, "tls");
  assert.strictEqual(handshake.code, "ECONNRESET");
  assert.strictEqual(handshake.retryable, false);

  const plain = classifyFetchError(fetchFailed(nodeError("read ECONNRESET", "ECONNRESET")));
  assert.strictEqual(plain.kind, "network");
  assert.strictEqual(plain.code, "ECONNRESET");
  assert.strictEqual(plain.retryable, true);
  assert.strictEqual(plain.message, "network ECONNRESET: read ECONNRESET");
});

test("classifyFetchError: searches nested causes and AggregateError members", () => {
  const aggregate = new AggregateError(
    [nodeError("connect ECONNREFUSED ::1:443", "ECONNREFUSED"), nodeError("self signed certificate", "DEPTH_ZERO_SELF_SIGNED_CERT")],
    "multiple errors",
  );
  const viaAggregate = classifyFetchError(fetchFailed(aggregate));
  assert.strictEqual(viaAggregate.kind, "tls");
  assert.strictEqual(viaAggregate.code, "DEPTH_ZERO_SELF_SIGNED_CERT");
  assert.strictEqual(viaAggregate.message, "TLS DEPTH_ZERO_SELF_SIGNED_CERT: self signed certificate");

  const nested = fetchFailed(
    Object.assign(new Error("wrapper"), { cause: nodeError("unable to verify the first certificate", "UNABLE_TO_VERIFY_LEAF_SIGNATURE") }),
  );
  assert.strictEqual(classifyFetchError(nested).code, "UNABLE_TO_VERIFY_LEAF_SIGNATURE");

  // A cycle in the cause chain must not hang the classifier.
  const loop = new Error("a");
  loop.cause = loop;
  assert.strictEqual(classifyFetchError(loop).kind, "unknown");
});

test("classifyFetchError: a certificate complaint with no code is still TLS", () => {
  const c = classifyFetchError(fetchFailed(new Error("Hostname/IP does not match certificate's altnames")));
  assert.strictEqual(c.kind, "tls");
  assert.strictEqual(c.code, null);
  assert.strictEqual(c.retryable, false);
  assert.strictEqual(c.message, "TLS: Hostname/IP does not match certificate's altnames");
});

test("classifyFetchError: timeouts are retryable", () => {
  const abort = classifyFetchError(new DOMException("The operation was aborted due to timeout", "TimeoutError"));
  assert.strictEqual(abort.kind, "timeout");
  assert.strictEqual(abort.retryable, true);
  assert.strictEqual(abort.message, "timeout: The operation was aborted due to timeout");

  const connect = classifyFetchError(fetchFailed(nodeError("Connect Timeout Error", "UND_ERR_CONNECT_TIMEOUT")));
  assert.strictEqual(connect.kind, "timeout");
  assert.strictEqual(connect.code, "UND_ERR_CONNECT_TIMEOUT");
  assert.strictEqual(connect.retryable, true);
});

test("classifyFetchError: DNS — NXDOMAIN is permanent, EAI_AGAIN is transient", () => {
  const missing = classifyFetchError(fetchFailed(nodeError("getaddrinfo ENOTFOUND photosskiloveland.com", "ENOTFOUND")));
  assert.strictEqual(missing.kind, "dns");
  assert.strictEqual(missing.retryable, false);
  const again = classifyFetchError(fetchFailed(nodeError("getaddrinfo EAI_AGAIN cam.example", "EAI_AGAIN")));
  assert.strictEqual(again.kind, "dns");
  assert.strictEqual(again.retryable, true);
});

test("classifyFetchError: unrecognised errors keep the old retry behaviour and never throw", () => {
  const bare = classifyFetchError(new TypeError("fetch failed"));
  assert.strictEqual(bare.kind, "unknown");
  assert.strictEqual(bare.retryable, true);
  assert.strictEqual(bare.message, "error: fetch failed");
  assert.strictEqual(classifyFetchError("string thrown").message, "error: string thrown");
  assert.strictEqual(classifyFetchError(null).message, "error: unknown error");
  assert.strictEqual(classifyFetchError(undefined).kind, "unknown");
});

// ─── ipcamlive stream state ─────────────────────────────────────────────

test("ipcamliveStateUrl: player URL maps to the state endpoint on the same host", () => {
  assert.deepStrictEqual(ipcamliveStateUrl("https://g1.ipcamlive.com/player/player.php?alias=8h08e8bpagfd912"), {
    alias: "8h08e8bpagfd912",
    stateUrl: "https://g1.ipcamlive.com/player/getcamerastreamstate.php?alias=8h08e8bpagfd912",
  });
  assert.strictEqual(
    ipcamliveStateUrl("https://ipcamlive.com/player/player.php?alias=abc123&autoplay=1").stateUrl,
    "https://ipcamlive.com/player/getcamerastreamstate.php?alias=abc123",
  );
  // http players are upgraded: the state endpoint is asked over https.
  assert.strictEqual(
    ipcamliveStateUrl("http://G1.IPCAMLIVE.com/player/player.php?alias=abc123").stateUrl,
    "https://g1.ipcamlive.com/player/getcamerastreamstate.php?alias=abc123",
  );
});

test("ipcamliveStateUrl: everything that is not an ipcamlive player is null", () => {
  for (const url of [
    null,
    undefined,
    "",
    "not a url",
    "https://player.brownrice.com/embed/kirkwoodcornice",
    "https://evil-ipcamlive.com/player/player.php?alias=abc123",
    "https://ipcamlive.com.example.org/player/player.php?alias=abc123",
    "https://g1.ipcamlive.com/player/snapshot.php?alias=abc123",
    "https://g1.ipcamlive.com/player/player.php",
    "https://g1.ipcamlive.com/player/player.php?alias=",
    "https://g1.ipcamlive.com/player/player.php?alias=abc/../x",
    "ftp://g1.ipcamlive.com/player/player.php?alias=abc123",
  ]) {
    assert.strictEqual(ipcamliveStateUrl(url), null, String(url));
  }
});

test("ipcamliveVerdict: streamavailable 1 is up, 0 is down, as string or number", () => {
  assert.strictEqual(ipcamliveVerdict('{"details":{"alias":"x","streamavailable":"1","streamid":"abc"}}'), "up");
  assert.strictEqual(ipcamliveVerdict({ details: { streamavailable: 1 } }), "up");
  assert.strictEqual(ipcamliveVerdict('{"details":{"alias":"x","streamavailable":"0","streamid":null}}'), "down");
  assert.strictEqual(ipcamliveVerdict({ details: { streamavailable: 0 } }), "down");
});

test("ipcamliveVerdict: an unreadable answer is unknown, never a failure", () => {
  for (const payload of ["", "<html>404</html>", "{}", '{"details":{}}', '{"details":null}', '{"details":{"streamavailable":"2"}}', null, undefined, 42]) {
    assert.strictEqual(ipcamliveVerdict(payload), "unknown", String(payload));
  }
});

test("the no-stream reason string is stable (the run log and alerts key on it)", () => {
  assert.strictEqual(IPCAMLIVE_NO_STREAM, "ipcamlive: no stream");
});

test("isOffSeasonAt matches lib/map-utils isOffSeason for every month in both hemispheres", () => {
  for (const lat of [37.23, 46.9, -32.83, -41.15]) {
    for (let month = 0; month < 12; month++) {
      const date = new Date(2026, month, 15, 12);
      assert.strictEqual(isOffSeasonAt(lat, date), isOffSeason(lat, date), `lat ${lat}, month ${month + 1}`);
    }
  }
});

test("isOffSeasonAt: a missing latitude counts as in season, so the failure is counted", () => {
  const november = new Date(2026, 10, 20, 12);
  for (const lat of [undefined, null, NaN, "37.2"]) assert.strictEqual(isOffSeasonAt(lat, november), false);
  assert.strictEqual(isOffSeasonAt(-32.83, november), true, "Portillo in November");
  assert.strictEqual(isOffSeasonAt(37.23, november), false, "China Peak in November");
});

// Was "…leaves the counter and the switches alone" for every row. A healthy
// row (counter 0) now gets the not-counted mark, so a stream that is dark at
// an off-season resort stops reading as live; every other row is written
// exactly as before.
test("countFailure: false never moves the switches; rows with counted failures, disabled rows and marked rows get the timestamp only", () => {
  for (const state of [
    cam({ consecutive_failures: 1 }),
    cam({ consecutive_failures: 2 }),
    cam({ consecutive_failures: UNCOUNTED_FAILURE }),
    cam({ is_active: false, auto_disabled: true, consecutive_failures: 3 }),
    cam({ is_active: false, auto_disabled: true, consecutive_failures: 0 }),
    // A hand-edited row with both flags set is treated as auto-disabled: frozen.
    cam({ is_active: true, auto_disabled: true, consecutive_failures: 0 }),
    cam({ is_active: false }),
    cam({ is_active: false, consecutive_failures: 9 }),
  ]) {
    const { body, transition } = computeCamUpdate(state, false, { countFailure: false });
    assert.deepStrictEqual(Object.keys(body), ["last_checked_at"], JSON.stringify(state));
    assert.strictEqual(transition, null);
  }
});

test("countFailure: false marks a healthy row as failed-but-not-counted, and touches nothing else", () => {
  assert.strictEqual(UNCOUNTED_FAILURE, -1);
  for (const state of [cam(), cam({ consecutive_failures: null }), cam({ consecutive_failures: undefined })]) {
    const { body, transition } = computeCamUpdate(state, false, { countFailure: false });
    assert.deepStrictEqual(Object.keys(body).sort(), ["consecutive_failures", "last_checked_at"]);
    assert.strictEqual(body.consecutive_failures, UNCOUNTED_FAILURE);
    assert.strictEqual(transition, null);
  }
});

test("a manually disabled row is never written beyond its timestamp, whatever the probe says", () => {
  for (const failures of [0, 1, 2, 3, 9, UNCOUNTED_FAILURE, null]) {
    const manual = cam({ is_active: false, auto_disabled: false, consecutive_failures: failures });
    for (const [alive, countFailure] of [[true, true], [true, false], [false, true], [false, false]]) {
      const { body, transition } = computeCamUpdate(manual, alive, { countFailure });
      assert.deepStrictEqual(Object.keys(body), ["last_checked_at"], `failures ${failures}, alive ${alive}, counted ${countFailure}`);
      assert.strictEqual(transition, null);
    }
  }
});

// The row the script reads back next run: the stored columns with the PATCH body applied.
const applyBody = (row, body) => ({
  ...row,
  ...("consecutive_failures" in body ? { consecutive_failures: body.consecutive_failures } : {}),
  ...("is_active" in body ? { is_active: body.is_active } : {}),
  ...("auto_disabled" in body ? { auto_disabled: body.auto_disabled } : {}),
});
const OK = [true, {}];
const COUNTED = [false, { countFailure: true }];
const UNCOUNTED = [false, { countFailure: false }];

test("an off-season dark stream reads as failed, is never disabled, and a healthy probe clears it", () => {
  let row = cam();
  const seen = [];
  for (let day = 0; day < 200; day++) {
    const { body, transition } = computeCamUpdate(row, ...UNCOUNTED);
    assert.strictEqual(transition, null, `day ${day}`);
    row = applyBody(row, body);
    seen.push(row.consecutive_failures);
    assert.strictEqual(row.is_active, true);
    assert.strictEqual(row.auto_disabled, false);
  }
  assert.deepStrictEqual([...new Set(seen)], [UNCOUNTED_FAILURE], "held at the mark, never advanced");
  const back = computeCamUpdate(row, ...OK);
  assert.strictEqual(back.body.consecutive_failures, 0);
  assert.strictEqual(back.transition, null);
});

test("the mark never shortens the road to auto-disable: three counted failures after it, as from a healthy row", () => {
  // Season starts (or the failure turns into one that counts in any season)
  // while the row carries the mark: the count starts at 1, not at 2.
  let row = applyBody(cam(), computeCamUpdate(cam(), ...UNCOUNTED).body);
  assert.strictEqual(row.consecutive_failures, UNCOUNTED_FAILURE);
  const steps = [];
  for (let i = 0; i < DISABLE_THRESHOLD; i++) {
    const { body, transition } = computeCamUpdate(row, ...COUNTED);
    row = applyBody(row, body);
    steps.push([row.consecutive_failures, transition]);
  }
  assert.deepStrictEqual(steps, [[1, null], [2, null], [3, "disabled"]]);
  // Uncounted failures between counted ones neither add to the count nor reset it.
  row = cam();
  const mixed = [];
  for (const event of [COUNTED, UNCOUNTED, COUNTED, UNCOUNTED, UNCOUNTED, COUNTED]) {
    const { body, transition } = computeCamUpdate(row, ...event);
    row = applyBody(row, body);
    mixed.push([row.consecutive_failures, transition]);
  }
  assert.deepStrictEqual(mixed, [[1, null], [1, null], [2, null], [2, null], [2, null], [3, "disabled"]]);
});

// The transition function as it was before the mark existed (origin/main
// e62e250, scripts/cam-health-check.mjs), kept here as the reference the new
// one is held to.
function legacyComputeCamUpdate(c, isAlive, { countFailure = true } = {}) {
  const body = {};
  if (!isAlive && !countFailure) return { body, transition: null };
  const manuallyDisabled = !c.is_active && !c.auto_disabled;
  if (isAlive) {
    body.consecutive_failures = 0;
    if (manuallyDisabled) return { body: {}, transition: null };
    if (c.auto_disabled) {
      body.is_active = true;
      body.auto_disabled = false;
      return { body, transition: "recovered" };
    }
    return { body, transition: null };
  }
  if (manuallyDisabled) return { body: {}, transition: null };
  if (c.auto_disabled) return { body, transition: null };
  const failures = (c.consecutive_failures ?? 0) + 1;
  body.consecutive_failures = failures;
  if (c.is_active && failures >= DISABLE_THRESHOLD) {
    body.is_active = false;
    body.auto_disabled = true;
    return { body, transition: "disabled" };
  }
  return { body, transition: null };
}

test("every sequence of probes disables and recovers a cam on exactly the run it did before the mark existed", () => {
  const EVENTS = [OK, COUNTED, UNCOUNTED];
  const STARTS = [
    cam(),
    cam({ consecutive_failures: 1 }),
    cam({ consecutive_failures: 2 }),
    cam({ is_active: false, auto_disabled: true, consecutive_failures: 3 }),
    cam({ is_active: false, auto_disabled: false }),
    cam({ is_active: false, auto_disabled: false, consecutive_failures: 2 }),
  ];
  const LENGTH = 8;
  let sequences = 0;
  let marked = 0;
  for (const start of STARTS) {
    for (let code = 0; code < EVENTS.length ** LENGTH; code++) {
      let now = { ...start };
      let then = { ...start };
      let n = code;
      for (let step = 0; step < LENGTH; step++) {
        const event = EVENTS[n % EVENTS.length];
        n = Math.floor(n / EVENTS.length);
        const next = computeCamUpdate(now, ...event);
        const prev = legacyComputeCamUpdate(then, ...event);
        const where = `start ${JSON.stringify(start)}, sequence ${code}, step ${step}`;
        assert.ok(next.body.last_checked_at, where);
        assert.strictEqual(next.transition, prev.transition, where);
        now = applyBody(now, next.body);
        then = applyBody(then, prev.body);
        assert.strictEqual(now.is_active, then.is_active, where);
        assert.strictEqual(now.auto_disabled, then.auto_disabled, where);
        // The count of counted failures is the old counter, to the digit; the
        // only new value is the mark, and only where the old counter read 0
        // after a failed probe that did not count.
        assert.strictEqual(Math.max(now.consecutive_failures ?? 0, 0), then.consecutive_failures ?? 0, where);
        if (now.consecutive_failures < 0) {
          marked++;
          assert.strictEqual(now.consecutive_failures, UNCOUNTED_FAILURE, where);
          assert.strictEqual(then.consecutive_failures, 0, where);
          assert.strictEqual(now.is_active && !now.auto_disabled, true, where);
        }
      }
      sequences++;
    }
  }
  assert.strictEqual(sequences, STARTS.length * 3 ** LENGTH);
  assert.ok(marked > 0, "the sequences exercise the mark");
});

// ─── Writing the update ─────────────────────────────────────────────────

const response = (ok, status = ok ? 204 : 400, text = "") => ({ ok, status, text: async () => text });

test("applyCamUpdate: one write when the store accepts the body", async () => {
  const calls = [];
  const body = { last_checked_at: "2026-12-09T12:00:00.000Z", consecutive_failures: UNCOUNTED_FAILURE };
  await applyCamUpdate({ id: "c1", name: "Laguna" }, body, async (id, sent) => { calls.push([id, sent]); return response(true); });
  assert.deepStrictEqual(calls, [["c1", body]]);
});

test("applyCamUpdate: a refused mark falls back to the timestamp-only write the job made before", async () => {
  const calls = [];
  const warnings = [];
  const body = { last_checked_at: "2026-12-09T12:00:00.000Z", consecutive_failures: UNCOUNTED_FAILURE };
  await applyCamUpdate(
    { id: "c1", name: "Laguna" },
    body,
    async (id, sent) => { calls.push([id, sent]); return response(calls.length > 1, 400, 'violates check constraint "cams_failures_nonneg"'); },
    (line) => warnings.push(line),
  );
  assert.deepStrictEqual(calls, [["c1", body], ["c1", { last_checked_at: "2026-12-09T12:00:00.000Z" }]]);
  assert.strictEqual(warnings.length, 1);
  assert.match(warnings[0], /not-counted mark refused for Laguna \(400\).*recording the check only/);
  // If the timestamp-only write fails too, the run reports it like any other failed update.
  await assert.rejects(
    applyCamUpdate({ id: "c1", name: "Laguna" }, body, async () => response(false, 503, "upstream"), () => {}),
    /cam status update failed \(503\): upstream/,
  );
});

test("applyCamUpdate: a disable, a recovery or a counted failure is written once and never reshaped", async () => {
  for (const body of [
    { last_checked_at: "t", consecutive_failures: 3, is_active: false, auto_disabled: true },
    { last_checked_at: "t", consecutive_failures: 0, is_active: true, auto_disabled: false },
    { last_checked_at: "t", consecutive_failures: 1 },
    { last_checked_at: "t" },
  ]) {
    const calls = [];
    await assert.rejects(
      applyCamUpdate({ id: "c1", name: "Summit" }, body, async (id, sent) => { calls.push(sent); return response(false, 500, "boom"); }, () => assert.fail("no warning")),
      /cam status update failed \(500\): boom/,
    );
    assert.deepStrictEqual(calls, [body]);
  }
});

// ─── Brownrice stream names ─────────────────────────────────────────────

test("brownriceSnapshotUrl: player, regional hosts, stored snapshot URLs and longer player paths", () => {
  assert.strictEqual(brownriceSnapshotUrl("https://player.brownrice.com/embed/vailch21"), "https://player.brownrice.com/snapshot/vailch21");
  assert.strictEqual(brownriceSnapshotUrl("https://live4.brownrice.com/embed/homewood5"), "https://player.brownrice.com/snapshot/homewood5");
  assert.strictEqual(brownriceSnapshotUrl("https://live2.brownrice.com/embed/wolfcreektreasure&em=1"), "https://player.brownrice.com/snapshot/wolfcreektreasure");
  assert.strictEqual(brownriceSnapshotUrl("https://player.brownrice.com/embed/windhammountainclub/timelapse/24hr"), "https://player.brownrice.com/snapshot/windhammountainclub");
  assert.strictEqual(brownriceSnapshotUrl("https://player.brownrice.com/snapshot/santafe"), "https://player.brownrice.com/snapshot/santafe");
});

test("brownriceSnapshotUrl: everything that is not a Brownrice player is null", () => {
  for (const url of [
    null,
    undefined,
    "",
    42,
    "not a url",
    "http://live1.brownrice.com/embed/afbasearea",
    "https://tsvweather.brownrice.com/embed/poco",
    "https://tsvweather.brownrice.com/poco-webcam.php",
    "https://live1.brownrice.com.evil.example/embed/afbasearea",
    "https://player.brownrice.com.evil.example/embed/vailch21",
    "https://evilplayer.brownrice.com/embed/vailch21",
    "https://live1234.brownrice.com/embed/x",
    "https://player.brownrice.com/",
    "https://player.brownrice.com/embed/",
    "https://player.brownrice.com/other/vailch21",
    "https://player.brownrice.com/embed/bad%20name",
    "https://g1.ipcamlive.com/player/player.php?alias=abc123",
  ]) {
    assert.strictEqual(brownriceSnapshotUrl(url), null, String(url));
  }
});

test("brownriceSnapshotUrl is the still lib/cam-preview shows for the same cam", () => {
  for (const url of [
    "https://player.brownrice.com/embed/vailch21",
    "https://live3.brownrice.com/embed/mtrose1",
    "https://live4.brownrice.com/embed/homewood5",
    "https://live2.brownrice.com/embed/wolfcreektreasure&em=1",
    "https://player.brownrice.com/embed/windhammountainclub/timelapse/24hr",
    "https://player.brownrice.com/snapshot/santafe",
    "https://tsvweather.brownrice.com/embed/poco",
    "https://tsvweather.brownrice.com/poco-webcam.php",
    "https://live1.brownrice.com.evil.example/embed/afbasearea",
    "http://live1.brownrice.com/embed/afbasearea",
    "https://player.brownrice.com/embed/bad%20name",
    "https://g1.ipcamlive.com/player/player.php?alias=abc123",
    "https://relay.ozolio.com/pub.api?cmd=embed&oid=EMB_X",
    "not a url",
  ]) {
    const still = providerStill({ embed_type: "iframe", embed_url: url, youtube_id: null })?.src ?? null;
    const expected = still?.startsWith("https://player.brownrice.com/snapshot/") ? still : null;
    assert.strictEqual(brownriceSnapshotUrl(url), expected, url);
  }
});

// The answer for a stream name that does not exist, as served on 2026-12-09
// for /snapshot/homewood5 (362 bytes, 200 text/html; the same for a made-up name).
const BROWNRICE_INVALID_BODY = new TextEncoder().encode(
  "\n        <html>\n            <head>\n\n                <title>Web camera live video by Brownrice Internet</title>\n                <style>\n                ::-webkit-scrollbar {\n                    display: none;\n                }\n                </style>\n            </head>\n            <body>\n                Invalid webcam name.\n            </body>\n        </html>",
);
const jpegBody = (tail = "") => Uint8Array.from([...JPEG, ...new TextEncoder().encode(tail)]);

test("brownriceVerdict: the provider's own \"Invalid webcam name\" page is the one failing answer", () => {
  assert.strictEqual(BROWNRICE_INVALID_BODY.length, 362);
  assert.strictEqual(brownriceVerdict({ ok: true, contentType: "text/html; charset=UTF-8", body: BROWNRICE_INVALID_BODY }), "invalid_name");
  // The same bytes are not a picture to the image rule either.
  assert.strictEqual(imageVerdict({ ok: true, contentType: "text/html; charset=UTF-8", head: BROWNRICE_INVALID_BODY.subarray(0, 16) }).kind, "not_image");
  // A wrong content type does not hide it.
  assert.strictEqual(brownriceVerdict({ ok: true, contentType: "image/jpeg", body: BROWNRICE_INVALID_BODY }), "invalid_name");
  assert.strictEqual(brownriceVerdict({ ok: true, body: BROWNRICE_INVALID_BODY }), "invalid_name");
  assert.strictEqual(BROWNRICE_INVALID_NAME, "brownrice: invalid webcam name");
});

test("brownriceVerdict: a picture, an error status or any other page is unknown, never a failure", () => {
  const page = (text) => new TextEncoder().encode(text);
  for (const [label, answer] of [
    ["a snapshot", { ok: true, contentType: "image/jpeg", body: jpegBody() }],
    ["a snapshot with a generic type", { ok: true, contentType: "application/octet-stream", body: jpegBody() }],
    ["a picture that happens to contain the words", { ok: true, contentType: "image/jpeg", body: jpegBody("Invalid webcam name.") }],
    ["a block page", { ok: true, contentType: "text/html", body: page("<html><body>Checking your browser before accessing player.brownrice.com</body></html>") }],
    ["a maintenance page", { ok: true, contentType: "text/html", body: page("<html><body>Down for maintenance</body></html>") }],
    ["a JSON error", { ok: true, contentType: "application/json", body: page('{"error":"rate limited"}') }],
    ["the words under an error status", { ok: false, contentType: "text/html", body: BROWNRICE_INVALID_BODY }],
    ["an empty body", { ok: true, contentType: "text/html", body: new Uint8Array(0) }],
    ["no body", { ok: true, contentType: "text/html", body: null }],
    ["nothing", { ok: true }],
  ]) {
    assert.strictEqual(brownriceVerdict(answer), "unknown", label);
  }
});

test("a Brownrice invalid-name result follows the off-season rule of a dark stream", () => {
  const check = { ok: false, status: 200, error: BROWNRICE_INVALID_NAME, retryable: false, noStream: true };
  const december = new Date(2026, 11, 9);
  assert.strictEqual(countsTowardDisable(check, 39.09, december), true, "Homewood in December counts");
  assert.strictEqual(countsTowardDisable(check, -32.83, december), false, "an Andes resort in December does not");
});

test("countFailure: false does not change what a healthy check does", () => {
  const { body, transition } = computeCamUpdate(cam({ is_active: false, auto_disabled: true, consecutive_failures: 3 }), true, { countFailure: false });
  assert.strictEqual(transition, "recovered");
  assert.strictEqual(body.is_active, true);
  assert.strictEqual(body.consecutive_failures, 0);
});

// ─── YouTube liveness ───────────────────────────────────────────────────
// Fixtures are the relevant slices of real watch pages fetched 2026-11-20
// (ids in the comments), trimmed to the fields the parser reads.

const YT = {
  // awxz_oIlJE0 — Mammoth "Summit", broadcasting
  live: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK","playableInEmbed":true,"liveStreamability":{"liveStreamabilityRenderer":{"videoId":"awxz_oIlJE0","broadcastId":"3","pollDelayMs":"15000"}}},"videoDetails":{"videoId":"awxz_oIlJE0","isLiveContent":true,"isLive":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"2026-11-13T15:02:11+00:00"}}}};',
  // UpfvBbw6kSY — Mammoth "Main Lodge", ended 2026-03-09
  ended: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"UNPLAYABLE","reason":"This live stream recording is not available.","errorScreen":{"playerInterstitialRenderer":{"content":{"interstitialViewModel":{"title":{"content":"Video unavailable"}}}}},"playableInEmbed":true},"videoDetails":{"videoId":"UpfvBbw6kSY","isLiveContent":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2026-02-27T16:40:00+00:00","endTimestamp":"2026-03-09T18:11:25+00:00"}}}};',
  // Ljumxb0U2b0 — Nordic Valley, a finished stream left up as a playable recording
  recording: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK","playableInEmbed":true,"miniplayer":{"miniplayerRenderer":{"playbackMode":"PLAYBACK_MODE_ALLOW"}}},"videoDetails":{"videoId":"Ljumxb0U2b0","isLiveContent":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":false,"endTimestamp":"2026-10-20T23:01:00+00:00"}}}};',
  // C_QzeJSA-uw — Dodge Ridge "Base Area", removed by the uploader
  removed: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"ERROR","reason":"Video unavailable","errorScreen":{"playerInterstitialRenderer":{"content":{"interstitialViewModel":{"title":{"content":"Video unavailable"},"description":{"content":"This video has been removed by the uploader"}}}}}}};',
  // kchqCAOHweY — Nakiska, made private
  private: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Private video","messages":["This is a private video. Please sign in to verify that you may see it."]}};',
};

test("youtubeLiveness: a broadcasting, embeddable stream is live", () => {
  assert.deepStrictEqual(youtubeLiveness(YT.live), { verdict: "live", reason: null });
});

test("youtubeLiveness: an ended stream is dead, whether YouTube calls it unplayable or leaves the recording up", () => {
  assert.deepStrictEqual(youtubeLiveness(YT.ended), { verdict: "dead", reason: YOUTUBE_ENDED });
  assert.deepStrictEqual(youtubeLiveness(YT.recording), { verdict: "dead", reason: YOUTUBE_ENDED });
  const offline = '{"playabilityStatus":{"status":"LIVE_STREAM_OFFLINE","reason":"This live event will begin in a few moments."}}';
  assert.deepStrictEqual(youtubeLiveness(offline), { verdict: "dead", reason: YOUTUBE_ENDED });
});

test("youtubeLiveness: removed and private videos carry their own reasons", () => {
  assert.deepStrictEqual(youtubeLiveness(YT.removed), { verdict: "dead", reason: YOUTUBE_UNAVAILABLE });
  assert.deepStrictEqual(youtubeLiveness(YT.private), { verdict: "dead", reason: YOUTUBE_LOGIN_REQUIRED });
  const unplayableUpload = '{"playabilityStatus":{"status":"UNPLAYABLE","reason":"Video unavailable in your country"},"videoDetails":{"isLiveContent":false}}';
  assert.deepStrictEqual(youtubeLiveness(unplayableUpload), { verdict: "dead", reason: YOUTUBE_UNAVAILABLE });
});

test("youtubeLiveness: live but blocked from embedding is dead for a site that only embeds", () => {
  const html = YT.live.replace('"playableInEmbed":true', '"playableInEmbed":false');
  assert.deepStrictEqual(youtubeLiveness(html), { verdict: "dead", reason: YOUTUBE_NOT_EMBEDDABLE });
});

test("youtubeLiveness: a plain upload is not a webcam", () => {
  const upload = '{"playabilityStatus":{"status":"OK","playableInEmbed":true},"videoDetails":{"videoId":"abcdefghijk","isLiveContent":false}}';
  assert.deepStrictEqual(youtubeLiveness(upload), { verdict: "dead", reason: YOUTUBE_NOT_LIVE });
});

test("youtubeLiveness: anything it cannot read is unknown, never a failure", () => {
  const botWall = '{"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm you’re not a bot"}}';
  const botWallAscii = '{"playabilityStatus":{"status":"UNPLAYABLE","reason":"Sign in to confirm you\'re not a bot"}}';
  const noLiveFields = '{"playabilityStatus":{"status":"OK","playableInEmbed":true}}';
  const newStatus = '{"playabilityStatus":{"status":"SOMETHING_NEW"}}';
  for (const html of [botWall, botWallAscii, noLiveFields, newStatus, "<html>Before you continue to YouTube</html>", "", null, undefined, 42]) {
    assert.deepStrictEqual(youtubeLiveness(html), { verdict: "unknown", reason: null }, String(html).slice(0, 60));
  }
});

test("the YouTube reason strings are stable (the run log and the daily report key on them)", () => {
  assert.strictEqual(YOUTUBE_ENDED, "youtube: stream ended");
  assert.strictEqual(YOUTUBE_UNAVAILABLE, "youtube: unavailable");
  assert.strictEqual(YOUTUBE_LOGIN_REQUIRED, "youtube: login required");
  assert.strictEqual(YOUTUBE_NOT_EMBEDDABLE, "youtube: not embeddable");
});

// ─── camstreamer ────────────────────────────────────────────────────────

test("isCamstreamerUrl: embed and live pages on camstreamer.com only", () => {
  assert.ok(isCamstreamerUrl("https://camstreamer.com/embed/qNANAbY1LFNjIC2aSgnh9Rh688XN31WQnGM1PmyD"));
  assert.ok(isCamstreamerUrl("https://camstreamer.com/embed/4caf8cbab6999c9/S-16675"));
  assert.ok(isCamstreamerUrl("https://camstreamer.com/live/stream/1865"));
  for (const url of ["https://camstreamer.com/", "https://camstreamer.com.evil.example/embed/x", "https://www.youtube.com/embed/awxz_oIlJE0", "not a url", "", null]) {
    assert.strictEqual(isCamstreamerUrl(url), false, String(url));
  }
});

test("youtubeIdFromEmbedPage: prefers the URL the request ended on, then the body", () => {
  assert.strictEqual(youtubeIdFromEmbedPage("https://www.youtube.com/embed/RjXOWYVMqA0?autoplay=1&mute=1", "<html></html>"), "RjXOWYVMqA0");
  assert.strictEqual(youtubeIdFromEmbedPage("https://www.youtube-nocookie.com/embed/cuMEPeePwjY", ""), "cuMEPeePwjY");
  const wrapped = '<iframe src="https://www.youtube.com/embed/DMVtrxOK-JM?rel=0" allowfullscreen></iframe>';
  assert.strictEqual(youtubeIdFromEmbedPage("https://camstreamer.com/embed/T2Fr", wrapped), "DMVtrxOK-JM");
  assert.strictEqual(youtubeIdFromEmbedPage("https://camstreamer.com/embed/x", '<a href="https://www.youtube.com/watch?v=QDGBc2xzH1w">'), "QDGBc2xzH1w");
  assert.strictEqual(youtubeIdFromEmbedPage("https://camstreamer.com/embed/x", '{"videoId":"Tu2d8gii-tE"}'), "Tu2d8gii-tE");
});

test("youtubeIdFromEmbedPage: no id is null (channel live_stream embeds, other players, junk)", () => {
  assert.strictEqual(youtubeIdFromEmbedPage("https://www.youtube.com/embed/live_stream?channel=UC8PLnOk6bqpOBUpIjgGGPhQ", ""), null);
  assert.strictEqual(youtubeIdFromEmbedPage("https://camstreamer.com/embed/x", "<video src=stream.m3u8>"), null);
  assert.strictEqual(youtubeIdFromEmbedPage(null, null), null);
});

// ─── Image cams ─────────────────────────────────────────────────────────

const JPEG = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46]);
const PNG = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GIF = Uint8Array.from([0x47, 0x49, 0x46, 0x38, 0x39, 0x61]);
const WEBP = Uint8Array.from([0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const HTML = new TextEncoder().encode("<!DOCTYPE html><html>");
const NOW = new Date("2026-11-20T16:00:00Z");
const img = (over = {}) => ({ ok: true, status: 200, contentType: "image/jpeg", lastModified: null, head: JPEG, now: NOW, ...over });

test("sniffImage: JPEG, PNG, GIF and WebP by their first bytes; everything else is null", () => {
  assert.strictEqual(sniffImage(JPEG), "jpeg");
  assert.strictEqual(sniffImage(PNG), "png");
  assert.strictEqual(sniffImage(GIF), "gif");
  assert.strictEqual(sniffImage(WEBP), "webp");
  assert.strictEqual(sniffImage(HTML), null);
  assert.strictEqual(sniffImage(new Uint8Array(0)), null);
  assert.strictEqual(sniffImage(null), null);
});

test("imageVerdict: a fresh picture is healthy, with or without a Last-Modified header", () => {
  assert.deepStrictEqual(imageVerdict(img()), { ok: true });
  assert.deepStrictEqual(imageVerdict(img({ lastModified: "Fri, 20 Nov 2026 15:31:04 GMT" })), { ok: true, ageDays: 0 });
  assert.strictEqual(imageVerdict(img({ lastModified: "not a date" })).ok, true);
  // A clock that runs ahead (Winter Park's Town cam sends times 6 h fast) is not stale.
  assert.deepStrictEqual(imageVerdict(img({ lastModified: "Fri, 20 Nov 2026 22:00:00 GMT" })), { ok: true, ageDays: 0 });
});

test("imageVerdict: a frame older than the threshold fails with its age (A-Basin Summit, frozen since Oct 27)", () => {
  const v = imageVerdict(img({ lastModified: "Tue, 27 Oct 2026 22:10:02 GMT" }));
  assert.strictEqual(v.ok, false);
  assert.strictEqual(v.kind, "stale");
  assert.strictEqual(v.ageDays, 23);
  assert.strictEqual(v.error, "image: frame 23 days old");
});

test("imageVerdict: the threshold is exclusive — exactly IMAGE_STALE_DAYS old still passes", () => {
  assert.strictEqual(IMAGE_STALE_DAYS, 5);
  const at = (days, hours = 0) => new Date(NOW.getTime() - days * 86_400_000 - hours * 3_600_000).toUTCString();
  assert.strictEqual(imageVerdict(img({ lastModified: at(5, 23) })).ok, true);
  assert.strictEqual(imageVerdict(img({ lastModified: at(6) })).ok, false);
});

test("imageVerdict: 200 text/html is not an image, however long the page (Loveland, three rows)", () => {
  const v = imageVerdict(img({ contentType: "text/html; charset=UTF-8", head: HTML }));
  assert.deepStrictEqual(v, { ok: false, kind: "not_image", error: "image: not an image (text/html)" });
  // …and an HTML page mislabelled as a picture does not pass either.
  assert.strictEqual(imageVerdict(img({ contentType: "image/jpeg", head: HTML })).kind, "not_image");
  assert.strictEqual(imageVerdict(img({ contentType: "", head: HTML })).error, "image: not an image (no content type)");
});

test("imageVerdict: real image bytes pass under a generic content type; an image/* type passes without known magic", () => {
  assert.strictEqual(imageVerdict(img({ contentType: "application/octet-stream" })).ok, true);
  assert.strictEqual(imageVerdict(img({ contentType: "binary/octet-stream", head: PNG })).ok, true);
  const avif = Uint8Array.from([0x00, 0x00, 0x00, 0x1c, 0x66, 0x74, 0x79, 0x70, 0x61, 0x76, 0x69, 0x66]);
  assert.strictEqual(imageVerdict(img({ contentType: "image/avif", head: avif })).ok, true);
});

test("imageVerdict: an HTTP failure stays an HTTP failure (no rule-specific reason)", () => {
  assert.deepStrictEqual(imageVerdict(img({ ok: false, status: 404, contentType: "text/html", head: HTML })), { ok: false });
});

// ─── What counts toward auto-disable ────────────────────────────────────

test("countsTowardDisable: seasonal darkness is not counted off-season; a dead YouTube id always is", () => {
  const nov = new Date(2026, 10, 20);
  const andes = -33.35; // off-season in November
  const sierra = 37.63; // in season
  const stale = { ok: false, staleImage: true };
  const noStream = { ok: false, noStream: true };
  const ytDead = { ok: false, youtubeDead: true };
  const notImage = { ok: false, notImage: true };
  const http404 = { ok: false, status: 404 };
  assert.strictEqual(countsTowardDisable(stale, andes, nov), false);
  assert.strictEqual(countsTowardDisable(noStream, andes, nov), false);
  assert.strictEqual(countsTowardDisable(stale, sierra, nov), true);
  assert.strictEqual(countsTowardDisable(noStream, sierra, nov), true);
  for (const check of [ytDead, notImage, http404]) {
    assert.strictEqual(countsTowardDisable(check, andes, nov), true);
    assert.strictEqual(countsTowardDisable(check, sierra, nov), true);
  }
  // No latitude → in season → counted.
  assert.strictEqual(countsTowardDisable(stale, undefined, nov), true);
});

test("recovery and manual switches are unchanged by the new rules", () => {
  // An auto-disabled row whose probe turns healthy comes back…
  const recovered = computeCamUpdate(cam({ is_active: false, auto_disabled: true, consecutive_failures: 3 }), true);
  assert.strictEqual(recovered.transition, "recovered");
  assert.strictEqual(recovered.body.is_active, true);
  // …and a manually disabled row is never written beyond its timestamp, healthy or not.
  for (const alive of [true, false]) {
    const manual = computeCamUpdate(cam({ is_active: false, auto_disabled: false }), alive);
    assert.deepStrictEqual(Object.keys(manual.body), ["last_checked_at"]);
    assert.strictEqual(manual.transition, null);
  }
});

// ─── cam read is paged (2026-11-21: 1,000 of 1,044 cams were read) ──────

test("fetchAllPaged reads every cam past PostgREST's 1,000-row cap", async () => {
  const all = Array.from({ length: 1044 }, (_, i) => ({ id: i }));
  const calls = [];
  const rows = await fetchAllPaged(async (offset, limit) => {
    calls.push([offset, limit]);
    return all.slice(offset, offset + Math.min(limit, 1000));
  });
  assert.strictEqual(CAMS_PAGE_SIZE, 1000);
  assert.strictEqual(rows.length, 1044);
  assert.strictEqual(rows[1043].id, 1043);
  assert.deepStrictEqual(calls, [[0, 1000], [1000, 1000]]);
});

test("fetchAllPaged stops after one short page and rejects a non-array page", async () => {
  let n = 0;
  const rows = await fetchAllPaged(async () => { n++; return [{ id: 1 }]; });
  assert.strictEqual(rows.length, 1);
  assert.strictEqual(n, 1);
  await assert.rejects(fetchAllPaged(async () => ({ message: "error" })), /not an array/);
  await assert.rejects(fetchAllPaged(async (o, l) => Array.from({ length: l }, () => ({})), 5, 2), /more than 2 pages/);
});
