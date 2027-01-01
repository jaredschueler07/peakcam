#!/usr/bin/env node

/**
 * cam-health-check.mjs
 * ────────────────────
 * Validates all cam URLs in the database and updates last_checked_at.
 *
 * Usage:
 *   node scripts/cam-health-check.mjs
 *
 * Reads:  .env.local (NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY)
 * Writes: Supabase cams table (last_checked_at, last_probe_ok, consecutive_failures,
 *         is_active / auto_disabled on the third failure and on recovery)
 *
 * What each cam type is judged on (docs/runbook.md "Cam health check"):
 *   youtube     the watch page: playable, embeddable and live right now
 *   image       HTTP 2xx, image bytes, and a Last-Modified no older than
 *               IMAGE_STALE_DAYS when the server sends one
 *   camstreamer the YouTube stream its embed page currently serves; outside
 *               the hours an operator publishes for that embed
 *               (PUBLISHED_STREAM_HOURS), record the last scheduled close
 *               without a strike and skip today's confirmed pre-opening schedule
 *   ipcamlive   the provider's stream-state endpoint
 *   brownrice   the snapshot must not say "Invalid webcam name", then the
 *               HTTP status of the embed page. Known false positives
 *               require an HLS playlist check instead.
 *   WetMet UID  the exact player and its HLS playlist
 *   Las Leñas   recent decoded still plus an available StreamCastHD player
 *   other       HTTP status of the embed page
 * A probe that cannot reach a verdict (network trouble, an interstitial, a
 * field that is not there) falls back to a simpler check or preserves the
 * previous verdict. Missing evidence alone never counts as a failure.
 */

import path from "node:path";
import { ipcamliveStateUrl as ipcamlivePlayer, ipcamliveVerdict } from "../lib/cam-status/ipcamlive.mjs";
import * as brownriceProbe from "../lib/cam-status/brownrice.ts";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEnv, readTextCapped, sleep, supabaseHeaders } from "./rest-helpers.mjs";
import { BIG_WHITE_PAGE, bigWhiteKey, parseBigWhiteFrames } from "../lib/big-white.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
// launchd uses native Node type stripping. The tsx test loader uses CJS interop.
const checkBrownrice = brownriceProbe.checkBrownrice ?? brownriceProbe.default.checkBrownrice;

// ─── Load .env.local manually (same pattern as snotel-sync.mjs) ─────────


loadEnv(path.join(ROOT, ".env.local"));
loadEnv(path.join(ROOT, ".env"));

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;

// Checked from main(), not at import time: scripts/cam-health-check.test.mjs
// imports the pure helpers below and must run without a .env.local.
function assertRunnable() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error(
      "Missing env vars. Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local"
    );
    process.exit(1);
  }
  // A probe that skips certificate verification would report an expired or
  // mis-issued certificate as a healthy cam while every browser refuses to
  // load it (A-Basin "Base", browser-test D4). Refuse to run rather than lie.
  if (process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    console.error(
      "Refusing to run with NODE_TLS_REJECT_UNAUTHORIZED=0 — the health check must fail TLS the way browsers do."
    );
    process.exit(1);
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────


// ─── Fetch-error classification ─────────────────────────────────────────
//
// Node's fetch (undici) throws `TypeError: fetch failed` for every transport
// problem and hides the real reason in `.cause` — sometimes nested, sometimes
// an AggregateError. Logging `err.message` therefore read "fetch failed" for
// an expired certificate, and because the result had status 0 the retry loop
// treated it as a flaky connection. Browsers refuse such a cam outright, so a
// TLS failure has to count as a dead cam exactly like an HTTP 404 does — and
// it is never "fixed" by relaxing verification (see assertRunnable).

export const TLS_ERROR_CODES = new Set([
  "CERT_HAS_EXPIRED",
  "CERT_NOT_YET_VALID",
  "CERT_REVOKED",
  "CERT_REJECTED",
  "CERT_UNTRUSTED",
  "CERT_CHAIN_TOO_LONG",
  "CERT_SIGNATURE_FAILURE",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
  "UNABLE_TO_GET_ISSUER_CERT",
  "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_GET_CRL",
  "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN",
  "HOSTNAME_MISMATCH",
  "ERR_TLS_CERT_ALTNAME_INVALID",
  "ERR_TLS_HANDSHAKE_TIMEOUT",
  "ERR_SSL_WRONG_VERSION_NUMBER",
  "EPROTO",
]);
const TLS_CODE_PREFIX_RE = /^ERR_(TLS|SSL|CERT)_/;
const TLS_TEXT_RE = /\b(certificate|tls|ssl|handshake)\b/i;
const TIMEOUT_CODES = new Set([
  "ABORT_ERR",
  "ETIMEDOUT",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
]);
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "EAI_NONAME", "EAI_FAIL"]);
const KIND_LABEL = { tls: "TLS", timeout: "timeout", dns: "DNS", network: "network", unknown: "error" };

/** Flatten an error, its `cause` chain and any AggregateError members into a list. */
function errorChain(err, seen = new Set()) {
  const out = [];
  let cur = err;
  while (cur && typeof cur === "object" && !seen.has(cur)) {
    seen.add(cur);
    out.push(cur);
    if (Array.isArray(cur.errors)) {
      for (const member of cur.errors) out.push(...errorChain(member, seen));
    }
    cur = cur.cause;
  }
  return out;
}

/**
 * Pure. Turns a thrown fetch error into { kind, code, message, retryable }.
 *   kind      "tls" | "timeout" | "dns" | "network" | "unknown"
 *   code      the most specific Node/OpenSSL/undici code found, or null
 *   message   one-line detail for the run log ("TLS CERT_HAS_EXPIRED: …")
 *   retryable false for TLS (a bad certificate does not fix itself between
 *             two attempts a second apart — treat it like a 4xx) and for a
 *             hard DNS miss; true for timeouts, transient DNS and plain
 *             connection failures, which is what the retry loop was for.
 * ECONNRESET is TLS only when the message says the reset happened during the
 * handshake ("… before secure TLS connection was established"); a reset on an
 * established connection stays a retryable network error.
 */
export function classifyFetchError(err) {
  const chain = errorChain(err);
  const codes = chain.map((e) => (typeof e.code === "string" ? e.code : "")).filter(Boolean);
  const names = chain.map((e) => (typeof e.name === "string" ? e.name : ""));
  const texts = chain.map((e) => (typeof e.message === "string" ? e.message : "")).filter(Boolean);
  const detail =
    texts.filter((t) => t !== "fetch failed").pop() ?? texts[0] ?? String(err ?? "unknown error");
  const tlsText = texts.some((t) => TLS_TEXT_RE.test(t));

  let kind;
  let code = null;
  const tlsCode = codes.find((c) => TLS_ERROR_CODES.has(c) || TLS_CODE_PREFIX_RE.test(c));
  if (tlsCode) {
    kind = "tls";
    code = tlsCode;
  } else if (codes.includes("ECONNRESET") && tlsText) {
    kind = "tls";
    code = "ECONNRESET";
  } else if (names.some((n) => n === "TimeoutError" || n === "AbortError") || codes.some((c) => TIMEOUT_CODES.has(c))) {
    kind = "timeout";
    code = codes.find((c) => TIMEOUT_CODES.has(c)) ?? null;
  } else if (codes.some((c) => DNS_CODES.has(c))) {
    kind = "dns";
    code = codes.find((c) => DNS_CODES.has(c));
  } else if (tlsText) {
    // No recognisable code, but OpenSSL told us in words.
    kind = "tls";
  } else if (codes.length > 0) {
    kind = "network";
    code = codes[codes.length - 1];
  } else {
    kind = "unknown";
  }

  const retryable = kind === "timeout" || kind === "network" || kind === "unknown" || code === "EAI_AGAIN";
  const label = KIND_LABEL[kind];
  const message = code ? `${label} ${code}: ${detail}` : `${label}: ${detail}`;
  return { kind, code, message, retryable };
}

/** Shape a thrown fetch error as a checkCamOnce() failure result. */
function failureFromError(err) {
  const c = classifyFetchError(err);
  return { ok: false, status: 0, error: c.message, errorKind: c.kind, retryable: c.retryable };
}

export const DISABLE_THRESHOLD = 3;

/** Pause after a check that loaded a YouTube watch page. */
const YOUTUBE_PACE_MS = 1000;

export function probeDelayMs(check) {
  return check.youtubeProbed ? YOUTUBE_PACE_MS : 150;
}

/**
 * Pure state transition for one cam's health check result.
 * Returns { body, transition } — body is the PATCH payload,
 * transition is null | "disabled" | "recovered" (for logging).
 * Never touches manually-disabled cams (is_active=false && !auto_disabled).
 * `countFailure: false` records the check without moving the failure counter
 * or the disable switch — used for a stream that is expected to be dark (an
 * off-season resort), which must neither be disabled nor read as recovered.
 */
export function computeCamUpdate(cam, isAlive, { countFailure = true } = {}) {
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

// ─── ipcamlive stream state ─────────────────────────────────────────────
//
// An ipcamlive player page (`…ipcamlive.com/player/player.php?alias=X`) answers
// 200 whether or not the camera is streaming, so the generic iframe probe below
// called a dark player healthy (China Peak, 2026-11-20: five of six cams with
// no stream, all reported live). The player itself asks
// `/player/getcamerastreamstate.php?alias=X` and shows its offline card when
// `details.streamavailable` is 0, so the probe asks the same question.

export const IPCAMLIVE_NO_STREAM = "ipcamlive: no stream";

// These exact players returned a valid snapshot and an HTTP 200 player page
// while no media played. Keep a link or retry available throughout an outage.
const REQUIRE_PLAYLIST = new Set([
  "https://player.brownrice.com/embed/apache",
  "https://player.brownrice.com/embed/mtrosesummit",
  "https://player.brownrice.com/embed/couloir",
]);

// Old catalog URLs may have HTTP schemes. The scheduled state request always uses HTTPS.
export function ipcamliveStateUrl(embedUrl) {
  return ipcamlivePlayer(embedUrl, true);
}
export { ipcamliveVerdict };

/**
 * Pure. Same months as isOffSeason() in lib/map-utils.ts (this script runs
 * under plain node and cannot import that TypeScript module; the test pins the
 * two together). A resort with no usable latitude is treated as in season.
 */
export function isOffSeasonAt(lat, date) {
  if (typeof lat !== "number" || !Number.isFinite(lat)) return false;
  const month = date.getMonth() + 1;
  const inSeason = lat >= 0 ? month >= 11 || month <= 4 : month >= 5 && month <= 10;
  return !inSeason;
}

// ─── YouTube liveness ───────────────────────────────────────────────────
//
// oEmbed answers 200 for any video that still exists, including a live stream
// that ended months ago and now shows "This live stream recording is not
// available" (2026-11-20: 92 of 264 active YouTube cams). The watch page
// carries the player's own verdict in ytInitialPlayerResponse, so read that.

export const YOUTUBE_ENDED = "youtube: stream ended";
export const YOUTUBE_UNAVAILABLE = "youtube: unavailable";
export const YOUTUBE_LOGIN_REQUIRED = "youtube: login required";
export const YOUTUBE_NOT_EMBEDDABLE = "youtube: not embeddable";
export const YOUTUBE_NOT_LIVE = "youtube: not a live stream";

/** Browser headers: YouTube serves the full player response only to a browser. */
export const YOUTUBE_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
  "Accept": "text/html,application/xhtml+xml",
  "Accept-Language": "en-US,en;q=0.9",
};

const YT_BOT_WALL_RE = /not a bot|unusual traffic|confirm you.{0,8}re not/i;

function ytBool(html, key) {
  const m = html.match(new RegExp(`"${key}":(true|false)`));
  return m ? m[1] === "true" : null;
}

/**
 * Pure. Reads a YouTube watch page and returns { verdict, reason }.
 *   "live"    playable, embeddable and broadcasting now
 *   "dead"    with a specific reason string (one of the YOUTUBE_* constants)
 *   "unknown" the page did not carry a usable player response (consent or
 *             bot interstitial, a truncated body, a layout change) — the
 *             caller falls back to oEmbed and does not count a failure.
 * A catalogue row is a webcam, so a playable video that is not broadcasting
 * is dead too: an ended stream left up as a recording, or a plain upload.
 */
export function youtubeLiveness(html) {
  if (typeof html !== "string" || !html) return { verdict: "unknown", reason: null };
  const ps = html.match(/"playabilityStatus":\{"status":"([A-Z_]+)"(?:,"reason":"((?:[^"\\]|\\.)*)")?/);
  if (!ps) return { verdict: "unknown", reason: null };
  const status = ps[1];
  const reason = ps[2] ?? "";
  // "Sign in to confirm you're not a bot" arrives as LOGIN_REQUIRED (or
  // UNPLAYABLE) for a perfectly healthy video: that is about us, not the cam.
  if (YT_BOT_WALL_RE.test(reason)) return { verdict: "unknown", reason: null };

  const isLiveNow = ytBool(html, "isLiveNow");
  const isLiveContent = ytBool(html, "isLiveContent");
  const playableInEmbed = ytBool(html, "playableInEmbed");

  if (status === "LOGIN_REQUIRED") return { verdict: "dead", reason: YOUTUBE_LOGIN_REQUIRED };
  if (status === "ERROR") return { verdict: "dead", reason: YOUTUBE_UNAVAILABLE };
  if (status === "LIVE_STREAM_OFFLINE") return { verdict: "dead", reason: YOUTUBE_ENDED };
  if (status === "UNPLAYABLE") {
    const wasLive = isLiveContent === true || /live stream/i.test(reason);
    return { verdict: "dead", reason: wasLive ? YOUTUBE_ENDED : YOUTUBE_UNAVAILABLE };
  }
  if (status !== "OK") return { verdict: "unknown", reason: null };

  // status OK from here on.
  if (playableInEmbed === false) return { verdict: "dead", reason: YOUTUBE_NOT_EMBEDDABLE };
  if (isLiveNow === true) return { verdict: "live", reason: null };
  if (isLiveNow === false) {
    return { verdict: "dead", reason: isLiveContent === true ? YOUTUBE_ENDED : YOUTUBE_NOT_LIVE };
  }
  // OK but no liveBroadcastDetails at all: a plain upload when the page says
  // so, otherwise a page we could not read properly.
  if (isLiveContent === false) return { verdict: "dead", reason: YOUTUBE_NOT_LIVE };
  return { verdict: "unknown", reason: null };
}

// ─── camstreamer embeds ─────────────────────────────────────────────────
//
// `https://camstreamer.com/embed/<id>` redirects to (or wraps) the YouTube
// embed for whatever stream the camera is pushing right now. The address is
// stable while the YouTube id behind it changes, so the page answers 200 for
// a dead stream as well. Resolve the id and judge it like a YouTube cam.

const YT_ID = "[A-Za-z0-9_-]{11}";

/** Pure. True for a camstreamer.com embed or live-stream page URL. */
export function isCamstreamerUrl(embedUrl) {
  if (typeof embedUrl !== "string" || !embedUrl) return false;
  try {
    const url = new URL(embedUrl);
    const host = url.hostname.toLowerCase();
    return (host === "camstreamer.com" || host.endsWith(".camstreamer.com")) && /^\/(embed|live)\//.test(url.pathname);
  } catch {
    return false;
  }
}

/**
 * Pure. The YouTube id a camstreamer page serves: from the URL the request
 * ended on (a redirect to youtube.com/embed/<id>) or, failing that, from the
 * first YouTube embed/watch reference in the body. null when there is none.
 */
export function youtubeIdFromEmbedPage(finalUrl, html) {
  const fromUrl = typeof finalUrl === "string" ? finalUrl.match(new RegExp(`youtube(?:-nocookie)?\\.com/embed/(${YT_ID})(?![A-Za-z0-9_-])`)) : null;
  if (fromUrl && fromUrl[1] !== "live_stream") return fromUrl[1];
  if (typeof html !== "string" || !html) return null;
  const patterns = [
    new RegExp(`youtube(?:-nocookie)?\\.com/embed/(${YT_ID})(?![A-Za-z0-9_-])`),
    new RegExp(`youtube\\.com/watch\\?v=(${YT_ID})(?![A-Za-z0-9_-])`),
    new RegExp(`"videoId":"(${YT_ID})"`),
  ];
  for (const re of patterns) {
    const m = html.match(re);
    if (m && m[1] !== "live_stream") return m[1];
  }
  return null;
}

// ─── Image cams ─────────────────────────────────────────────────────────
//
// "200 and more than 1,000 bytes" passed an HTML error page (Loveland, three
// rows) and a frame that last changed in April (Eldora). Judge the bytes, and
// the age when the server states one.

/** A still that has not changed for this many days is not a webcam any more. */
export const IMAGE_STALE_DAYS = 5;

/** Pure. "jpeg" | "png" | "gif" | "webp" | null from the first bytes of a body. */
export function sniffImage(bytes) {
  if (!bytes || bytes.length < 4) return null;
  const b = bytes;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "jpeg";
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "png";
  if (b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return "gif";
  if (b.length >= 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return "webp";
  return null;
}

function looksLikeMarkup(bytes) {
  if (!bytes || bytes.length === 0) return false;
  let i = 0;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) i = 3; // UTF-8 BOM
  while (i < bytes.length && (bytes[i] === 0x20 || bytes[i] === 0x09 || bytes[i] === 0x0a || bytes[i] === 0x0d)) i++;
  return bytes[i] === 0x3c || bytes[i] === 0x7b; // "<" (HTML/XML) or "{" (a JSON error)
}

/**
 * Pure. Verdict for an image cam's response.
 *   input  { ok, contentType, lastModified, head, now } — ok is resp.ok
 *          head = the first bytes of the body (16 is enough)
 *   output { ok, error?, kind?, ageDays? }
 *          kind "not_image" — 2xx but the body is not a picture
 *               "stale"     — Last-Modified older than IMAGE_STALE_DAYS
 * No Last-Modified header, or one that does not parse, is no judgement: plenty
 * of live cams send none.
 */
export function imageVerdict({ ok, contentType = "", lastModified = null, head = null, now = new Date() }) {
  if (!ok) return { ok: false };
  const type = String(contentType).split(";")[0].trim().toLowerCase();
  const magic = sniffImage(head);
  // Magic bytes settle it whatever the header says (some servers send images
  // as application/octet-stream). Without them, trust an image/* header only
  // when the body does not open like markup (covers svg/avif/bmp, rejects an
  // HTML page mislabelled as a picture).
  const isImage = magic !== null || (type.startsWith("image/") && !looksLikeMarkup(head));
  if (!isImage) {
    return { ok: false, kind: "not_image", error: `image: not an image (${type || "no content type"})` };
  }
  if (lastModified) {
    const at = Date.parse(lastModified);
    if (Number.isFinite(at)) {
      const ageDays = Math.floor((now.getTime() - at) / 86_400_000);
      if (ageDays > IMAGE_STALE_DAYS) {
        return { ok: false, kind: "stale", ageDays, error: `image: frame ${ageDays} days old` };
      }
      return { ok: true, ageDays: Math.max(ageDays, 0) };
    }
  }
  return { ok: true };
}

// ─── Brownrice stream names ─────────────────────────────────────────────
//
// A Brownrice player page (`player.brownrice.com/embed/<stream>` or a regional
// `liveN.brownrice.com` host) answers 200 with the same shell whether or not
// the stream name exists, so the generic probe below passed a deleted stream
// (Homewood "Snow Stake", 2026-12-09). The snapshot the site shows as that
// cam's still answers `200 text/html` with the words "Invalid webcam name."
// for a name that does not exist, and a JPEG for one that does. That one
// answer is the verdict; nothing else about the snapshot is.

export const BROWNRICE_INVALID_NAME = "brownrice: invalid webcam name";

/**
 * Pure. The snapshot URL for a Brownrice player URL, or null. Mirrors the
 * Brownrice branch of providerStill() in lib/cam-preview.ts (this script runs
 * under plain node and cannot import that TypeScript module; the test pins
 * the two together), so the probe asks for exactly the still the site shows.
 */
export function brownriceSnapshotUrl(embedUrl) {
  if (typeof embedUrl !== "string" || !embedUrl) return null;
  let url;
  try {
    url = new URL(embedUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:") return null;
  if (url.hostname !== "player.brownrice.com" && !/^live\d{1,3}\.brownrice\.com$/.test(url.hostname)) return null;
  const stream = url.pathname.match(/^\/(?:embed|snapshot)\/([A-Za-z0-9_-]{1,80})(?:[/&]|$)/)?.[1];
  return stream ? `https://player.brownrice.com/snapshot/${stream}` : null;
}

/** How much of a snapshot answer is read as text when it is not a picture. */
const BROWNRICE_TEXT_BYTES = 4096;

/**
 * Pure. Reads a Brownrice snapshot answer.
 *   "invalid_name" a 2xx answer that is not a picture and says "Invalid
 *                  webcam name" — the stream name does not exist
 *   "unknown"      everything else: a picture (the stream exists; the caller
 *                  still judges the player page), an error status, an empty
 *                  body, or any other page (a block page, a maintenance
 *                  notice). The caller falls back to the generic probe
 *                  rather than count a failure.
 */
export function brownriceVerdict({ ok, contentType = "", body = null }) {
  if (!ok || !body || body.length === 0) return "unknown";
  const picture = imageVerdict({ ok: true, contentType, head: body.subarray(0, 16) });
  if (picture.ok || picture.kind !== "not_image") return "unknown";
  const text = new TextDecoder().decode(body.subarray(0, BROWNRICE_TEXT_BYTES));
  return /invalid webcam name/i.test(text) ? "invalid_name" : "unknown";
}

// ─── WetMet UID wrapper ─────────────────────────────────────────────────
// frame.php?uid=<32 hex> answers 200 even when its HLS vurl playlist is 404.

export const WETMET_NO_STREAM = "wetmet: no stream";
const WETMET_WRAPPER_RE = /^https:\/\/api\.wetmet\.net\/widgets\/stream\/frame\.php\?uid=[0-9a-f]{32}$/;
const WETMET_PLAYLIST_RE = /^https:\/\/(wmso-us-ea1|wms-prod-3|wms-prod-5)\.wetmet\.net\/live\/\d{3}-\d{2}-\d{2}\/playlist\.m3u8(?:\?[^\s#\\]*)?$/;
const WETMET_TIMEOUT_MS = 5_000;

const wetmetSkip = (error, status = 0) => ({ ok: false, status, inconclusive: true, retryable: false, error });
const wetmetErr = (stage, err) =>
  wetmetSkip(`wetmet: ${stage} ${/byte limit/i.test(String(err?.message ?? "")) ? "response too large" : classifyFetchError(err).kind}`);
const isRedirect = (resp, url) =>
  resp.redirected || resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400) || (resp.url && resp.url !== url);
async function cancelBody(resp) { try { await resp.body?.cancel?.(); } catch {} }

function wetmetPlaylistUrl(html) {
  const raw = html.match(/\bvurl\s*=\s*(['"])([^'"]+)\1/)?.[2];
  if (!raw) return { error: "wetmet: missing vurl" };
  if (!WETMET_PLAYLIST_RE.test(raw) || [...raw].some((ch) => ch.charCodeAt(0) <= 0x20 || ch.charCodeAt(0) === 0x7f)) {
    return { error: "wetmet: unsupported playlist URL" };
  }
  try {
    const u = new URL(raw);
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.hash) return { error: "wetmet: unsupported playlist URL" };
    return { url: u.href };
  } catch { return { error: "wetmet: unsupported playlist URL" }; }
}

function isValidWetmetHls(text) {
  const lines = typeof text === "string" ? text.replace(/^\uFEFF/, "").trimStart().split(/\r?\n/).map((l) => l.trim()).filter(Boolean) : [];
  if (lines[0] !== "#EXTM3U") return false;
  let sawEntry = false, hasMedia = false;
  for (const line of lines.slice(1)) {
    if (/^#EXT-X-(KEY|SESSION-KEY|BYTERANGE):/.test(line)) return false;
    if (line.startsWith("#EXT-X-STREAM-INF:") || line.startsWith("#EXTINF:")) sawEntry = true;
    else if (!line.startsWith("#")) { if (/[<>]/.test(line)) return false; if (sawEntry) hasMedia = true; }
  }
  return hasMedia;
}

async function fetchWetmet(stage, url, accept, maxBytes, timeoutMs, fetchImpl, { missingOk = false, htmlOnly = false } = {}) {
  try {
    const resp = await fetchImpl(url, {
      method: "GET",
      headers: { ...HEADERS, Accept: accept },
      redirect: "manual",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (isRedirect(resp, url)) { await cancelBody(resp); return { skip: wetmetSkip(`wetmet: ${stage} redirect`, resp.status) }; }
    if (missingOk && (resp.status === 404 || resp.status === 410)) {
      await cancelBody(resp);
      return { skip: { ok: false, status: resp.status, error: WETMET_NO_STREAM, retryable: false, noStream: true } };
    }
    if (resp.status !== 200) { await cancelBody(resp); return { skip: wetmetSkip(`wetmet: ${stage} HTTP ${resp.status}`, resp.status) }; }
    const ct = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
    const badCt = htmlOnly ? ct !== "text/html" && ct !== "application/xhtml+xml" : ct === "text/html" || ct === "application/xhtml+xml" || ct === "application/json";
    if (badCt) { await cancelBody(resp); return { skip: wetmetSkip(`wetmet: ${stage} unexpected content-type`, resp.status) }; }
    return { text: await readTextCapped(resp, { maxBytes, throwOnOverflow: true }) };
  } catch (err) { return { skip: wetmetErr(stage, err) }; }
}

async function probeWetmet(embedUrl, timeout, fetchImpl) {
  const stepMs = Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, WETMET_TIMEOUT_MS) : WETMET_TIMEOUT_MS;
  const page = await fetchWetmet("wrapper", embedUrl, "text/html,application/xhtml+xml", 256 * 1024, stepMs, fetchImpl, { htmlOnly: true });
  if (page.skip) return page.skip;
  const target = wetmetPlaylistUrl(page.text);
  if (!target.url) return wetmetSkip(target.error, 200);
  const hls = await fetchWetmet("playlist", target.url, "application/vnd.apple.mpegurl,application/x-mpegurl,text/plain,*/*", 64 * 1024, stepMs, fetchImpl, { missingOk: true });
  if (hls.skip) return hls.skip;
  return isValidWetmetHls(hls.text) ? { ok: true, status: 200 } : wetmetSkip("wetmet: invalid playlist", 200);
}

/**
 * Pure. Whether a failed check moves the auto-disable counter.
 * Seasonal darkness is not a fault: an ipcamlive stream with no signal, a
 * Brownrice stream name that is gone or a still that stopped updating, at a
 * resort that is out of season, is recorded and left alone. A dead YouTube id
 * is dead in any season (the id never comes back; a new stream gets a new
 * one). A camstreamer embed can rotate ids during its published hours.
 */
export function countsTowardDisable(check, lat, date, hours = null) {
  if (!check || check.ok) return true;
  if (check.inconclusive || check.playlistUnavailable) return false;
  if (check.noStream || check.staleImage) return !isOffSeasonAt(lat, date);
  if (isKnownOffHoursEnd(check, hours, date)) return false;
  return true;
}

// ─── Published stream hours ─────────────────────────────────────────────
//
// Some operators stream only part of the day and say so on their own page.
// Sunrise Park (checked 2027-01-01) lists 06:30–18:30 Arizona time. The
// daily 06:00 Central job visits at 05:00 or 04:00 Arizona. It can find the
// previous stream that ended at the last close, or today's upcoming stream.
// The former is recorded without a strike. The latter is skipped entirely
// only with a matching primary player and both exact scheduled times.
// Neither observation proves in-hours playback or clears earlier failures.

/** Each entry is one camstreamer embed and the operator's published hours. */
export const PUBLISHED_STREAM_HOURS = Object.freeze([
  Object.freeze({
    camstreamerId: "yPpbEyLAB0qTEviDanrvK7qV2jmPqxfh8DtYYF6K",
    label: "Sunrise Park — Sunrise Base Live",
    timeZone: "America/Phoenix",
    open: "06:30",
    close: "18:30",
    months: Object.freeze([11, 12, 1, 2, 3, 4]),
    source: "https://sunrise.ski/winter/trails-and-camera/ (read 2027-01-01)",
  }),
  Object.freeze({
    camstreamerId: "R71P21FF2bgBuDND103MQxOHShh6dAEZtC5hDAWA",
    label: "Sunrise Park — Sunrise Peak Live",
    timeZone: "America/Phoenix",
    open: "06:30",
    close: "18:30",
    months: Object.freeze([11, 12, 1, 2, 3, 4]),
    source: "https://sunrise.ski/winter/trails-and-camera/ (read 2027-01-01)",
  }),
]);

/** Minutes after the published opening still treated as off-hours (a stream starts a few seconds to minutes late). */
export const OPEN_GRACE_MINUTES = 15;
/** How far from the scheduled close a served stream may have ended and still be the normal end of the day. */
export const END_TOLERANCE_MINUTES = 20;

/** Pure. The id in a `camstreamer.com/embed/<id>` URL; null for anything else. */
export function camstreamerEmbedId(embedUrl) {
  if (!isCamstreamerUrl(embedUrl)) return null;
  const m = new URL(embedUrl).pathname.match(/^\/embed\/([A-Za-z0-9_-]+)\/?$/);
  return m ? m[1] : null;
}

/** Pure. The published-hours entry for a cam's embed URL, or null. */
export function publishedHoursFor(embedUrl, table = PUBLISHED_STREAM_HOURS) {
  const id = camstreamerEmbedId(embedUrl);
  if (!id) return null;
  return table.find((h) => h.camstreamerId === id) ?? null;
}

function hhmm(text) {
  const m = /^(\d{2}):(\d{2})$/.exec(text ?? "");
  if (!m) throw new Error(`bad HH:MM "${text}"`);
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Pure. Wall-clock parts of `date` in an IANA time zone: { year, month, day, minutes }. */
export function zonedParts(date, timeZone) {
  const parts = {};
  for (const p of new Intl.DateTimeFormat("en-US", {
    timeZone,
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
  }).formatToParts(date)) {
    if (p.type !== "literal") parts[p.type] = Number(p.value);
  }
  return { year: parts.year, month: parts.month, day: parts.day, minutes: parts.hour * 60 + parts.minute };
}

/** Pure. The instant (ms) when the wall clock in `timeZone` reads `minutes` after midnight on y-m-d. */
export function zonedWallTimeToUtc(year, month, day, minutes, timeZone) {
  const wall = Date.UTC(year, month - 1, day, 0, minutes);
  const offsetAt = (t) => {
    const z = zonedParts(new Date(t), timeZone);
    return Date.UTC(z.year, z.month - 1, z.day, 0, z.minutes) - Math.floor(t / 60000) * 60000;
  };
  let t = wall - offsetAt(wall);
  t = wall - offsetAt(t);
  return t;
}

// Only accept an exact instant with an explicit zone. Date.parse alone
// accepts a host-local time, rolls over impossible dates and drops sub-ms digits.
function matchesScheduleTime(value, expected) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:00(?:\.0+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return false;
  if (Date.parse(value) !== expected) return false;
  const wall = value.slice(0, 19);
  const date = new Date(wall + "Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(wall);
}

// An upcoming stream also says LIVE_STREAM_OFFLINE. Read only its primary
// player object so unrelated clips elsewhere on the page cannot earn a skip.
function scheduledBeforeOpening(html, videoId, hours, now) {
  const { year, month, day, minutes } = zonedParts(now, hours.timeZone);
  const open = hhmm(hours.open);
  // Unlike a past close, this broadcast belongs to today. No opening grace.
  if (!hours.months.includes(month) || minutes >= open) return false;

  // Conflicting assignments can also use window["ytInitialPlayerResponse"].
  if (/\[\s*["']ytInitialPlayerResponse["']\s*\]\s*=/.test(html)) return false;
  const assignment = /\bytInitialPlayerResponse\s*=\s*/g;
  const match = assignment.exec(html);
  if (!match || html.slice(match.index - 4, match.index) !== "var ") return false;
  const start = assignment.lastIndex;
  const end = html.indexOf("</script>", start);
  if (end < 0 || assignment.test(html)) return false;
  let player;
  try {
    player = JSON.parse(html.slice(start, end).trim().replace(/;$/, ""));
  } catch {
    return false;
  }
  const status = player?.playabilityStatus;
  const video = player?.videoDetails;
  const broadcast = player?.microformat?.playerMicroformatRenderer?.liveBroadcastDetails;
  return status?.status === "LIVE_STREAM_OFFLINE" && status.playableInEmbed === true &&
    video?.videoId === videoId && video.isUpcoming === true && video.isLiveContent === true &&
    video.isPrivate === false && video.isLive !== true && broadcast?.isLiveNow === false &&
    matchesScheduleTime(broadcast.startTimestamp, zonedWallTimeToUtc(year, month, day, open, hours.timeZone)) &&
    matchesScheduleTime(broadcast.endTimestamp, zonedWallTimeToUtc(year, month, day, hhmm(hours.close), hours.timeZone));
}

/**
 * Pure. True when a failed camstreamer check is the operator's published
 * nightly gap rather than an outage: the check ran outside the published
 * hours, and the stream ended at the most recent scheduled close in a
 * listed month. Anything else is false.
 */
export function isKnownOffHoursEnd(check, hours, now) {
  if (!hours || !check || check.ok || !check.youtubeDead) return false;
  if (check.youtubeReason !== YOUTUBE_ENDED) return false;
  const endedAt = Date.parse(check.streamEndedAt ?? "");
  if (!Number.isFinite(endedAt)) return false;
  const local = zonedParts(now, hours.timeZone);
  const open = hhmm(hours.open);
  const close = hhmm(hours.close);
  const inHours = local.minutes >= open + OPEN_GRACE_MINUTES && local.minutes < close;
  if (inHours) return false;
  // The most recent scheduled close: today's once it has passed, else yesterday's.
  const dayOffset = local.minutes >= close ? 0 : -1;
  const d = new Date(Date.UTC(local.year, local.month - 1, local.day + dayOffset));
  // A pre-opening probe belongs to the previous local day's schedule.
  if (!hours.months.includes(d.getUTCMonth() + 1)) return false;
  const lastClose = zonedWallTimeToUtc(d.getUTCFullYear(), d.getUTCMonth() + 1, d.getUTCDate(), close, hours.timeZone);
  return Math.abs(endedAt - lastClose) <= END_TOLERANCE_MINUTES * 60000;
}

// ─── Step 1: Fetch all cams ─────────────────────────────────────────────

/** PostgREST returns at most this many rows per request, whatever `limit` asks for. */
export const CAMS_PAGE_SIZE = 1000;

/**
 * Every row behind `fetchPage(offset, limit)`, which must return rows in a
 * stable order. The run of 2026-11-21 read 1,000 of 1,044 cams in a single
 * request: the last 44 by id (38 of them active) were never probed, so they
 * kept an old `last_checked_at` and could neither fail nor recover.
 */
export async function fetchAllPaged(fetchPage, pageSize = CAMS_PAGE_SIZE, maxPages = 100) {
  const out = [];
  for (let page = 0; page < maxPages; page++) {
    const rows = await fetchPage(page * pageSize, pageSize);
    if (!Array.isArray(rows)) throw new Error("cams page was not an array");
    out.push(...rows);
    if (rows.length < pageSize) return out;
  }
  throw new Error(`more than ${maxPages} pages of ${pageSize} cams`);
}

async function fetchAllCams() {
  const url = `${SUPABASE_URL}/rest/v1/cams?select=id,name,resort_id,embed_type,embed_url,youtube_id,is_active,auto_disabled,consecutive_failures,still_captured_at&order=id`;
  // Use the service role key (bypasses RLS) rather than the anon key: the
  // "Public cams read" RLS policy restricts anon reads to is_active=true,
  // which would hide auto-disabled cams from every future run and make
  // auto-recovery unreachable in practice.
  return fetchAllPaged(async (offset, limit) => {
    const resp = await fetch(`${url}&limit=${limit}&offset=${offset}`, {
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
      },
    });
    if (!resp.ok) throw new Error(`Supabase cams fetch failed: ${resp.status}`);
    return resp.json();
  });
}

/** resort id → latitude, for the off-season guard. Read-only. */
async function fetchResortLatitudes() {
  const resp = await fetch(`${SUPABASE_URL}/rest/v1/resorts?select=id,lat`, {
    headers: supabaseHeaders(SERVICE_KEY),
  });
  if (!resp.ok) throw new Error(`Supabase resorts fetch failed: ${resp.status}`);
  const rows = await resp.json();
  return new Map(rows.map((r) => [r.id, typeof r.lat === "number" ? r.lat : Number(r.lat)]));
}

// ─── Step 2: Check a single cam ─────────────────────────────────────────

const HEADERS = {
  "User-Agent": "PeakCam/1.0 (https://peakcam.io; contact@peakcam.io) cam-health-check",
  "Accept": "text/html,application/xhtml+xml,image/jpeg,image/png,*/*",
  "Referer": "https://peakcam.io/",
};

const BIG_WHITE_MAX_BYTES = 512 * 1024;
const BIG_WHITE_HEAD_BYTES = 16;

/** Lazy per-run loader for BIG_WHITE_PAGE: one GET, deadline, no redirects, HTML 200, capped body. */
export function createBigWhiteLoader({ fetchImpl = fetch, timeoutMs = 12_000, now = () => new Date() } = {}) {
  let pending = null;
  return () => (pending ??= (async () => {
    try {
      const resp = await fetchImpl(BIG_WHITE_PAGE, {
        method: "GET",
        headers: { ...HEADERS, Accept: "text/html,application/xhtml+xml" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (resp.status !== 200 || resp.redirected || resp.type === "opaqueredirect" || (resp.url && resp.url !== BIG_WHITE_PAGE)) {
        await resp.body?.cancel?.().catch(() => {});
        return { ok: false, error: `big-white listing unavailable (HTTP ${resp.status})` };
      }
      const contentType = (resp.headers.get("content-type") || "").split(";")[0].trim().toLowerCase();
      if (contentType !== "text/html" && contentType !== "application/xhtml+xml") {
        await resp.body?.cancel?.().catch(() => {});
        return { ok: false, error: `big-white listing unexpected content-type (${contentType || "none"})` };
      }
      const at = Date.parse(resp.headers.get("last-modified") || "");
      if (Number.isFinite(at)) {
        const ageDays = Math.floor((now().getTime() - at) / 86_400_000);
        if (ageDays > IMAGE_STALE_DAYS) {
          await resp.body?.cancel?.().catch(() => {});
          return { ok: false, error: `big-white listing stale (${ageDays} days old)` };
        }
      }
      const html = await readTextCapped(resp, { maxBytes: BIG_WHITE_MAX_BYTES, throwOnOverflow: true });
      const frames = parseBigWhiteFrames(html);
      return Object.keys(frames).length > 0
        ? { ok: true, frames }
        : { ok: false, error: "big-white listing returned no frames" };
    } catch (err) {
      return { ok: false, error: `big-white listing unavailable (${classifyFetchError(err).message})` };
    }
  })());
}

/** Read up to `maxBytes` binary bytes from a stream, cancelling promptly and always releasing its lock. */
async function readHeadBytes(stream, maxBytes = BIG_WHITE_HEAD_BYTES) {
  const reader = stream.getReader();
  const out = new Uint8Array(maxBytes);
  let offset = 0;
  let ended = false;
  try {
    while (offset < maxBytes) {
      const { done, value } = await reader.read();
      if (done) {
        ended = true;
        break;
      }
      if (!value || value.byteLength === 0) continue;
      const take = Math.min(maxBytes - offset, value.byteLength);
      out.set(value.subarray(0, take), offset);
      offset += take;
    }
    return out.subarray(0, offset);
  } finally {
    try {
      if (!ended) await reader.cancel();
    } catch {
      // Cancel failures must not mask the read result or skip releaseLock().
    } finally {
      reader.releaseLock();
    }
  }
}

async function checkCam(cam, options) {
  const timeout = 12_000;
  const maxRetries = 2;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const result = await checkCamOnce(cam, timeout, options);
      if (result.ok || attempt === maxRetries) return result;
      // Permanent failures are returned at once; only transient ones (timeout,
      // connection reset, 5xx) get the backoff-and-retry treatment.
      if (result.retryable === false) return result; // TLS / hard DNS — see classifyFetchError
      if (result.status > 0 && result.status < 500) return result; // 4xx = permanent, don't retry
      await sleep(1000 * (attempt + 1)); // backoff
    } catch {
      if (attempt === maxRetries) return { ok: false, status: 0, error: "max retries exceeded" };
      await sleep(1000 * (attempt + 1));
    }
  }
  return { ok: false, status: 0, error: "unreachable" };
}

export async function checkCamOnce(cam, timeout, { fetchImpl = fetch, loadBigWhite, now = () => new Date() } = {}) {
  // YouTube — the watch page says whether the stream is live; oEmbed (does
  // the video exist at all) is only the fallback when that cannot be read.
  if (cam.embed_type === "youtube" && cam.youtube_id) {
    const live = await probeYoutubeLiveness(cam.youtube_id, timeout);
    if (live.verdict === "live") return { ok: true, status: 200, youtubeProbed: true };
    if (live.verdict === "dead") {
      return { ok: false, status: 200, error: live.reason, retryable: false, youtubeDead: true, youtubeProbed: true };
    }
    const oembedUrl = `https://www.youtube.com/oembed?url=https://youtube.com/watch?v=${cam.youtube_id}&format=json`;
    try {
      const resp = await fetch(oembedUrl, {
        headers: HEADERS,
        signal: AbortSignal.timeout(timeout),
      });
      return { ok: resp.ok, status: resp.status, livenessUnknown: true, youtubeProbed: true };
    } catch (err) {
      return { ...failureFromError(err), livenessUnknown: true, youtubeProbed: true };
    }
  }

  if (!cam.embed_url) return { ok: false, status: 0, error: "no URL or youtube_id" };

  // Image cams — GET request (some servers reject HEAD)
  if (cam.embed_type === "image") {
    const bwKey = bigWhiteKey(cam.embed_url);
    let probeUrl = cam.embed_url;
    let redirect = "follow";
    if (bwKey !== null) {
      const listing = await (loadBigWhite ?? createBigWhiteLoader({ fetchImpl, timeoutMs: timeout, now }))();
      if (!listing.ok) {
        return { ok: false, status: 0, inconclusive: true, retryable: false, error: listing.error };
      }
      const resolved = listing.frames && Object.prototype.hasOwnProperty.call(listing.frames, bwKey)
        ? listing.frames[bwKey]
        : null;
      if (typeof resolved !== "string" || bigWhiteKey(resolved) !== bwKey) {
        return { ok: false, status: 0, inconclusive: true, retryable: false, error: `big-white key missing (${bwKey})` };
      }
      probeUrl = resolved;
      redirect = "error";
    }
    try {
      const resp = await fetchImpl(probeUrl, {
        method: "GET",
        headers: { ...HEADERS, "Accept": "image/jpeg,image/png,image/*,*/*" },
        redirect,
        signal: AbortSignal.timeout(timeout),
      });
      if (bwKey !== null && (resp.redirected || resp.type === "opaqueredirect" || (resp.status >= 300 && resp.status < 400) || (resp.url && resp.url !== probeUrl))) {
        await resp.body?.cancel?.().catch(() => {});
        return { ok: false, status: resp.status, error: "big-white: unexpected redirect", retryable: false };
      }
      const contentType = resp.headers.get("content-type") || "";
      const contentLength = parseInt(resp.headers.get("content-length") || "0", 10);
      const lastModified = resp.headers.get("last-modified");
      // Read the body (also prevents a leak) and keep its first bytes: the
      // verdict is on what was served, not on the headers alone.
      let head;
      if (bwKey !== null) {
        if (!resp.ok) {
          await resp.body?.cancel?.().catch(() => {});
          return { ok: false, status: resp.status, contentLength, lastModified, contentType };
        }
        if (!resp.body || typeof resp.body.getReader !== "function") {
          return { ok: false, status: resp.status, contentLength, lastModified, contentType, error: "big-white: missing image body stream", retryable: false };
        }
        head = await readHeadBytes(resp.body, BIG_WHITE_HEAD_BYTES);
      } else {
        head = new Uint8Array(await resp.arrayBuffer()).subarray(0, 16);
      }
      const verdict = imageVerdict({ ok: resp.ok, contentType, lastModified, head, now: now() });
      return {
        ok: verdict.ok,
        status: resp.status,
        contentLength,
        lastModified,
        contentType,
        ...(verdict.error ? { error: verdict.error, retryable: false } : {}),
        ...(verdict.kind === "stale" ? { staleImage: true } : {}),
        ...(verdict.kind === "not_image" ? { notImage: true } : {}),
      };
    } catch (err) {
      // Includes every TLS/certificate failure: fetch never returns a Response
      // for those, so without this they would have been logged as a bare
      // "fetch failed" and retried as if the connection were merely flaky.
      const failed = failureFromError(err);
      if (bwKey !== null && /redirect/i.test(failed.error)) failed.retryable = false;
      return failed;
    }
  }

  // ipcamlive players: ask the provider whether a stream exists. Any trouble
  // with the state endpoint (network, non-200, unreadable body) is "unknown"
  // and falls through to the generic probe — it never counts as a failure.
  const ipcamlive = ipcamliveStateUrl(cam.embed_url);
  if (ipcamlive) {
    let verdict = "unknown";
    try {
      const resp = await fetch(ipcamlive.stateUrl, {
        headers: { ...HEADERS, "Accept": "application/json,*/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeout),
      });
      const text = await resp.text();
      if (resp.ok) verdict = ipcamliveVerdict(text);
    } catch {
      verdict = "unknown";
    }
    if (verdict === "up") return { ok: true, status: 200 };
    // Not retryable: the provider answered, and it will say the same thing a
    // second later.
    if (verdict === "down") return { ok: false, status: 200, error: IPCAMLIVE_NO_STREAM, retryable: false, noStream: true };
  }

  if (cam.embed_type === "iframe" && REQUIRE_PLAYLIST.has(cam.embed_url)) {
    const state = await checkBrownrice(cam.embed_url, fetchImpl);
    if (state === "available") return { ok: true, status: 200 };
    if (state === "unavailable") {
      return { ok: false, status: 0, playlistUnavailable: true, retryable: false, error: "brownrice: playlist unavailable" };
    }
    return { ok: false, status: 0, inconclusive: true, retryable: false, error: "brownrice: playlist unverified" };
  }

  // Brownrice players: ask for the snapshot the site shows as this cam's
  // still. Only "Invalid webcam name" is a verdict; a picture, an error
  // status, any other page or any network trouble is "unknown" and falls
  // through to the generic probe — it never counts as a failure.
  const brownrice = cam.embed_type === "iframe" ? brownriceSnapshotUrl(cam.embed_url) : null;
  if (brownrice) {
    let verdict = "unknown";
    let status = 0;
    try {
      const resp = await fetchImpl(brownrice, {
        headers: { ...HEADERS, "Accept": "image/jpeg,image/png,image/*,*/*" },
        redirect: "follow",
        signal: AbortSignal.timeout(timeout),
      });
      status = resp.status;
      const body = new Uint8Array(await resp.arrayBuffer());
      verdict = brownriceVerdict({ ok: resp.ok, contentType: resp.headers.get("content-type") || "", body });
    } catch {
      verdict = "unknown";
    }
    // Not retryable: the provider answered. `noStream` keeps it under the
    // same off-season rule as an ipcamlive player with no stream.
    if (verdict === "invalid_name") return { ok: false, status, error: BROWNRICE_INVALID_NAME, retryable: false, noStream: true };
  }

  if (cam.embed_type === "iframe" && WETMET_WRAPPER_RE.test(cam.embed_url)) return probeWetmet(cam.embed_url, timeout, fetchImpl);

  // The Las Leñas player can return 200 with audio alone. Require a recent decoded still for recovery.
  if (cam.embed_type === "iframe" && cam.embed_url === "https://tv.streamcasthd.com/live-stream-video-widget/laslenas") {
    const capturedAt = typeof cam.still_captured_at === "string" ? Date.parse(cam.still_captured_at) : NaN;
    const ageMs = now().getTime() - capturedAt;
    if (!Number.isFinite(ageMs) || ageMs < 0 || ageMs > 7_200_000) {
      const why = !Number.isFinite(ageMs) ? "missing/invalid" : ageMs < 0 ? "future" : "stale (>2h)";
      return { ok: false, status: 0, inconclusive: true, retryable: false, error: `streamcasthd: ${why} still_captured_at` };
    }
  }

  // iframe / link — GET request with proper headers
  const camstreamer = isCamstreamerUrl(cam.embed_url);
  try {
    const resp = await fetchImpl(cam.embed_url, {
      method: "GET",
      headers: camstreamer ? { ...HEADERS, ...YOUTUBE_HEADERS, Referer: HEADERS.Referer } : HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(timeout),
    });
    const body = await resp.text();
    const ok = resp.status >= 200 && resp.status < 400;
    if (!ok || !camstreamer) return { ok, status: resp.status };

    // camstreamer: the page is up; is the YouTube stream behind it live? No id
    // or no readable verdict keeps the HTTP result and counts nothing.
    const videoId = youtubeIdFromEmbedPage(resp.url, body);
    if (!videoId) return { ok, status: resp.status, livenessUnknown: true, youtubeProbed: true };
    const live = await probeYoutubeLiveness(videoId, timeout, {
      fetchImpl, hours: publishedHoursFor(cam.embed_url), now,
    });
    if (live.verdict === "scheduled") {
      return {
        ok: false, status: resp.status, inconclusive: true, retryable: false, youtubeProbed: true,
        error: "camstreamer: scheduled before opening",
      };
    }
    if (live.verdict === "dead") {
      return {
        ok: false,
        status: resp.status,
        error: `camstreamer → ${live.reason} (${videoId})`,
        retryable: false,
        youtubeDead: true,
        youtubeProbed: true,
        youtubeReason: live.reason,
        streamEndedAt: live.endedAt ?? null,
      };
    }
    return { ok, status: resp.status, youtubeProbed: true, ...(live.verdict === "unknown" ? { livenessUnknown: true } : {}) };
  } catch (err) {
    return failureFromError(err);
  }
}

/**
 * Pure. When the watch page is a live stream that is no longer broadcasting,
 * the instant it ended (ISO string from liveBroadcastDetails.endTimestamp);
 * null otherwise. A stream that is still live also carries an endTimestamp
 * (its scheduled end), so that one is ignored.
 */
export function youtubeStreamEnd(html) {
  if (typeof html !== "string" || !html) return null;
  const m = html.match(/"liveBroadcastDetails":\{([^{}]*)\}/);
  if (!m) return null;
  if (!/"isLiveNow":false/.test(m[1])) return null;
  const end = m[1].match(/"endTimestamp":"([^"]+)"/);
  if (!end || !Number.isFinite(Date.parse(end[1]))) return null;
  return end[1];
}

// A single GET. Only listed camstreamer embeds can return "scheduled".
async function probeYoutubeLiveness(videoId, timeout, { fetchImpl = fetch, hours, now } = {}) {
  try {
    const resp = await fetchImpl(`https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`, {
      headers: YOUTUBE_HEADERS,
      redirect: "follow",
      signal: AbortSignal.timeout(timeout),
    });
    const html = await resp.text();
    if (!resp.ok) return { verdict: "unknown", reason: null };
    const live = youtubeLiveness(html);
    if (hours && live.reason === YOUTUBE_ENDED && scheduledBeforeOpening(html, videoId, hours, now())) {
      return { verdict: "scheduled" };
    }
    return { ...live, endedAt: youtubeStreamEnd(html) };
  } catch {
    return { verdict: "unknown", reason: null };
  }
}

// ─── Step 3: Update last_checked_at ─────────────────────────────────────

// Keep the actual probe result independent from the disable counter. A
// seasonal outage is offline even when it does not count towards disabling.
export function computeProbePatch(cam, isAlive, options) {
  const result = computeCamUpdate(cam, isAlive, options);
  // A stream that ended at the operator's published close and was checked
  // before the next opening (isKnownOffHoursEnd) says nothing about whether
  // the cam works during its hours, so it leaves last_probe_ok as it was.
  // Without this, the daily run (always outside Sunrise's hours) would mark
  // the row offline every morning and camLive() would hide a working cam.
  if (options?.offHours && !isAlive) return result;
  if (cam.is_active || cam.auto_disabled) result.body.last_probe_ok = isAlive;
  return result;
}

async function updateCamStatus(cam, isAlive, options) {
  // Auto-disable a cam after DISABLE_THRESHOLD consecutive failures; auto-recover
  // it once it comes back alive. Manually disabled cams are never touched.
  const { body, transition } = computeProbePatch(cam, isAlive, options);

  // A manual disable during a probe must win over automatic recovery.
  const resp = await fetch(
    `${SUPABASE_URL}/rest/v1/cams?id=eq.${cam.id}&is_active=eq.${cam.is_active}&auto_disabled=eq.${cam.auto_disabled}`,
    {
      method: "PATCH",
      headers: {
        apikey: SERVICE_KEY,
        Authorization: `Bearer ${SERVICE_KEY}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify(body),
    }
  );
  if (!resp.ok) {
    const text = await resp.text();
    throw new Error(`cam status update failed (${resp.status}): ${text}`);
  }
  return transition;
}

// ─── Main ───────────────────────────────────────────────────────────────

async function main() {
  assertRunnable();
  console.log("[cam-health] Starting cam health check...\n");

  const cams = await fetchAllCams();
  console.log(`[cam-health] Found ${cams.length} cams in database\n`);

  // Off-season guard: a southern-hemisphere cam with no stream in November is
  // closed for the summer, not broken. If the latitudes cannot be read the
  // guard is off and every resort counts as in season.
  let latByResort = new Map();
  try {
    latByResort = await fetchResortLatitudes();
  } catch (err) {
    console.error(`[cam-health] WARN off-season guard disabled: ${err.message}`);
  }
  const now = new Date();
  let offSeasonDark = 0;
  let offHoursDark = 0;
  let missingPlaylists = 0;
  const reasons = { youtubeDead: 0, staleImage: 0, notImage: 0, livenessUnknown: 0 };

  const results = { working: [], dead: [] };
  const deadDetail = new Map(); // cam.id → why, for the summary
  const byType = {};
  let disabledCount = 0;
  let recoveredCount = 0;
  let tlsCount = 0;
  let inconclusiveCount = 0;
  const loadBigWhite = createBigWhiteLoader({ now: () => now });

  for (const cam of cams) {
    const type = cam.embed_type || "unknown";
    if (!byType[type]) byType[type] = { working: 0, dead: 0 };

    const check = await checkCam(cam, { loadBigWhite });
    if (check.inconclusive) {
      inconclusiveCount++;
      console.log(`  SKIP [${type}] ${cam.name} — ${check.error || "inconclusive"}`);
      await sleep(probeDelayMs(check));
      continue;
    }

    if (check.ok) {
      results.working.push(cam);
      byType[type].working++;
      console.log(`  OK   [${type}] ${cam.name} (${check.status})${check.livenessUnknown ? " — liveness unknown, judged on HTTP status only" : ""}`);
    } else {
      results.dead.push(cam);
      byType[type].dead++;
      if (check.errorKind === "tls") tlsCount++;
      const detail = (check.error || `HTTP ${check.status}`) + (check.livenessUnknown ? " (liveness unknown)" : "");
      deadDetail.set(cam.id, detail);
      console.log(`  DEAD [${type}] ${cam.name} — ${detail}`);
    }

    if (check.livenessUnknown) reasons.livenessUnknown++;
    if (!check.ok) {
      if (check.youtubeDead) reasons.youtubeDead++;
      if (check.staleImage) reasons.staleImage++;
      if (check.notImage) reasons.notImage++;
    }

    // Seasonal darkness (no ipcamlive stream, a still that stopped updating)
    // at an off-season resort is expected: record the check but do not count
    // it toward the auto-disable threshold. See countsTowardDisable().
    // A camstreamer stream that ended at the operator's published closing time,
    // checked before the next opening, is not counted either (see
    // isKnownOffHoursEnd()).
    const hours = publishedHoursFor(cam.embed_url);
    const countFailure = countsTowardDisable(check, latByResort.get(cam.resort_id), now, hours);
    if (!check.ok && !countFailure) {
      if (check.playlistUnavailable) {
        missingPlaylists++;
        console.log(`  ....  keeping retry or operator link during playlist outage: ${cam.name}`);
      } else if (isKnownOffHoursEnd(check, hours, now)) {
        offHoursDark++;
        console.log(`  ....  outside published hours (${hours.open}–${hours.close} ${hours.timeZone}), stream ended at the scheduled close, not counted: ${cam.name}`);
      } else {
        offSeasonDark++;
        console.log(`  ....  off-season, not counted toward auto-disable: ${cam.name}`);
      }
    }

    // Update last_checked_at, tally consecutive failures, and auto-disable/recover
    try {
      const offHours = !check.ok && isKnownOffHoursEnd(check, hours, now);
      const transition = await updateCamStatus(cam, check.ok, { countFailure, offHours });
      if (transition === "disabled") {
        disabledCount++;
        console.log(`  ⛔  Auto-disabled ${cam.name} after ${DISABLE_THRESHOLD} consecutive failures`);
      } else if (transition === "recovered") {
        recoveredCount++;
        console.log(`  ✅  Auto-recovered ${cam.name}`);
      }
    } catch (err) {
      console.error(`  WARN Could not update cam status for ${cam.name}: ${err.message}`);
    }

    // Rate-limit courtesy. A check that loaded a YouTube watch page waits
    // longer: a few hundred of those a run, about one a second.
    await sleep(probeDelayMs(check));
  }

  // ─── Summary ────────────────────────────────────────────────────────
  console.log("\n─── Summary ───────────────────────────────────────────");
  console.log(`Total cams:  ${cams.length}`);
  console.log(`Working:     ${results.working.length}`);
  console.log(`Dead:        ${results.dead.length}`);
  console.log("");

  for (const [type, counts] of Object.entries(byType)) {
    console.log(`  ${type}: ${counts.working} working, ${counts.dead} dead`);
  }

  if (results.dead.length > 0) {
    console.log("\n─── Dead Cams ─────────────────────────────────────────");
    for (const cam of results.dead) {
      const url = cam.youtube_id
        ? `youtube:${cam.youtube_id}`
        : cam.embed_url || "(no url)";
      console.log(`  ${cam.name} — ${url} (${deadDetail.get(cam.id) ?? "unknown"})`);
    }
  }

  console.log(
    `\n[cam-health] Done. ${results.working.length}/${cams.length} cams healthy.`
  );
  console.log(
    `[cam-health] ${disabledCount} disabled this run, ${recoveredCount} recovered, ${tlsCount} failing TLS, ${offSeasonDark} off-season with no stream (not counted), ${offHoursDark} outside published stream hours (not counted), ${missingPlaylists} unavailable playlists (not counted), ${inconclusiveCount} inconclusive`
  );
  console.log(
    `[cam-health] Dead by rule: ${reasons.youtubeDead} YouTube stream ended/unavailable, ${reasons.staleImage} image frame older than ${IMAGE_STALE_DAYS} days, ${reasons.notImage} image URL not serving an image; ${reasons.livenessUnknown} YouTube liveness unknown (HTTP status only)`
  );
}

// Only run main() when this file is executed directly (e.g.
// `node scripts/cam-health-check.mjs`), not when it's imported as a
// module (e.g. by scripts/cam-health-check.test.mjs) — an import must
// never have the side effect of hitting the live database.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("[cam-health] Fatal:", err.message);
    process.exit(1);
  });
}
