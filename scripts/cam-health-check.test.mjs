import { test } from "node:test";
import assert from "node:assert";
import { readFileSync } from "node:fs";
import {
  CAMS_PAGE_SIZE,
  fetchAllPaged,
  computeCamUpdate,
  computeProbePatch,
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
  brownriceSnapshotUrl,
  brownriceVerdict,
  BROWNRICE_INVALID_NAME,
  createBigWhiteLoader,
  checkCamOnce,
  probeDelayMs,
  youtubeStreamEnd,
  PUBLISHED_STREAM_HOURS,
  OPEN_GRACE_MINUTES,
  END_TOLERANCE_MINUTES,
  camstreamerEmbedId,
  publishedHoursFor,
  zonedParts,
  zonedWallTimeToUtc,
  isKnownOffHoursEnd,
} from "./cam-health-check.mjs";
import { BIG_WHITE_PAGE } from "../lib/big-white.mjs";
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

// An off-season dark stream is recorded and left alone: the timestamp, and
// nothing else, whatever the row holds (docs/runbook.md "Cam health check").
test("countFailure: false records the check and leaves the counter and the switches alone", () => {
  for (const state of [
    cam(),
    cam({ consecutive_failures: null }),
    cam({ consecutive_failures: undefined }),
    cam({ consecutive_failures: 1 }),
    cam({ consecutive_failures: 2 }),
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

test("a manually disabled row is never written beyond its timestamp, whatever the probe says", () => {
  for (const failures of [0, 1, 2, 3, 9, null]) {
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

test("an off-season dark stream never changes its row: counter, switches, for as long as it stays dark", () => {
  for (const start of [cam(), cam({ consecutive_failures: 2 })]) {
    let row = { ...start };
    for (let day = 0; day < 200; day++) {
      const { body, transition } = computeCamUpdate(row, ...UNCOUNTED);
      assert.strictEqual(transition, null, `day ${day}`);
      assert.deepStrictEqual(Object.keys(body), ["last_checked_at"], `day ${day}`);
      row = applyBody(row, body);
    }
    assert.deepStrictEqual(row, start);
  }
});

test("uncounted failures between counted ones neither add to the count nor reset it", () => {
  let row = cam();
  const steps = [];
  for (const event of [COUNTED, UNCOUNTED, COUNTED, UNCOUNTED, UNCOUNTED, COUNTED]) {
    const { body, transition } = computeCamUpdate(row, ...event);
    row = applyBody(row, body);
    steps.push([row.consecutive_failures, transition]);
  }
  assert.deepStrictEqual(steps, [[1, null], [1, null], [2, null], [2, null], [2, null], [3, "disabled"]]);
});

// computeCamUpdate as it stood before the audit work touched this script:
// `git show origin/main:scripts/cam-health-check.mjs` (e62e250), copied
// verbatim with only the name changed. This job PATCHes production rows, so
// the function is held to that text: same PATCH body and same transition for
// every row and every probe result. The Brownrice probe added beside it
// changes which result a Brownrice cam gets, never what a result does to a
// row.
function originMainComputeCamUpdate(cam, isAlive, { countFailure = true } = {}) {
  const body = { last_checked_at: new Date().toISOString() };
  if (!isAlive && !countFailure) return { body, transition: null };
  const manuallyDisabled = !cam.is_active && !cam.auto_disabled;
  if (isAlive) {
    body.consecutive_failures = 0;
    if (manuallyDisabled) return { body: { last_checked_at: body.last_checked_at }, transition: null };
    if (cam.auto_disabled) {
      body.is_active = true;
      body.auto_disabled = false;
      return { body, transition: "recovered" };
    }
    return { body, transition: null };
  }
  if (manuallyDisabled) return { body: { last_checked_at: body.last_checked_at }, transition: null };
  // Once auto-disabled, freeze the counter: it should read "how many
  // failures tripped the disable", not "how many days it has been dead".
  if (cam.auto_disabled) return { body, transition: null };
  const failures = (cam.consecutive_failures ?? 0) + 1;
  body.consecutive_failures = failures;
  if (cam.is_active && failures >= DISABLE_THRESHOLD) {
    body.is_active = false;
    body.auto_disabled = true;
    return { body, transition: "disabled" };
  }
  return { body, transition: null };
}

/** A PATCH body without its timestamp, which differs run to run by design. */
const withoutTimestamp = ({ last_checked_at, ...rest }) => {
  assert.match(last_checked_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  return rest;
};

test("computeCamUpdate equals the origin/main transition function for every row and every probe result", () => {
  // Every value each column can hold, plus ones it never should (-1, null, a
  // count past the threshold): the two functions agree on those too.
  const FAILURES = [undefined, null, -1, 0, 1, 2, 3, 4, 9];
  const OPTIONS = [undefined, {}, { countFailure: true }, { countFailure: false }];
  let compared = 0;
  for (const is_active of [true, false]) {
    for (const auto_disabled of [true, false]) {
      for (const consecutive_failures of FAILURES) {
        for (const alive of [true, false]) {
          for (const options of OPTIONS) {
            const row = { id: "c1", is_active, auto_disabled, consecutive_failures };
            const where = `${JSON.stringify(row)} consecutive_failures=${String(consecutive_failures)} alive=${alive} options=${JSON.stringify(options)}`;
            const now = options === undefined ? computeCamUpdate(row, alive) : computeCamUpdate(row, alive, options);
            const then = options === undefined ? originMainComputeCamUpdate(row, alive) : originMainComputeCamUpdate(row, alive, options);
            assert.strictEqual(now.transition, then.transition, where);
            assert.deepStrictEqual(Object.keys(now.body), Object.keys(then.body), where);
            assert.deepStrictEqual(withoutTimestamp(now.body), withoutTimestamp(then.body), where);
            // The script never writes a count below zero for a row that does not already hold one.
            if (!(consecutive_failures < 0) && "consecutive_failures" in now.body) assert.ok(now.body.consecutive_failures >= 0, where);
            compared++;
          }
        }
      }
    }
  }
  assert.strictEqual(compared, 2 * 2 * FAILURES.length * 2 * OPTIONS.length);
});

test("every sequence of probes leaves the row exactly as origin/main left it: switches, transition and the counter itself", () => {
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
  for (const start of STARTS) {
    for (let code = 0; code < EVENTS.length ** LENGTH; code++) {
      let now = { ...start };
      let then = { ...start };
      let n = code;
      for (let step = 0; step < LENGTH; step++) {
        const event = EVENTS[n % EVENTS.length];
        n = Math.floor(n / EVENTS.length);
        const next = computeCamUpdate(now, ...event);
        const prev = originMainComputeCamUpdate(then, ...event);
        const where = `start ${JSON.stringify(start)}, sequence ${code}, step ${step}`;
        assert.strictEqual(next.transition, prev.transition, where);
        assert.deepStrictEqual(withoutTimestamp(next.body), withoutTimestamp(prev.body), where);
        now = applyBody(now, next.body);
        then = applyBody(then, prev.body);
        // The whole row, counter included: 0 after a healthy check or an
        // uncounted failure on a healthy row, 1..3 counted failures, never less.
        assert.deepStrictEqual(now, then, where);
        assert.ok(now.consecutive_failures >= 0 && now.consecutive_failures <= DISABLE_THRESHOLD, where);
      }
      sequences++;
    }
  }
  assert.strictEqual(sequences, STARTS.length * 3 ** LENGTH);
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

test("known false-positive Brownrice frames require a playable playlist to clear an outage", async () => {
  for (const id of ["apache", "mtrosesummit", "couloir"]) {
    const embed = "https://player.brownrice.com/embed/" + id;
    const cam = { embed_type: "iframe", embed_url: embed, is_active: true, auto_disabled: false, consecutive_failures: 0 };
    const config = "https://live4.brownrice.com/?sn=" + id;
    const playlist = "https://streamer8.brownrice.com/" + id + "/" + id + ".stream/main_playlist.m3u8";
    const probe = (status) => checkCamOnce(cam, 1000, { fetchImpl: async url => {
      if (url === embed) return new Response('<script src="' + config + '"></script>');
      if (url === config) return new Response('camera_a1b2c3d4e5f6a1b2c3d4["playlistUrl"]="' + playlist + '";');
      if (url === playlist) {
        if (!status) throw new Error("TLS failure");
        return new Response("#EXTM3U\n#EXT-X-TARGETDURATION:5\n#EXTINF:5,\npart.ts", { status });
      }
      return new Response("still", { headers: { "content-type": "image/jpeg" } });
    } });
    const missing = await probe(404);
    assert.equal(missing.ok, false);
    assert.equal(missing.retryable, false);
    assert.equal(countsTowardDisable(missing, 38, new Date("2026-12-30")), false);
    const { body } = computeProbePatch(cam, false, { countFailure: false });
    assert.equal(body.last_probe_ok, false);
    assert.equal(body.is_active, undefined);
    assert.equal(body.consecutive_failures, undefined);
    assert.equal((await probe(0)).inconclusive, true);
    assert.equal((await probe(200)).ok, true);
  }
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

test("seasonal probe failure clears live status without changing the count or switches", () => {
  const dark = computeProbePatch(cam(), false, { countFailure: false });
  assert.deepStrictEqual(withoutTimestamp(dark.body), { last_probe_ok: false });
  assert.strictEqual(computeProbePatch(cam(), true).body.last_probe_ok, true);
  assert.deepStrictEqual(withoutTimestamp(computeProbePatch(cam({ is_active: false }), false).body), {});
});

// ─── Big White rotating image filenames ─────────────────────────────────

const BW_OLD_BF = "https://www.bigwhite.com/sites/default/files/blackforest_505.jpg";
const BW_NEW_BF = "https://www.bigwhite.com/sites/default/files/blackforest_612.jpg";
const BW_OLD_VILLAGE = "https://www.bigwhite.com/sites/default/files/village_101.jpg";
const BW_NEW_VILLAGE = "https://www.bigwhite.com/sites/default/files/village_202.jpg";
const bwHtml = (rows) => rows.map(([about, src]) => `<article class="webcam-panel" about="/mountain-conditions/webcams/${about}"><img src="${src}"></article>`).join("");
const bwCam = (embed_url) => ({ id: "bw1", name: "BW", embed_type: "image", embed_url, is_active: true, auto_disabled: false, consecutive_failures: 1 });
const staleDate = new Date(NOW.getTime() - (IMAGE_STALE_DAYS + 2) * 86_400_000).toUTCString();
const freshDate = new Date(NOW.getTime() - 3_600_000).toUTCString();

test("big-white: fetches BIG_WHITE_PAGE once per run with no redirects and probes rotated canonical JPEGs", async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, redirect: init.redirect, hasSignal: Boolean(init.signal) });
    if (url === BIG_WHITE_PAGE) return new Response(bwHtml([["black-forest", BW_NEW_BF], ["village-centre", BW_NEW_VILLAGE]]), { status: 200, headers: { "content-type": "text/html", "last-modified": freshDate } });
    return new Response(jpegBody(), { status: 200, headers: { "content-type": "image/jpeg", "last-modified": freshDate } });
  };
  const loadBigWhite = createBigWhiteLoader({ fetchImpl, timeoutMs: 2000, now: () => NOW });
  const r1 = await checkCamOnce(bwCam(BW_OLD_BF), 2000, { fetchImpl, loadBigWhite, now: () => NOW });
  const r2 = await checkCamOnce(bwCam(BW_OLD_VILLAGE), 2000, { fetchImpl, loadBigWhite, now: () => NOW });
  const other = await checkCamOnce(bwCam("https://example.com/other.jpg"), 2000, { fetchImpl, loadBigWhite, now: () => NOW });
  assert.strictEqual(r1.ok, true);
  assert.strictEqual(r2.ok, true);
  assert.strictEqual(other.ok, true);
  assert.deepStrictEqual(calls, [
    { url: BIG_WHITE_PAGE, redirect: "error", hasSignal: true },
    { url: BW_NEW_BF, redirect: "error", hasSignal: true },
    { url: BW_NEW_VILLAGE, redirect: "error", hasSignal: true },
    { url: "https://example.com/other.jpg", redirect: "follow", hasSignal: true },
  ]);
});

const BW_HTML_HEADERS = { "content-type": "text/html" };
const bwListing = (body, headers = {}, status = 200) => new Response(body, { status, headers: { ...BW_HTML_HEADERS, ...headers } });

test("big-white: enforces imageVerdict magic/Last-Modified and rejects redirects on the image probe", async () => {
  for (const [label, imageResp, expected] of [
    ["not image", () => new Response(HTML, { status: 200, headers: { "content-type": "text/html" } }), { ok: false, notImage: true, retryable: false }],
    ["stale frame", () => new Response(jpegBody(), { status: 200, headers: { "content-type": "image/jpeg", "last-modified": staleDate } }), { ok: false, staleImage: true, retryable: false }],
    ["redirect", () => new Response(null, { status: 302, headers: { location: "https://evil.example/x.jpg" } }), { ok: false, status: 302, retryable: false }],
  ]) {
    const fetchImpl = async (url) => url === BIG_WHITE_PAGE ? bwListing(bwHtml([["black-forest", BW_NEW_BF]])) : imageResp();
    const res = await checkCamOnce(bwCam(BW_OLD_BF), 2000, { fetchImpl, now: () => NOW });
    for (const [k, v] of Object.entries(expected)) assert.strictEqual(res[k], v, `${label}.${k}`);
  }
});

test("big-white: listing requires HTTP 200, HTML media type, and <= 512 KiB body", async () => {
  const validHtml = bwHtml([["black-forest", BW_NEW_BF]]);
  for (const [label, contentType] of [
    ["text/html", "text/html"],
    ["TEXT/HTML charset", "TEXT/HTML; charset=UTF-8"],
    ["xhtml", "application/xhtml+xml"],
    ["XHTML charset", "Application/XHTML+XML; charset=iso-8859-1"],
  ]) {
    const fetchImpl = async (url) => url === BIG_WHITE_PAGE
      ? new Response(validHtml, { status: 200, headers: { "content-type": contentType } })
      : new Response(jpegBody(), { status: 200, headers: { "content-type": "image/jpeg", "last-modified": freshDate } });
    const res = await checkCamOnce(bwCam(BW_OLD_BF), 2000, { fetchImpl, now: () => NOW });
    assert.strictEqual(res.ok, true, label);
  }
  const exactLimitHtml = validHtml + " ".repeat(512 * 1024 - Buffer.byteLength(validHtml, "utf8"));
  const exactRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    fetchImpl: async (url) => url === BIG_WHITE_PAGE
      ? bwListing(exactLimitHtml)
      : new Response(jpegBody(), { status: 200, headers: { "content-type": "image/jpeg", "last-modified": freshDate } }),
    now: () => NOW,
  });
  assert.strictEqual(exactRes.ok, true, "exact 512 KiB listing");
});

test("big-white: unavailable, non-200, non-HTML, redirected, oversized, stale listing or missing key is inconclusive and never counts", async () => {
  const bigStream = () => new Response(new ReadableStream({ start(c) { c.enqueue(new Uint8Array(512 * 1024 + 1)); c.close(); } }), { status: 200, headers: BW_HTML_HEADERS });
  const nonHtmlCancelled = [];
  const cases = [
    ["http 503", async () => new Response("down", { status: 503, headers: BW_HTML_HEADERS })],
    ["http 201", async () => bwListing(bwHtml([["black-forest", BW_NEW_BF]]), {}, 201)],
    ["http 204", async () => new Response(null, { status: 204, headers: BW_HTML_HEADERS })],
    ["http 206", async () => bwListing(bwHtml([["black-forest", BW_NEW_BF]]), {}, 206)],
    ["missing content-type", async () => new Response(bwHtml([["black-forest", BW_NEW_BF]]), { status: 200 })],
    ["json content-type", async () => new Response(new ReadableStream({ cancel() { nonHtmlCancelled.push("json"); } }), { status: 200, headers: { "content-type": "application/json" } })],
    ["plain content-type", async () => new Response(bwHtml([["black-forest", BW_NEW_BF]]), { status: 200, headers: { "content-type": "text/plain; charset=utf-8" } })],
    ["redirect", async () => new Response(null, { status: 302, headers: { location: "https://evil.example/" } })],
    ["oversized", async () => bigStream()],
    ["stale listing", async () => bwListing(bwHtml([["black-forest", BW_NEW_BF]]), { "last-modified": staleDate })],
    ["missing key", async () => bwListing(bwHtml([["village-centre", BW_NEW_VILLAGE]]))],
    ["network throw", async () => { throw new TypeError("fetch failed", { cause: nodeError("reset", "ECONNRESET") }); }],
  ];
  for (const [label, handler] of cases) {
    const probed = [];
    const fetchImpl = async (url) => { probed.push(url); return handler(url); };
    const res = await checkCamOnce(bwCam(BW_OLD_BF), 2000, { fetchImpl, now: () => NOW });
    assert.deepStrictEqual({ ok: res.ok, inconclusive: res.inconclusive, retryable: res.retryable, probed }, { ok: false, inconclusive: true, retryable: false, probed: [BIG_WHITE_PAGE] }, label);
    assert.strictEqual(countsTowardDisable(res, 49.72, NOW), false, `${label} in season`);
    assert.strictEqual(countsTowardDisable(res, -33.35, NOW), false, `${label} off season`);
  }
  assert.deepStrictEqual(nonHtmlCancelled, ["json"]);
  const badProbed = [];
  const bad = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    fetchImpl: async (url) => { badProbed.push(url); return new Response(jpegBody()); },
    loadBigWhite: async () => ({ ok: true, frames: { blackforest: BW_NEW_VILLAGE } }),
  });
  assert.strictEqual(bad.inconclusive, true);
  assert.deepStrictEqual(badProbed, []);
});

test("big-white: reads at most 16 image bytes across split chunks, cancels promptly, releases lock, and rejects absent stream", async () => {
  const validListing = async () => ({ ok: true, frames: { blackforest: BW_NEW_BF } });
  const splitChunks = [
    Uint8Array.from([0xff, 0xd8]),
    new Uint8Array(0),
    Uint8Array.from([0xff, 0xe0, 0x00, 0x10]),
    Uint8Array.from([0x4a, 0x46, 0x49, 0x46, 0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]),
    new Uint8Array(1024 * 1024),
  ];
  let pulls = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      controller.enqueue(splitChunks[pulls++]);
      if (pulls >= splitChunks.length) controller.close();
    },
    cancel() { cancelled = true; },
  }, new CountQueuingStrategy({ highWaterMark: 0 }));
  const okRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => new Response(stream, { status: 200, headers: { "content-type": "image/jpeg", "last-modified": freshDate } }),
    now: () => NOW,
  });
  assert.strictEqual(okRes.ok, true);
  assert.strictEqual(pulls, 4, "must stop reading as soon as 16 bytes arrive");
  assert.strictEqual(cancelled, true);
  assert.strictEqual(stream.locked, false);

  // Split HTML past byte 4 must still be caught as not_image.
  let htmlPulls = 0;
  let htmlCancelled = false;
  const htmlChunks = [new TextEncoder().encode("   \n\t"), new TextEncoder().encode("<!DOCTYPE html><html>"), new Uint8Array(1024)];
  const htmlStream = new ReadableStream({
    pull(controller) {
      controller.enqueue(htmlChunks[htmlPulls++]);
      if (htmlPulls >= htmlChunks.length) controller.close();
    },
    cancel() { htmlCancelled = true; },
  }, new CountQueuingStrategy({ highWaterMark: 0 }));
  const htmlRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => new Response(htmlStream, { status: 200, headers: { "content-type": "image/jpeg" } }),
    now: () => NOW,
  });
  assert.strictEqual(htmlRes.ok, false);
  assert.strictEqual(htmlRes.notImage, true);
  assert.strictEqual(htmlPulls, 2);
  assert.strictEqual(htmlCancelled, true);
  assert.strictEqual(htmlStream.locked, false);

  // Synthetic streams: lock is always released when cancel throws or read rejects.
  let readCancelCalls = 0;
  let readReleaseCalls = 0;
  const failingReadResp = {
    ok: true,
    status: 200,
    redirected: false,
    type: "basic",
    url: BW_NEW_BF,
    headers: new Headers({ "content-type": "image/jpeg" }),
    body: {
      getReader: () => ({
        read: async () => { throw new Error("boom"); },
        cancel: async () => { readCancelCalls++; },
        releaseLock: () => { readReleaseCalls++; },
      }),
    },
  };
  const failReadRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => failingReadResp,
    now: () => NOW,
  });
  assert.strictEqual(failReadRes.ok, false);
  assert.strictEqual(readCancelCalls, 1);
  assert.strictEqual(readReleaseCalls, 1);

  let cancelCalls = 0;
  let cancelReleaseCalls = 0;
  const throwingCancelResp = {
    ok: true,
    status: 200,
    redirected: false,
    type: "basic",
    url: BW_NEW_BF,
    headers: new Headers({ "content-type": "image/jpeg", "last-modified": freshDate }),
    body: {
      getReader: () => ({
        read: async () => ({ done: false, value: Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...new Array(20).fill(0)]) }),
        cancel: () => { cancelCalls++; throw new Error("cancel boom"); },
        releaseLock: () => { cancelReleaseCalls++; },
      }),
    },
  };
  const cancelRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => throwingCancelResp,
    now: () => NOW,
  });
  assert.strictEqual(cancelRes.ok, true);
  assert.strictEqual(cancelCalls, 1);
  assert.strictEqual(cancelReleaseCalls, 1);

  // Absent body stream must never return ok: true.
  const absentRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => new Response(null, { status: 200, headers: { "content-type": "image/jpeg", "last-modified": freshDate } }),
    now: () => NOW,
  });
  assert.strictEqual(absentRes.ok, false);
  assert.strictEqual(absentRes.retryable, false);

  // Non-ok image response cancels body without reading and preserves retryability.
  let errPulls = 0;
  let errCancelled = false;
  const errStream = new ReadableStream({
    pull() { errPulls++; },
    cancel() { errCancelled = true; },
  }, new CountQueuingStrategy({ highWaterMark: 0 }));
  const errRes = await checkCamOnce(bwCam(BW_OLD_BF), 2000, {
    loadBigWhite: validListing,
    fetchImpl: async () => new Response(errStream, { status: 503, headers: { "content-type": "image/jpeg" } }),
    now: () => NOW,
  });
  assert.strictEqual(errRes.ok, false);
  assert.strictEqual(errRes.status, 503);
  assert.strictEqual(errRes.retryable, undefined);
  assert.strictEqual(errPulls, 0);
  assert.strictEqual(errCancelled, true);
});

// ─── Published stream hours (Sunrise Park, 2026-12-15) ──────────────────
// Watch-page slices read 2026-12-15 from the Sunrise Park channel, trimmed to
// the fields the parsers read (ids in the comments). The official page says
// both cams stream 6:30 am to 6:30 pm; Arizona keeps no daylight saving time.

const SUNRISE = {
  // q2KtNxxgEuc — "Sunrise Base Live", 2026-12-14, a full day ending at the 18:30 close
  baseEndedAtClose: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK","playableInEmbed":true},"videoDetails":{"videoId":"q2KtNxxgEuc","isLiveContent":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2026-12-14T13:30:14+00:00","endTimestamp":"2026-12-15T01:30:09+00:00"}}}};',
  // wByG5PuDX1Y — "Sunrise Base Live", 2026-12-15, broadcasting (endTimestamp is the schedule)
  baseLive: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK","playableInEmbed":true},"videoDetails":{"videoId":"wByG5PuDX1Y","isLiveContent":true,"isLive":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":true,"startTimestamp":"2026-12-15T13:30:15+00:00","endTimestamp":"2026-12-16T01:30:00+00:00"}}}};',
  // PS8GeFbGbaM — "Sunrise Peak Live", 2026-12-09, stopped mid-morning; no peak stream since
  peakEndedEarly: 'var ytInitialPlayerResponse = {"playabilityStatus":{"status":"OK","playableInEmbed":true},"videoDetails":{"videoId":"PS8GeFbGbaM","isLiveContent":true},"microformat":{"playerMicroformatRenderer":{"liveBroadcastDetails":{"isLiveNow":false,"startTimestamp":"2026-12-09T13:30:16+00:00","endTimestamp":"2026-12-09T17:18:55+00:00"}}}};',
};
const BASE_EMBED = "https://camstreamer.com/embed/yPpbEyLAB0qTEviDanrvK7qV2jmPqxfh8DtYYF6K";
const PEAK_EMBED = "https://camstreamer.com/embed/R71P21FF2bgBuDND103MQxOHShh6dAEZtC5hDAWA";
const SUNRISE_LAT = 33.9734;

// What checkCamOnce returns for a camstreamer embed whose served stream is dead.
const endedCheck = (streamEndedAt, youtubeReason = YOUTUBE_ENDED) => ({
  ok: false,
  status: 200,
  error: `camstreamer → ${youtubeReason} (x)`,
  retryable: false,
  youtubeDead: true,
  youtubeProbed: true,
  youtubeReason,
  streamEndedAt,
});
const at = (iso) => new Date(iso);
const counts = (check, embed, iso) => countsTowardDisable(check, SUNRISE_LAT, at(iso), publishedHoursFor(embed));

// Synthetic player data for the Jan 1 checks. A new broadcast has a scheduled
// end in the future, even though the watch page already says "offline".
const scheduleId = "TestBase001";
const watchUrl = `https://www.youtube.com/watch?v=${scheduleId}`;
function scheduledPlayer(day = "2027-01-01", nextDay = "2027-01-02") {
  return {
    playabilityStatus: { status: "LIVE_STREAM_OFFLINE", playableInEmbed: true },
    videoDetails: { videoId: scheduleId, isLiveContent: true, isPrivate: false, isUpcoming: true },
    microformat: { playerMicroformatRenderer: { liveBroadcastDetails: {
      isLiveNow: false,
      startTimestamp: `${day}T13:30:00+00:00`,
      endTimestamp: `${nextDay}T01:30:00+00:00`,
    } } },
  };
}
const watchPage = (player) => `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`;

async function checkSchedule(t, {
  embed = BASE_EMBED, iso = "2027-01-01T12:00:00Z", html = watchPage(scheduledPlayer()),
  watch = () => new Response(html), disabled = false,
} = {}) {
  const row = Object.freeze(cam({
    embed_type: "iframe", embed_url: embed, is_active: !disabled, auto_disabled: disabled,
    consecutive_failures: disabled ? 3 : 2, last_probe_ok: false,
  }));
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push([url, options.method ?? "GET"]);
    if (url === embed) return new Response(`<iframe src="https://www.youtube.com/embed/${scheduleId}"></iframe>`);
    if (url === watchUrl) return watch();
    throw new Error("Unexpected URL");
  };
  const network = t.mock.method(globalThis, "fetch", () => { throw new Error("Unexpected network request"); });
  try {
    const check = await checkCamOnce(row, 1000, { fetchImpl, now: () => at(iso) });
    assert.strictEqual(network.mock.callCount(), 0);
    assert.deepStrictEqual(requests, [[embed, "GET"], [watchUrl, "GET"]]);
    return check;
  } finally {
    network.mock.restore();
  }
}

for (const [name, embed, iso] of [
  ["Base", BASE_EMBED, "2027-01-01T12:09:47Z"],
  ["Peak", PEAK_EMBED, "2027-01-01T12:12:57Z"],
]) {
  test(`Sunrise ${name} scheduled for opening is neutral before opening with two prior failures`, async (t) => {
    const check = await checkSchedule(t, { embed, iso });
    assert.strictEqual(check.ok, false);
    assert.strictEqual(counts(check, embed, iso), false, "scheduled broadcast must not add a third strike");
    assert.strictEqual(check.inconclusive, true);
    assert.strictEqual(check.retryable, false);
    assert.strictEqual(check.youtubeProbed, true);
    assert.match(check.error, /scheduled before opening/);
  });
}

test("Sunrise skip does not recover a disabled camera and preserves YouTube pacing", async (t) => {
  const check = await checkSchedule(t, { disabled: true });
  assert.strictEqual(check.inconclusive, true);
  assert.strictEqual(check.ok, false);
  assert.strictEqual(probeDelayMs(check), 1000);
  assert.strictEqual(probeDelayMs({ inconclusive: true }), 150);
});

// The CLI owns the database write. Check the loop without launching it.
test("inconclusive probes leave the loop iteration before the camera update", () => {
  const src = readFileSync(new URL("./cam-health-check.mjs", import.meta.url), "utf8");
  const main = src.slice(src.indexOf("async function main()"));
  const beforeUpdate = main.slice(0, main.indexOf("updateCamStatus("));
  assert.strictEqual(main.match(/updateCamStatus\(/g)?.length, 1);
  assert.match(beforeUpdate, /if \(check\.inconclusive\) \{[\s\S]*?await sleep\(probeDelayMs\(check\)\);\s*continue;\s*\}/);
  assert.doesNotMatch(beforeUpdate, /method:\s*["']PATCH["']/);
});

test("an early stop counts even if the next probe finds a new scheduled broadcast", async (t) => {
  const ended = await checkSchedule(t, { html: SUNRISE.peakEndedEarly, embed: PEAK_EMBED, iso: "2026-12-10T12:00:00Z" });
  assert.strictEqual(counts(ended, PEAK_EMBED, "2026-12-10T12:00:00Z"), true);
  const scheduled = await checkSchedule(t, {
    embed: PEAK_EMBED, iso: "2026-12-10T12:05:00Z", html: watchPage(scheduledPlayer("2026-12-10", "2026-12-11")),
  });
  assert.strictEqual(scheduled.inconclusive, true);
  assert.strictEqual(scheduled.ok, false);
});

test("Sunrise upcoming checks use today's Arizona month and stop exactly at opening", async (t) => {
  for (const [iso, day, nextDay, skip] of [
    ["2027-01-01T13:29:59.999Z", "2027-01-01", "2027-01-02", true],
    ["2027-01-01T13:30:00Z", "2027-01-01", "2027-01-02", false],
    ["2027-01-01T15:00:00Z", "2027-01-01", "2027-01-02", false],
    ["2027-01-01T12:00:00Z", "2027-01-02", "2027-01-03", false],
    ["2027-01-01T12:00:00Z", "2026-12-30", "2026-12-31", false],
    ["2027-01-02T03:00:00Z", "2027-01-02", "2027-01-03", false], // 20:00 the prior evening
    ["2027-04-30T11:00:00Z", "2027-04-30", "2027-05-01", true], // 04:00 in Arizona
    ["2027-05-01T11:00:00Z", "2027-05-01", "2027-05-02", false],
    ["2027-11-01T11:00:00Z", "2027-11-01", "2027-11-02", true],
  ]) {
    const check = await checkSchedule(t, { iso, html: watchPage(scheduledPlayer(day, nextDay)) });
    assert.strictEqual(check.ok, false);
    assert.strictEqual(!!check.inconclusive, skip, iso);
    assert.strictEqual(counts(check, BASE_EMBED, iso), !skip, iso);
  }
});

test("Sunrise skip requires one matching public, embeddable, upcoming player with exact hours", async (t) => {
  const good = watchPage(scheduledPlayer());
  const pages = [
    good + '<script>window["ytInitialPlayerResponse"] = {};</script>',
    good + good, good + '<script>var ytInitialPlayerResponse={};</script>',
    good.replace("var ytInitialPlayerResponse", "unrelated"), good.replace("};", ";"),
    good.replace("TestBase001", "TestPeak001"), good.replace('"isUpcoming":true', '"isUpcoming":false'),
    good.replace('"isUpcoming":true', '"other":true') + '"isUpcoming":true',
    good.replace('"isUpcoming":true', '"isUpcoming":true,"isLive":true'),
    good.replace('"isLiveNow":false', '"isLiveNow":true'), good.replace('"isLiveContent":true', '"isLiveContent":false'),
    good.replace('"isPrivate":false', '"isPrivate":true'), good.replace('"isPrivate":false,', ""),
    good.replace('"playableInEmbed":true', '"playableInEmbed":false'),
    good.replace("LIVE_STREAM_OFFLINE", "ERROR"), good.replace("LIVE_STREAM_OFFLINE", "LOGIN_REQUIRED"),
    good.replace("LIVE_STREAM_OFFLINE", "UNPLAYABLE"), good.replace("13:30:00", "13:31:00"),
    good.replace("01:30:00", "01:29:59"), good.replace("+00:00", "-07:00"), good.replace("+00:00", ""),
    good.replace("startTimestamp", "missing"), good.replace("endTimestamp", "missing"),
    good.replace("2027-01-01", "invalid"), good.replace("13:30:00", "13:30:00.0001"),
  ];
  for (const html of pages) {
    const check = await checkSchedule(t, { html });
    assert.strictEqual(check.youtubeDead, true, html);
    assert.strictEqual(counts(check, BASE_EMBED, "2027-01-01T12:00:00Z"), true, html);
  }
  const other = "https://camstreamer.com/embed/someOtherCam";
  assert.strictEqual((await checkSchedule(t, { embed: other })).youtubeDead, true);
});

test("Sunrise compares instants across explicit offsets and rejects rolled-over dates", async (t) => {
  const iso = "2027-03-01T12:00:00Z";
  const good = watchPage(scheduledPlayer("2027-03-01", "2027-03-02"));
  const local = good.replace("13:30:00+00:00", "06:30:00-07:00").replace("01:30:00+00:00", "01:30:00.000Z");
  assert.strictEqual((await checkSchedule(t, { iso, html: local })).inconclusive, true);
  const invalid = good.replace("2027-03-01", "2027-02-29");
  assert.strictEqual((await checkSchedule(t, { iso, html: invalid })).youtubeDead, true);
});

test("a direct YouTube row stays dead even with a matching Sunrise schedule", async (t) => {
  const fake = t.mock.method(globalThis, "fetch", async () => new Response(watchPage(scheduledPlayer())));
  const check = await checkCamOnce(cam({ embed_type: "youtube", youtube_id: scheduleId }), 1000, {
    now: () => at("2027-01-01T12:00:00Z"),
  });
  assert.deepStrictEqual(fake.mock.calls.map((call) => call.arguments[0]), [watchUrl]);
  assert.strictEqual(check.youtubeDead, true);
  assert.strictEqual(counts(check, null, "2027-01-01T12:00:00Z"), true);
});

test("camstreamer preserves live, ended and unknown watch results", async (t) => {
  const live = await checkSchedule(t, { html: SUNRISE.baseLive });
  assert.deepStrictEqual(live, { ok: true, status: 200, youtubeProbed: true });
  const ended = await checkSchedule(t, { html: SUNRISE.baseEndedAtClose, iso: "2026-12-15T12:00:00Z" });
  assert.strictEqual(ended.youtubeDead, true);
  assert.strictEqual(counts(ended, BASE_EMBED, "2026-12-15T12:00:00Z"), false);
  for (const watch of [
    () => { throw new Error("timeout"); },
    () => new Response("unavailable", { status: 503 }),
    () => new Response('{"playabilityStatus":{"status":"LOGIN_REQUIRED","reason":"Sign in to confirm you are not a bot"}}'),
  ]) {
    const unknown = await checkSchedule(t, { watch });
    assert.deepStrictEqual(unknown, { ok: true, status: 200, youtubeProbed: true, livenessUnknown: true });
  }
});

test("youtubeStreamEnd: the end of a finished stream; null while broadcasting or when absent", () => {
  assert.strictEqual(youtubeStreamEnd(SUNRISE.baseEndedAtClose), "2026-12-15T01:30:09+00:00");
  assert.strictEqual(youtubeStreamEnd(SUNRISE.peakEndedEarly), "2026-12-09T17:18:55+00:00");
  assert.strictEqual(youtubeStreamEnd(SUNRISE.baseLive), null, "a live stream's endTimestamp is only its schedule");
  assert.strictEqual(youtubeStreamEnd(YT.removed), null);
  assert.strictEqual(youtubeStreamEnd(YT.recording), "2026-10-20T23:01:00+00:00");
  for (const bad of [undefined, null, "", "<html>"]) assert.strictEqual(youtubeStreamEnd(bad), null);
});

test("youtubeLiveness verdicts on the Sunrise pages are unchanged: ended is dead, broadcasting is live", () => {
  assert.deepStrictEqual(youtubeLiveness(SUNRISE.baseEndedAtClose), { verdict: "dead", reason: YOUTUBE_ENDED });
  assert.deepStrictEqual(youtubeLiveness(SUNRISE.peakEndedEarly), { verdict: "dead", reason: YOUTUBE_ENDED });
  assert.deepStrictEqual(youtubeLiveness(SUNRISE.baseLive), { verdict: "live", reason: null });
});

test("publishedHoursFor: only the two Sunrise camstreamer embeds have published hours", () => {
  assert.strictEqual(camstreamerEmbedId(BASE_EMBED), "yPpbEyLAB0qTEviDanrvK7qV2jmPqxfh8DtYYF6K");
  assert.strictEqual(publishedHoursFor(BASE_EMBED).label, "Sunrise Park — Sunrise Base Live");
  assert.strictEqual(publishedHoursFor(PEAK_EMBED).label, "Sunrise Park — Sunrise Peak Live");
  assert.strictEqual(publishedHoursFor(BASE_EMBED.replace("://", "://www.")).camstreamerId, publishedHoursFor(BASE_EMBED).camstreamerId);
  for (const url of [
    "https://www.youtube.com/embed/VX29Awryg30", // retired Sunrise rows: not covered
    "https://www.youtube.com/embed/mCbHN6zvhpk",
    "https://camstreamer.com/embed/someOtherCam",
    "https://camstreamer.com/live/stream/12345",
    "https://example.com/embed/yPpbEyLAB0qTEviDanrvK7qV2jmPqxfh8DtYYF6K",
    null,
    "not a url",
  ]) {
    assert.strictEqual(publishedHoursFor(url), null, String(url));
  }
  for (const h of PUBLISHED_STREAM_HOURS) {
    assert.ok(Object.isFrozen(h) && Object.isFrozen(h.months));
    assert.match(h.open, /^\d{2}:\d{2}$/);
    assert.match(h.close, /^\d{2}:\d{2}$/);
    assert.ok(new Intl.DateTimeFormat("en-US", { timeZone: h.timeZone }));
  }
});

test("time zones: Arizona stays at UTC-7 all year while Central moves, so the 06:00 Central run is 05:00 or 04:00 in Arizona", () => {
  // Winter: 06:00 CST = 12:00Z = 05:00 MST.
  assert.strictEqual(zonedParts(at("2026-12-15T12:00:00Z"), "America/Chicago").minutes, 6 * 60);
  assert.strictEqual(zonedParts(at("2026-12-15T12:00:00Z"), "America/Phoenix").minutes, 5 * 60);
  // Summer time: 06:00 CDT = 11:00Z = 04:00 MST.
  assert.strictEqual(zonedParts(at("2027-04-05T11:00:00Z"), "America/Chicago").minutes, 6 * 60);
  assert.strictEqual(zonedParts(at("2027-04-05T11:00:00Z"), "America/Phoenix").minutes, 4 * 60);
  // 18:30 in Phoenix is 01:30Z the next day, in January and in July alike.
  assert.strictEqual(zonedWallTimeToUtc(2027, 1, 15, 18 * 60 + 30, "America/Phoenix"), Date.parse("2027-01-16T01:30:00Z"));
  assert.strictEqual(zonedWallTimeToUtc(2027, 7, 15, 18 * 60 + 30, "America/Phoenix"), Date.parse("2027-07-16T01:30:00Z"));
  // A zone that does observe DST.
  assert.strictEqual(zonedWallTimeToUtc(2027, 1, 15, 6 * 60, "America/Chicago"), Date.parse("2027-01-15T12:00:00Z"));
  assert.strictEqual(zonedWallTimeToUtc(2027, 7, 15, 6 * 60, "America/Chicago"), Date.parse("2027-07-15T11:00:00Z"));
});

test("off-hours: the 2026-12-15 run saw Base serving yesterday's stream that ended at the 18:30 close — not counted", () => {
  // Base checked 12:08:44Z = 05:08 Arizona; its stream ended 2026-12-15 01:30:09Z = 18:30 on Dec 14.
  const check = endedCheck(youtubeStreamEnd(SUNRISE.baseEndedAtClose));
  assert.strictEqual(counts(check, BASE_EMBED, "2026-12-15T12:08:44Z"), false);
  assert.strictEqual(isKnownOffHoursEnd(check, publishedHoursFor(BASE_EMBED), at("2026-12-15T12:08:44Z")), true);
});

test("off-hours: Peak's stream stopped mid-morning on Dec 9, so it still counts at the same hour — a real outage stays visible", () => {
  const check = endedCheck(youtubeStreamEnd(SUNRISE.peakEndedEarly));
  assert.strictEqual(counts(check, PEAK_EMBED, "2026-12-15T12:12:37Z"), true);
  assert.strictEqual(counts(check, PEAK_EMBED, "2026-12-10T12:12:37Z"), true, "the morning after it stopped");
  assert.strictEqual(counts(check, PEAK_EMBED, "2026-12-15T16:03:00Z"), true, "in hours");
});

test("off-hours: a skipped day counts — the served stream ended at the close two days ago", () => {
  assert.strictEqual(counts(endedCheck("2026-12-14T01:30:07+00:00"), BASE_EMBED, "2026-12-15T12:08:44Z"), true);
});

test("in hours: an ended stream counts, whatever time it ended", () => {
  // 16:03Z = 09:03 Arizona: the embed should be serving today's live stream.
  assert.strictEqual(counts(endedCheck("2026-12-15T01:30:09+00:00"), BASE_EMBED, "2026-12-15T16:03:00Z"), true);
  assert.strictEqual(counts(endedCheck("2026-12-15T15:00:00+00:00"), BASE_EMBED, "2026-12-15T16:03:00Z"), true);
  // Just before the close: still in hours.
  assert.strictEqual(counts(endedCheck("2026-12-15T01:30:09+00:00"), BASE_EMBED, "2026-12-16T01:29:00Z"), true);
});

test("opening grace: yesterday's stream is not counted until 15 minutes after the 06:30 opening", () => {
  assert.strictEqual(OPEN_GRACE_MINUTES, 15);
  const check = endedCheck("2026-12-15T01:30:09+00:00");
  assert.strictEqual(counts(check, BASE_EMBED, "2026-12-15T13:35:00Z"), false, "06:35");
  assert.strictEqual(counts(check, BASE_EMBED, "2026-12-15T13:44:59Z"), false, "06:44");
  assert.strictEqual(counts(check, BASE_EMBED, "2026-12-15T13:45:00Z"), true, "06:45");
});

test("after the close: today's stream that ended at 18:30 is not counted; one that ended early is", () => {
  // 03:00Z on Dec 16 = 20:00 on Dec 15 in Arizona.
  assert.strictEqual(counts(endedCheck("2026-12-16T01:30:00+00:00"), BASE_EMBED, "2026-12-16T03:00:00Z"), false);
  assert.strictEqual(counts(endedCheck("2026-12-15T23:00:00+00:00"), BASE_EMBED, "2026-12-16T03:00:00Z"), true);
  // Tolerance either side of the close.
  assert.strictEqual(END_TOLERANCE_MINUTES, 20);
  assert.strictEqual(counts(endedCheck("2026-12-16T01:10:00+00:00"), BASE_EMBED, "2026-12-16T03:00:00Z"), false, "20 min early");
  assert.strictEqual(counts(endedCheck("2026-12-16T01:09:00+00:00"), BASE_EMBED, "2026-12-16T03:00:00Z"), true, "21 min early");
});

test("daylight saving time: the 06:00 Central run (04:00 Arizona in summer time) gets the same answer on both sides of each change", () => {
  // Spring forward 2027-03-14 (Central only): 06:00 CDT = 11:00Z.
  assert.strictEqual(counts(endedCheck("2027-03-14T01:30:05+00:00"), BASE_EMBED, "2027-03-14T11:00:00Z"), false);
  assert.strictEqual(counts(endedCheck("2027-03-13T01:30:05+00:00"), BASE_EMBED, "2027-03-13T12:00:00Z"), false, "day before, 06:00 CST");
  assert.strictEqual(counts(endedCheck("2027-04-05T01:30:05+00:00"), BASE_EMBED, "2027-04-05T11:00:00Z"), false, "April, 04:00 Arizona");
  // Fall back 2027-11-07: 06:00 CST = 12:00Z.
  assert.strictEqual(counts(endedCheck("2027-11-07T01:30:05+00:00"), BASE_EMBED, "2027-11-07T12:00:00Z"), false);
  assert.strictEqual(counts(endedCheck("2027-11-06T01:30:05+00:00"), BASE_EMBED, "2027-11-06T11:00:00Z"), false, "day before, 06:00 CDT");
  // A real outage stays visible across the change.
  assert.strictEqual(counts(endedCheck("2027-03-12T18:00:00+00:00"), BASE_EMBED, "2027-03-14T11:00:00Z"), true);
});

test("seasons: hours apply only in the listed months, read in Arizona time; outside them the row is judged as before", () => {
  assert.deepStrictEqual([...publishedHoursFor(BASE_EMBED).months], [11, 12, 1, 2, 3, 4]);
  // July: the winter page's hours are not known to hold, so the failure counts.
  assert.strictEqual(counts(endedCheck("2027-07-10T01:30:00+00:00"), BASE_EMBED, "2027-07-10T11:00:00Z"), true);
  // 03:00Z on May 1 is still April 30 in Arizona: in a listed month.
  assert.strictEqual(counts(endedCheck("2027-05-01T01:30:00+00:00"), BASE_EMBED, "2027-05-01T03:00:00Z"), false);
  // The early check on May 1 should still respect the published April 30 close.
  assert.strictEqual(counts(endedCheck("2027-05-01T01:30:00Z"), BASE_EMBED, "2027-05-01T11:00:00Z"), false);
  // The early check on November 1 cannot assume hours for October 31.
  assert.strictEqual(counts(endedCheck("2026-11-01T01:30:00Z"), BASE_EMBED, "2026-11-01T12:00:00Z"), true);
  // Same pair a day later: May 1 in Arizona, not listed.
  assert.strictEqual(counts(endedCheck("2027-05-02T01:30:00+00:00"), BASE_EMBED, "2027-05-02T03:00:00Z"), true);
  // The off-season rule for seasonal darkness is untouched by the hours.
  const noStream = { ok: false, error: IPCAMLIVE_NO_STREAM, noStream: true };
  assert.strictEqual(countsTowardDisable(noStream, -32.83, at("2026-11-15T12:00:00Z"), null), false);
  assert.strictEqual(countsTowardDisable(noStream, SUNRISE_LAT, at("2026-12-15T12:00:00Z"), publishedHoursFor(BASE_EMBED)), true);
});

test("other failures count at any hour: a removed, private or unembeddable stream, a missing end time, a cam with no hours", () => {
  const when = "2026-12-15T12:08:44Z";
  for (const reason of [YOUTUBE_UNAVAILABLE, YOUTUBE_LOGIN_REQUIRED, YOUTUBE_NOT_EMBEDDABLE, YOUTUBE_NOT_LIVE]) {
    assert.strictEqual(counts(endedCheck("2026-12-15T01:30:09+00:00", reason), BASE_EMBED, when), true, reason);
  }
  for (const end of [null, undefined, "", "yesterday"]) {
    assert.strictEqual(counts(endedCheck(end), BASE_EMBED, when), true, String(end));
  }
  // Same check on a camstreamer embed with no published hours.
  assert.strictEqual(countsTowardDisable(endedCheck("2026-12-15T01:30:09+00:00"), SUNRISE_LAT, at(when), null), true);
  assert.strictEqual(counts(endedCheck("2026-12-15T01:30:09+00:00"), "https://camstreamer.com/embed/someOtherCam", when), true);
  // A plain HTTP failure on the embed itself, or a healthy check.
  assert.strictEqual(counts({ ok: false, status: 404 }, BASE_EMBED, when), true);
  assert.strictEqual(isKnownOffHoursEnd({ ok: true }, publishedHoursFor(BASE_EMBED), at(when)), false);
});

test("an uncounted off-hours check writes last_checked_at only: no counter change, no disable and no recovery", () => {
  const counted = { countFailure: false };
  const active = computeCamUpdate(cam({ consecutive_failures: 2 }), false, counted);
  assert.deepStrictEqual(Object.keys(active.body), ["last_checked_at"]);
  assert.strictEqual(active.transition, null);
  // An auto-disabled row stays disabled until a healthy (in-hours) check.
  const disabled = computeCamUpdate(cam({ is_active: false, auto_disabled: true, consecutive_failures: 3 }), false, counted);
  assert.deepStrictEqual(Object.keys(disabled.body), ["last_checked_at"]);
  assert.strictEqual(disabled.transition, null);
  // Three mornings like 2026-12-13..15 no longer disable an active Base row.
  let row = cam();
  for (const [end, when] of [
    ["2026-12-13T01:30:08+00:00", "2026-12-13T12:08:00Z"],
    ["2026-12-14T01:30:07+00:00", "2026-12-14T12:08:00Z"],
    ["2026-12-15T01:30:09+00:00", "2026-12-15T12:08:44Z"],
  ]) {
    const countFailure = counts(endedCheck(end), BASE_EMBED, when);
    const { body } = computeCamUpdate(row, false, { countFailure });
    row = { ...row, ...body };
  }
  assert.strictEqual(row.is_active, true);
  assert.strictEqual(row.auto_disabled, false);
  assert.strictEqual(row.consecutive_failures, 0);
});

test("an off-hours end leaves last_probe_ok alone, so the site keeps showing a working Base cam", () => {
  const offHours = { countFailure: false, offHours: true };
  // Active Base row that last passed: three off-hours mornings change nothing the site reads.
  let row = cam({ last_probe_ok: true, last_checked_at: "2026-12-12T12:08:00Z" });
  for (const [end, when] of [
    ["2026-12-13T01:30:08+00:00", "2026-12-13T12:08:00Z"],
    ["2026-12-14T01:30:07+00:00", "2026-12-14T12:08:00Z"],
    ["2026-12-15T01:30:09+00:00", "2026-12-15T12:08:44Z"],
  ]) {
    const check = endedCheck(end);
    assert.strictEqual(isKnownOffHoursEnd(check, publishedHoursFor(BASE_EMBED), at(when)), true);
    const countFailure = counts(check, BASE_EMBED, when);
    const { body, transition } = computeProbePatch(row, false, { countFailure, offHours: true });
    assert.deepStrictEqual(Object.keys(body), ["last_checked_at"]);
    assert.strictEqual(transition, null);
    row = { ...row, ...body };
  }
  assert.strictEqual(row.last_probe_ok, true);
  assert.strictEqual(row.is_active, true);
  assert.strictEqual(row.consecutive_failures, 0);
  // A seasonal (not off-hours) uncounted failure still marks the probe failed, as on main.
  assert.strictEqual(computeProbePatch(cam(), false, { countFailure: false }).body.last_probe_ok, false);
  // A real failure at Sunrise (Peak, ended mid-day Dec 9) is not off-hours and still writes false.
  const peak = endedCheck("2026-12-09T17:18:55+00:00");
  assert.strictEqual(isKnownOffHoursEnd(peak, publishedHoursFor(PEAK_EMBED), at("2026-12-15T12:08:44Z")), false);
  assert.strictEqual(computeProbePatch(cam(), false, { countFailure: true, offHours: false }).body.last_probe_ok, false);
  // A healthy probe still records true.
  assert.strictEqual(computeProbePatch(cam({ last_probe_ok: false }), true, offHours).body.last_probe_ok, true);
});
