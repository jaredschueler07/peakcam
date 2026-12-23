#!/usr/bin/env tsx
/**
 * cam-capture-stills — two jobs in one pass over the cams table.
 *
 * 1. Latest frame (migration 022). For every click-to-play cam that has no
 *    provider-published still, grab one frame, store it in Supabase Storage
 *    (bucket `cam-stills`, path <camId>/<stamp>.jpg) and point cams.still_url
 *    at it. lib/cam-preview.ts can only derive a still for providers with a
 *    snapshot endpoint; HLS/iframe-only players (wetmet, skicooper,
 *    streamcasthd, rtsp.me, Verkada, camstreamer, …) left the card empty.
 *
 * 2. History archive (migration 024). For every cam with
 *    cams.archive_allowed = true — PeakCam-captured cams plus operator-public
 *    snapshot endpoints and image feeds, see docs/cams/still-archive-policy.md —
 *    store the same frame a second time under archive/<camId>/<iso>.jpg and
 *    insert a cam_stills row carrying the resort's latest 24 h number. A frame
 *    taken while that number is >= 6 in. is a storm `keeper`. Retention has
 *    three tiers (lib/cam-timeline.ts selectPrune): every frame for 48 h, then
 *    one frame per 6 h bucket (keeper preferred) to 30 days, keepers to a year;
 *    the rest is deleted, object first, then row. The site reads the archive
 *    through the cam_still_timeline view (lib/supabase.ts getCamTimeline).
 *
 * Rules:
 *   - Provider stills are never replaced on the card: cams.still_url is only
 *     written for cams where providerStill(cam) is null.
 *   - A frame is stored (either job) only when it passes the blank-frame check
 *     (not near-uniform, not near-black). A cam that is offline or dark now
 *     keeps its last good still; the archive simply has a gap.
 *   - Nothing provider-specific is persisted except the method name; signed
 *     stream URLs are used only for the current capture.
 *   - Latest-frame objects older than RETENTION_DAYS are deleted per cam so
 *     the <camId>/ prefix stays bounded; the archive/ prefix is pruned by row.
 *   - Cadence: the job runs every 15 min (900 s) for the archive. A cam that
 *     only needs a latest frame (no archive_allowed) is still captured once per
 *     LATEST_INTERVAL_MS, so the heavy HLS grabs keep their 6 h rhythm.
 *   - Work per run is bounded by the cam count: one capture and one upload
 *     per cam, one prune query set (expired rows, limit 1000, plus the
 *     thinning band behind the 48 h edge, PRUNE_LOOKBACK_DAYS deep).
 *
 * Usage: npx tsx scripts/cam-capture-stills.ts [--dry-run] [--only <slug|cam-id>[,...]] [--concurrency 4]
 *        [--no-archive] [--force-latest] [--prune-lookback-days N] [--prune-only]
 * Needs: Docker and a pinned PEAKCAM_MEDIA_IMAGE, .env.local with NEXT_PUBLIC_SUPABASE_URL and
 * SUPABASE_SERVICE_ROLE_KEY. Scheduled via com.peakcam.cam-stills.plist every
 * 15 min (StartInterval 900, see docs/cams/still-archive-policy.md).
 */
import { providerImage, snapshotRedirect } from "./camera-media.js";
import cameraOrigins from "../lib/cam-frame-origins.json";
import mediaOrigins from "./data/camera-previews/media-origins.json";
import { publicHttps } from "../lib/public-https.js";
import { agencyImage, ROAD_CAM_AGENCIES } from "../lib/stations/road-cams.js";
import { mediaCommand } from "./media-sandbox.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  execFile,
  type ChildProcess,
  type ExecFileOptionsWithBufferEncoding,
  type ExecFileOptionsWithStringEncoding,
} from "node:child_process";
import { fileURLToPath } from "node:url";
import type { Cam } from "../lib/types.js";
import { providerStill } from "../lib/cam-preview.js";
import { ARCHIVE_RETENTION_DAYS, PRUNE_LOOKBACK_DAYS, archivePath, isKeeper, pruneWindow, selectPrune, type PruneRow } from "../lib/cam-timeline.js";
import { fetchPagedRest, loadEnv, readTextCapped, supabaseHeaders } from "./rest-helpers.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// ─── env ─────────────────────────────────────────────────────────────────
loadEnv(path.join(ROOT, ".env.local")); loadEnv(path.join(ROOT, ".env"));
const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY;
// Only a real run needs the keys: the unit test imports the pure helpers
// (frameStats, isBlankFrame) and must load with no env at all.
const invokedDirectly = !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (invokedDirectly && (!SUPABASE_URL || !SERVICE_KEY)) { console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }
const sb = supabaseHeaders(SERVICE_KEY ?? "");

const args = process.argv.slice(2);
const DRY = args.includes("--dry-run");
const ONLY = args.includes("--only") ? new Set((args[args.indexOf("--only") + 1] ?? "").split(",")) : null;
if (ONLY?.has("")) throw new Error("--only requires camera IDs or resort slugs");
const CONCURRENCY = Number(args.includes("--concurrency") ? args[args.indexOf("--concurrency") + 1] : 4) || 4;
const NO_ARCHIVE = args.includes("--no-archive");
/** Capture latest-only cams even when their still is fresher than LATEST_INTERVAL_MS. */
const FORCE_LATEST = args.includes("--force-latest");
/** Skip captures; only run the archive prune (catch-up after downtime). */
const PRUNE_ONLY = args.includes("--prune-only");
/** Days behind the 48 h edge to re-thin; `--prune-lookback-days 30` is a full pass. */
const PRUNE_LOOKBACK_DAYS_ARG = Number(args.includes("--prune-lookback-days") ? args[args.indexOf("--prune-lookback-days") + 1] : PRUNE_LOOKBACK_DAYS) || PRUNE_LOOKBACK_DAYS;
const BUCKET = "cam-stills";
/** Latest-only cams (no archive) are re-captured at most this often; 5 min slack under 6 h so a 900 s schedule hits every 6 h run. */
const LATEST_INTERVAL_MS = 6 * 3_600_000 - 5 * 60_000;
/** Latest-frame objects (<camId>/ prefix) kept per cam. The archive/ prefix has its own retention in lib/cam-timeline.ts. */
const RETENTION_DAYS = 7;
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36";
const FFMPEG = "ffmpeg";
const FFPROBE = "ffprobe";
const MAX_WIDTH = 1280;
const SB_REST_TIMEOUT_MS = 30_000;
const SB_UPLOAD_TIMEOUT_MS = 60_000;
const MAX_HTML_BYTES = 2 * 1024 * 1024;
const MAX_IMAGE_BYTES = 15 * 1024 * 1024;

export const activeChildren = new Set<ChildProcess>();

export function killActiveChildren(children: Iterable<Pick<ChildProcess, "kill">> = activeChildren): number {
  let killed = 0;
  for (const child of children) {
    try {
      if (child.kill("SIGKILL")) killed++;
    } catch {
      // Child already exited.
    }
  }
  return killed;
}

function execTracked(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithBufferEncoding,
): Promise<{ stdout: Buffer; stderr: Buffer }>;
function execTracked(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithStringEncoding | Record<string, unknown>,
): Promise<{ stdout: string; stderr: string }>;
function execTracked(
  file: string,
  args: readonly string[],
  options: ExecFileOptionsWithBufferEncoding | ExecFileOptionsWithStringEncoding | Record<string, unknown>,
): Promise<{ stdout: string | Buffer; stderr: string | Buffer }> {
  return new Promise((resolve, reject) => {
    const cmd = mediaCommand(file, args);
    const child = execFile("docker", cmd.args, { ...options, env: cmd.env } as ExecFileOptionsWithStringEncoding, (err, stdout, stderr) => {
      activeChildren.delete(child);
      if (err) {
        const enriched = err as Error & { stdout?: string | Buffer; stderr?: string | Buffer };
        if (!enriched.stderr && stderr) enriched.stderr = stderr;
        reject(enriched);
      } else {
        resolve({ stdout, stderr });
      }
    });
    activeChildren.add(child);
  });
}

/**
 * Hard wall-clock deadline for one run. launchd triggers every 900 s (15 min)
 * and never starts a second instance while one is alive; a healthy run over
 * ~570 cams at concurrency 4 takes ~15–17 min, so 30 min is nearly 2×
 * headroom. On expiry the run logs the cams still in flight and exits 3, and
 * launchd starts a fresh run at the next interval instead of every run
 * queueing behind one wedged child or socket (2026-11-07: 13 h 37 m).
 *
 * There is deliberately no per-cam Promise.race deadline: abandoning a
 * promise does not stop the ffmpeg child or the upload behind it, which
 * would keep writing after the cam was counted as failed. Each step is
 * bounded instead (fetches by AbortSignal.timeout, ffmpeg/ffprobe by an
 * execFile timeout with SIGKILL), so one cam costs at most ~7 min worst case.
 */
export const RUN_WATCHDOG_MS = 30 * 60_000;

type CamRow = Cam & { resorts?: { slug: string } | null };
type Capture = { file: string; source: string } | { error: string; source: string };

// ─── network + deadline helpers ──────────────────────────────────────────
// The media origin list is reviewed in source control, never built from
// the live feed. Apply it again to embedded posters, playlists and segments.
const reviewedOrigins = new Set([...cameraOrigins, ...mediaOrigins]);
export function approvedMedia(target: URL): boolean {
  if (target.protocol !== "https:" || target.username || target.password) return false;
  if (reviewedOrigins.has(target.origin) || providerImage(target)) return true;
  if (target.origin === "https://storage.googleapis.com") return /^\/prism-cam-\d+\/[\w-]+\.jpg$/.test(target.pathname);
  if (target.origin === "https://s3-us-west-2.amazonaws.com") return /^\/skisilverstar\.webcams\/webcams\/[\w-]+\.jpg$/.test(target.pathname);
  return agencyImage("caltrans", target.href);
}
export async function get(url: string, opts: { referer?: string; redirect?: "manual" | "snapshot"; maxBytes?: number } = {}) {
  const target = new URL(url);
  if (target.port && !["skicooper.com:8443", "tv.streamcasthd.com:3895"].includes(target.host)) throw new Error("Unsupported media port");
  if (!approvedMedia(target)) throw new Error("Unapproved media source");
  const signal = AbortSignal.timeout(20_000);
  const maxBytes = opts.maxBytes ?? MAX_HTML_BYTES;
  const headers: Record<string, string> = { "User-Agent": UA };
  if (opts.referer) headers.Referer = new URL(opts.referer).origin + "/";
  // Bryce publishes ~25 MB MPEG-TS segments. A bounded prefix contains the first keyframe.
  if (target.origin === "https://stream.resortcams.com" && /^\/live\/bryceresort\.stream\/[\w.-]+\.ts$/.test(target.pathname)) {
    headers.Range = "bytes=0-4194303";
  }
  let response = await publicHttps.bytes(target, {
    headers,
    signal, maxBytes,
  });
  if (opts.redirect === "snapshot" && [301, 302].includes(response.status) && response.location) {
    const next = new URL(response.location, target);
    if (!snapshotRedirect(target, next)) throw new Error("Media redirect blocked");
    response = await publicHttps.bytes(next, { headers: { "User-Agent": UA }, signal, maxBytes });
  }
  const { status, type, data, location } = response;
  // Player metadata is read manually. No playlist, segment or second CDN redirect.
  if (status >= 300 && status < 400 && opts.redirect !== "manual") throw new Error("Media redirect blocked");
  return new Response(status === 204 || status === 304 || status === 205 ? null : new Uint8Array(data), {
    status, headers: { "content-type": type, ...(location ? { location } : {}) },
  });
}
function sbFetch(url: string, init: RequestInit = {}, timeoutMs = SB_REST_TIMEOUT_MS) {
  return fetch(url, {
    ...init, redirect: "error",
    headers: { ...sb, ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(timeoutMs),
  });
}
export function formatWatchdogMessage(inFlight: Iterable<string>, watchdogMs = RUN_WATCHDOG_MS): string {
  const cams = [...inFlight];
  const mins = Math.round(watchdogMs / 60_000);
  const tail = cams.length ? ` (in flight: ${cams.join(", ")})` : " (no cams in flight)";
  return `[cam-stills] watchdog: run exceeded ${mins} min, exiting${tail}`;
}
/** First HLS manifest a player page references. Angelcam and friends write it into a JS string with \uXXXX and \/ escapes, so decode those first. */
export const m3u8In = (html: string) => {
  const text = html.replace(/\\u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16))).replace(/\\\//g, "/");
  return text.match(/https?:\/\/[^"'\s<>\\]+\.m3u8[^"'\s<>\\]*/)?.[0] ?? null;
};
export const ogImage = (html: string) =>
  html.match(/<meta[^>]+(?:property|name)=["'](?:og:image|twitter:image)["'][^>]+content=["']([^"']+)["']/i)?.[1]
  ?? html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+(?:property|name)=["'](?:og:image|twitter:image)["']/i)?.[1] ?? null;

// ─── frame capture ───────────────────────────────────────────────────────
export function ffmpegFrameArgs(input: string, out: string, format: "jpeg_pipe" | "png_pipe" | "mpegts" | "mov"): string[] {
  if (!path.isAbsolute(input) || !path.isAbsolute(out)) throw new Error("Local media required");
  return ["-y", "-loglevel", "error", "-nostdin", "-f", format, "-i", input, "-frames:v", "1", "-vf", `scale='min(${MAX_WIDTH},iw)':-2`, "-q:v", "4", out];
}

async function decode(data: Buffer, out: string, format: Parameters<typeof ffmpegFrameArgs>[2]) {
  const raw = out + ".raw";
  fs.writeFileSync(raw, data, { flag: "wx" });
  try {
    await execTracked(FFMPEG, ffmpegFrameArgs(raw, out, format), { timeout: 60_000, killSignal: "SIGKILL" });
  } finally { fs.rmSync(raw, { force: true }); }
}

async function downloadImage(url: string, out: string, referer?: string) {
  // This legacy alias redirects through the canonical Webcam.io endpoint.
  if (url === "https://assets1.webcam.io/w/9kAoxz/latest.jpg") url = "https://webcam.io/webcams/9kAoxz/latest.jpg";
  const res = await get(url, { referer, redirect: "snapshot", maxBytes: MAX_IMAGE_BYTES });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer()); // Already bounded by publicHttps.bytes.
  if (buf.length < 2_000) throw new Error("Short image");
  if (buf.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return decode(buf, out, "jpeg_pipe");
  if (buf.subarray(0, 8).equals(Buffer.from("89504e470d0a1a0a", "hex"))) return decode(buf, out, "png_pipe");
  throw new Error("Unsupported image format");
}

// Ski Cooper publishes independent, unencrypted fragmented MP4. Keep both
// pieces in the same camera directory and session, with one shared byte cap.
async function cooperFrame(playlist: URL, text: string, last: string, out: string) {
  const maps = text.split(/\r?\n/).filter(line => line.startsWith("#EXT-X-MAP:"));
  const init = maps[0]?.match(/^#EXT-X-MAP:URI="([a-zA-Z0-9]{12}_video1_init\.mp4\?session=[\w.-]+)"$/)?.[1];
  const segment = last.match(/^([a-zA-Z0-9]{12})_video1_seg\d+\.mp4\?session=[\w.-]+$/);
  if (playlist.origin !== "https://skicooper.com:8443" ||
      !/^\/(?:ridge|stake|top_mtn)\/video1_stream\.m3u8$/.test(playlist.pathname) ||
      maps.length !== 1 || !init || !segment || !init.startsWith(segment[1] + "_video1_") ||
      [init, last].some(name => new URL(name, playlist).search !== playlist.search)) {
    throw new Error("Unsupported playlist");
  }
  const part = async (file: string, maxBytes: number) => {
    const res = await get(new URL(file, playlist).href, { maxBytes });
    if (!res.ok) throw new Error("Fragment unavailable");
    return Buffer.from(await res.arrayBuffer());
  };
  const header = await part(init, MAX_HTML_BYTES);
  if (header.toString("ascii", 4, 8) !== "ftyp") throw new Error("Expected MP4 header");
  const media = await part(last, MAX_IMAGE_BYTES - header.length);
  if (!["moof", "styp"].includes(media.toString("ascii", 4, 8))) throw new Error("Expected MP4 fragment");
  return decode(Buffer.concat([header, media]), out, "mov");
}

// FFmpeg receives only a local file. It never parses a manifest or obtains network access.
export async function streamFrame(url: string, out: string, referer?: string) {
  let playlist = new URL(url);
  for (let depth = 0; depth < 2; depth++) {
    const res = await get(playlist.href, { referer });
    if (!res.ok) throw new Error(`Playlist HTTP ${res.status}`);
    const text = (await res.text()).trim();
    if (!text.startsWith("#EXTM3U") || /^#EXT-X-(KEY|SESSION-KEY|BYTERANGE):/m.test(text)) throw new Error("Unsupported playlist");
    const items = text.split(/\r?\n/).map(line => line.trim()).filter(line => line && !line.startsWith("#"));
    if (!items.length) break;
    if (/^#EXT-X-MAP:/m.test(text)) return cooperFrame(playlist, text, items.at(-1)!, out);
    if (/^#EXT-X-STREAM-INF:/m.test(text)) {
      playlist = new URL(items[0], playlist);
      continue;
    }
    const segment = await get(new URL(items.at(-1)!, playlist).href, { referer, maxBytes: MAX_IMAGE_BYTES });
    if (!segment.ok) throw new Error("Segment unavailable");
    const data = Buffer.from(await segment.arrayBuffer());
    if (data[0] !== 0x47 || data[188] !== 0x47 || data[376] !== 0x47) throw new Error("Expected MPEG-TS");
    return decode(data, out, "mpegts");
  }
  throw new Error("Unsupported playlist depth");
}

/** Resolve a stream or poster for a player we know, then grab a frame. */
async function capture(cam: CamRow, out: string): Promise<Capture> {
  const url = cam.embed_url ?? "";
  let player: URL;
  try { player = new URL(url); } catch { return { error: "bad url", source: "none" }; }
  const host = player.hostname;
  const viaStream = async (src: string, source: string, referer?: string): Promise<Capture> => { await streamFrame(src, out, referer); return { file: out, source }; };
  try {
    if (player.origin === "https://watch.hdrelay.io" && player.pathname === "/player.html") {
      const id = player.searchParams.get("cam");
      if (!id || !/^cam_[\w-]{1,100}$/.test(id)) throw new Error("Invalid HD Relay camera");
      await downloadImage(`https://watch.hdrelay.io/api/public/poster/${id}`, out);
      return { file: out, source: "poster" };
    }
    if (host === "api.wetmet.net") {
      const res = await get(url);
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return { error: `wetmet HTTP ${res.status}`, source: "hls" }; }
      const html = await readTextCapped(res, { maxBytes: MAX_HTML_BYTES }); const v = html.match(/vurl\s*=\s*['"]([^'"]+)['"]/)?.[1];
      if (v === "https://wms-prod-4.wetmet.net/vod/rolled.mp4") {
        // The player also publishes a per-camera thumbnail. Never record the shared video.
        const poster = html.match(/https:\/\/s3\.amazonaws\.com\/images\.repo\.mh\.wetmet\.net\/[\d-]+\/current_thumbnail\.jpg(?=["'])/)?.[0];
        if (!poster) throw new Error("WetMet returned a placeholder");
        await downloadImage(poster, out);
        return { file: out, source: "poster" };
      }
      return v ? await viaStream(v, "hls") : { error: "no vurl in frame.php", source: "hls" };
    }
    if (host === "skicooper.com") {
      const camera = player.pathname.match(/^\/(ridge|stake|top_mtn)\/?$/)?.[1];
      if (!camera) throw new Error("Unknown Ski Cooper camera");
      return await viaStream(`https://skicooper.com:8443/${camera}/index.m3u8?cookieCheck=1`, "hls");
    }
    if (host === "tv.streamcasthd.com") {
      const res = await get(url);
      if (!res.ok) { await res.body?.cancel().catch(() => {}); return { error: `streamcasthd HTTP ${res.status}`, source: "hls" }; }
      const html = await readTextCapped(res, { maxBytes: MAX_HTML_BYTES });
      return await viaStream(m3u8In(html) ?? `https://tv.streamcasthd.com:3895/live/${url.split("/").filter(Boolean).pop()}live.m3u8`, "hls");
    }
    if (host === "rtsp.me") {
      const id = url.split("/").filter(Boolean).pop(); const ref = `https://rtsp.me/embed/${id}/`;
      const tokRes = await get(`https://rtsp.me/api/embed/${id}/token`, { referer: ref });
      if (!tokRes.ok) { await tokRes.body?.cancel().catch(() => {}); return { error: `rtsp.me token HTTP ${tokRes.status}`, source: "poster" }; }
      const tok = JSON.parse(await readTextCapped(tokRes, { maxBytes: MAX_HTML_BYTES, throwOnOverflow: true })) as { url: string; token: string };
      if (!["https://mi.rtsp.me", "https://ny.rtsp.me"].includes(tok.url)) throw new Error("Unapproved rtsp.me region");
      const dRes = await get(`${tok.url}/token/${encodeURIComponent(tok.token)}`, { referer: ref });
      if (!dRes.ok) { await dRes.body?.cancel().catch(() => {}); return { error: `rtsp.me stream HTTP ${dRes.status}`, source: "poster" }; }
      const d = JSON.parse(await readTextCapped(dRes, { maxBytes: MAX_HTML_BYTES, throwOnOverflow: true })) as { poster?: string; hls?: string };
      if (d.poster) { await downloadImage(d.poster, out); return { file: out, source: "poster" }; }
      return d.hls ? await viaStream(d.hls, "hls") : { error: "no poster/hls", source: "poster" };
    }
    if (host === "vauth.command.verkada.com") {
      const res = await get(url, { redirect: "manual" }); const loc = res.headers.get("location") ?? "";
      const j = loc.includes("#") ? JSON.parse(decodeURIComponent(loc.slice(loc.indexOf("#") + 1))) as { urlSD?: string; urlHD?: string } : null;
      const s = j?.urlSD ?? j?.urlHD; return s ? await viaStream(s, "hls") : { error: `no stream in redirect (${res.status})`, source: "hls" };
    }
    if (host === "camstreamer.com") {
      const res = await get(url, { redirect: "manual" }); const yt = (res.headers.get("location") ?? "").match(/youtube\.com\/embed\/([\w-]{11})/)?.[1];
      if (yt) { await downloadImage(`https://i.ytimg.com/vi/${yt}/hqdefault.jpg`, out); return { file: out, source: "youtube-poster" }; }
      return { error: `camstreamer not fronted by youtube (${res.status})`, source: "youtube-poster" };
    }
    // Generic player page: og:image, else the first HLS manifest it references.
    // CameraFTP's legacy wrapper navigates to this player with the same query.
    if (player.origin === "https://www.cameraftp.com" && player.pathname === "/file/PublishCameraplayer.aspx") {
      player.pathname = "/Camera/CameraPlayer.aspx";
    }
    const page = await get(player.href);
    if (!page.ok) { await page.body?.cancel().catch(() => {}); return { error: `page HTTP ${page.status}`, source: "none" }; }
    const html = await readTextCapped(page, { maxBytes: MAX_HTML_BYTES });
    const og = ogImage(html);
    const m = m3u8In(html);
    if (og) {
      try { await downloadImage(new URL(og, url).href, out, url); return { file: out, source: "og:image" }; }
      catch (e) { if (!m) throw e; }
    }
    if (m) return await viaStream(m, "page-m3u8", url);
    return { error: `page ${page.status}: no og:image or m3u8`, source: "none" };
  } catch (e) {
    const msg = (e as { stderr?: string; message?: string }).stderr || (e as Error).message || String(e);
    return { error: msg.replace(/\s+/g, " ").slice(0, 200), source: "none" };
  }
}

// ─── blank-frame check ───────────────────────────────────────────────────
/**
 * Mean and spread of luminance on a 32×18 grey downscale. Rejects uniform
 * frames (grey/white/"no signal" cards, spread < 3) and night-black frames
 * (mean < 10). Fog and whiteouts have low spread but a high mean, so they
 * pass — a foggy mountain is still the mountain.
 */
export function frameStats(gray: Uint8Array): { mean: number; spread: number } {
  let sum = 0; for (const v of gray) sum += v; const mean = sum / gray.length;
  let sq = 0; for (const v of gray) sq += (v - mean) ** 2;
  return { mean, spread: Math.sqrt(sq / gray.length) };
}
export function isBlankFrame(stats: { mean: number; spread: number }): boolean {
  return stats.spread < 3 || stats.mean < 10;
}
async function checkFrame(file: string) {
  const { stdout } = await execTracked(FFMPEG, ["-loglevel", "error", "-nostdin", "-i", file, "-vf", "scale=32:18,format=gray", "-f", "rawvideo", "-"], { encoding: "buffer", timeout: 20_000, killSignal: "SIGKILL", maxBuffer: 1 << 20 });
  const stats = frameStats(new Uint8Array(stdout));
  const { stdout: dims } = await execTracked(FFPROBE, ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", file], { timeout: 15_000, killSignal: "SIGKILL" });
  const [width, height] = dims.trim().split(",").map(Number);
  return { ...stats, width, height, blank: isBlankFrame(stats) };
}

// ─── storage + db ────────────────────────────────────────────────────────
function stamp(d = new Date()) { return d.toISOString().replace(/[-:]/g, "").replace(/\..+/, "").replace("T", "-"); }
async function upload(objectPath: string, file: string) {
  const res = await sbFetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}/${objectPath}`, {
    method: "POST", headers: { "Content-Type": "image/jpeg", "Cache-Control": "public, max-age=31536000, immutable", "x-upsert": "true" }, body: fs.readFileSync(file),
  }, SB_UPLOAD_TIMEOUT_MS);
  if (!res.ok) throw new Error(`upload ${res.status}: ${(await res.text()).slice(0, 200)}`);
  return `${SUPABASE_URL}/storage/v1/object/public/${BUCKET}/${objectPath}`;
}
async function pruneOld(camId: string, keep: string) {
  const res = await sbFetch(`${SUPABASE_URL}/storage/v1/object/list/${BUCKET}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefix: `${camId}/`, limit: 500 }) });
  if (!res.ok) return;
  const cutoff = Date.now() - RETENTION_DAYS * 86_400_000;
  const old = ((await res.json()) as { name: string; created_at?: string }[]).filter(o => `${camId}/${o.name}` !== keep && o.created_at && Date.parse(o.created_at) < cutoff).map(o => `${camId}/${o.name}`);
  if (old.length) await sbFetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: old }) });
}
async function record(camId: string, patch: Record<string, unknown>) {
  const res = await sbFetch(`${SUPABASE_URL}/rest/v1/cams?id=eq.${camId}`, { method: "PATCH", headers: { "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(patch) });
  if (!res.ok) throw new Error(`cams PATCH ${res.status}: ${(await res.text()).slice(0, 200)}`);
}

// ─── archive (migration 024) ─────────────────────────────────────────────
type ArchiveRow = { cam_id: string; captured_at: string; path: string; source: string; width: number; height: number; bytes: number; mean_luma: number; spread: number; snow_24h_at_capture: number | null; keeper: boolean };

/** resort_id → latest 24 h number, read once per run so every frame in the run is stamped against the same report set. */
async function latestSnow24h(): Promise<Map<string, number | null>> {
  try {
    const rows = await fetchPagedRest<{ resort_id: string; new_snow_24h: number | null }>(
      SUPABASE_URL!,
      "latest_snow_reports?select=resort_id,new_snow_24h&order=resort_id",
      sb,
      { timeoutMs: SB_REST_TIMEOUT_MS },
    );
    return new Map(rows.map(r => [r.resort_id, r.new_snow_24h]));
  } catch (e) { console.log(`  ! latest_snow_reports GET: ${(e as Error).message}: frames this run get no 24 h number`); return new Map(); }
}
async function insertArchiveRow(row: ArchiveRow) {
  const res = await sbFetch(`${SUPABASE_URL}/rest/v1/cam_stills`, { method: "POST", headers: { "Content-Type": "application/json", Prefer: "return=minimal" }, body: JSON.stringify(row) });
  if (!res.ok) throw new Error(`cam_stills POST ${res.status}: ${(await res.text()).slice(0, 200)}`);
}
/** One PostgREST page of cam_stills rows for `filter`; `offset` for paging. */
async function fetchPruneRows(filter: string, offset = 0, limit = 1000): Promise<PruneRow[]> {
  const res = await sbFetch(`${SUPABASE_URL}/rest/v1/cam_stills?select=id,cam_id,captured_at,keeper,path&${filter}&order=captured_at.asc,id.asc&limit=${limit}&offset=${offset}`);
  if (!res.ok) throw new Error(`cam_stills GET ${res.status}: ${(await res.text()).slice(0, 120)}`);
  return (await res.json()) as PruneRow[];
}
/** Run a Supabase write up to two times; a timeout (thrown AbortError) counts as a failure, never escapes. Logs and returns false when both attempts fail. */
async function twice(label: string, send: () => Promise<Response>): Promise<boolean> {
  let last = "";
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await send();
      if (res.ok) return true;
      last = `${res.status}: ${(await res.text()).slice(0, 120)}`;
    } catch (e) { last = (e as Error).message; }
  }
  console.log(`  ! prune: ${label} ${last} (batch kept for the next run)`);
  return false;
}
/**
 * Retention pass (lib/cam-timeline.ts selectPrune): every frame for 48 h,
 * one per 6 h bucket to 30 days, keepers to a year. Two candidate sets are
 * read: rows past their expiry cutoff (bounded at 1000 per run; the rest
 * follow next run) and the thinning band behind the 48 h edge,
 * `lookbackDays` deep, whole 6 h buckets only (pruneWindow).
 *
 * Objects are deleted BEFORE rows, each step tried twice. The order is the
 * one that cannot leak forever: candidates are selected from rows, so a row
 * whose object is already gone is re-selected (and the delete re-tried; a
 * storage DELETE of a missing object succeeds) by the next run, 15 min later,
 * while a deleted row whose object DELETE failed would leave an orphan object
 * nothing ever lists again. Between the two steps the row points at nothing,
 * but every reader runs filterRetained() (the same selectPrune rule), so a
 * doomed row is never handed out as a frame. When the object DELETE fails
 * the rows are kept, and the batch is retried next run.
 */
export async function pruneArchive(now = new Date(), lookbackDays = PRUNE_LOOKBACK_DAYS_ARG, dry = DRY): Promise<{ candidates: number; selected: number; removed: number }> {
  const w = pruneWindow(now, lookbackDays);
  const seen = new Map<number, PruneRow & { path: string }>();
  const add = (rows: PruneRow[]) => { for (const r of rows) seen.set(r.id, r as PruneRow & { path: string }); };
  try {
    add(await fetchPruneRows(`or=(and(keeper.eq.false,captured_at.lt.${w.plain}),and(keeper.eq.true,captured_at.lt.${w.keeper}))`));
    // Thinning band: paged, capped so one run can never read the whole table.
    for (let page = 0, offset = 0; page < 40; page++, offset += 1000) {
      const rows = await fetchPruneRows(`captured_at=gte.${w.thinFrom}&captured_at=lt.${w.thinTo}`, offset);
      add(rows);
      if (rows.length < 1000) break;
    }
  } catch (e) { console.log(`  ! prune: ${(e as Error).message}`); return { candidates: seen.size, selected: 0, removed: 0 }; }
  const candidates = [...seen.values()];
  const doomed = selectPrune(candidates, now);
  if (!doomed.length || dry) return { candidates: candidates.length, selected: doomed.length, removed: 0 };
  let removed = 0;
  for (let i = 0; i < doomed.length; i += 100) {
    const batch = doomed.slice(i, i + 100);
    const objects = await twice("object DELETE", () => sbFetch(`${SUPABASE_URL}/storage/v1/object/${BUCKET}`, { method: "DELETE", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ prefixes: batch.map(r => r.path) }) }));
    if (!objects) continue;
    const rows = await twice("cam_stills DELETE", () => sbFetch(`${SUPABASE_URL}/rest/v1/cam_stills?id=in.(${batch.map(r => r.id).join(",")})`, { method: "DELETE", headers: { Prefer: "return=minimal" } }));
    if (rows) removed += batch.length;
  }
  return { candidates: candidates.length, selected: doomed.length, removed };
}

// ─── main ────────────────────────────────────────────────────────────────
const lookbackLabel = () => PRUNE_LOOKBACK_DAYS_ARG >= ARCHIVE_RETENTION_DAYS ? "full pass" : `${PRUNE_LOOKBACK_DAYS_ARG} d lookback`;
async function main() {
  if (!SUPABASE_URL || !SERVICE_KEY) { console.error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY"); process.exit(1); }
  if (!PRUNE_ONLY) await execTracked(FFMPEG, ["-version"], { timeout: 15_000 });
  const inFlight = new Set<string>();
  const watchdog = setTimeout(() => {
    killActiveChildren();
    console.error(formatWatchdogMessage(inFlight, RUN_WATCHDOG_MS));
    process.exit(3);
  }, RUN_WATCHDOG_MS);
  watchdog.unref();
  const onSigTerm = () => { killActiveChildren(); process.exit(143); };
  const onSigInt = () => { killActiveChildren(); process.exit(130); };
  process.on("SIGTERM", onSigTerm);
  process.on("SIGINT", onSigInt);
  let tmp: string | null = null;
  try {
    // Two target sets, one pass: cams that need a latest frame (no provider
    // still) and cams whose history we may keep (archive_allowed). A cam can be
    // both; it is captured once and stored twice.
    const wantsArchive = (c: CamRow) => !NO_ARCHIVE && c.archive_allowed === true;
    // Latest-only cams keep a 6 h rhythm under the 15 min schedule: skip them
    // while their still is fresh. Archive cams are captured every run.
    const latestFresh = (c: CamRow) => !FORCE_LATEST && !wantsArchive(c) && !!c.still_captured_at && Date.now() - Date.parse(c.still_captured_at) < LATEST_INTERVAL_MS;
    const wantsLatest = (c: CamRow) => providerStill(c) === null && !latestFresh(c);
    const allCams = PRUNE_ONLY
      ? []
      : await fetchPagedRest<CamRow>(
          SUPABASE_URL,
          "cams?select=*,resorts(slug)&is_active=eq.true&auto_disabled=eq.false&embed_type=neq.link&order=resort_id,name,id",
          sb,
          { timeoutMs: SB_REST_TIMEOUT_MS },
        );
    const cams = allCams.filter(c => wantsLatest(c) || wantsArchive(c)).filter(c => !ONLY || ONLY.has(c.id) || ONLY.has(c.resorts?.slug ?? ""));
    const nLatest = cams.filter(wantsLatest).length, nArchive = cams.filter(wantsArchive).length;
    console.log(`[cam-stills] ${new Date().toISOString()} ${cams.length} cams: ${nLatest} need a latest frame, ${nArchive} archive-allowed, watchdog ${RUN_WATCHDOG_MS / 60_000} min${DRY ? " (dry run)" : ""}`);
    const snow24h = nArchive ? await latestSnow24h() : new Map<string, number | null>();
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cam-stills-"));
    const summary = { stored: 0, archived: 0, keepers: 0, blank: 0, failed: 0 };
    let i = 0;
    async function processCam(cam: CamRow, tag: string) {
      if (cam.kind === "approach" && (cam.credit !== ROAD_CAM_AGENCIES.caltrans.credit ||
        cam.embed_type !== "image" || !agencyImage("caltrans", cam.embed_url))) {
        summary.failed++;
        console.log(`  ✗ ${tag}: unsupported approach camera source`);
        return;
      }
      const latest = wantsLatest(cam), archive = wantsArchive(cam);
      const out = path.join(tmp!, `${cam.id}.jpg`);
      // Archive-only cams have a provider still by definition; fetch that
      // snapshot directly instead of resolving a player page.
      const provider = latest ? null : providerStill(cam);
      const cap: Capture = provider
        ? await downloadImage(provider.src, out, cam.embed_url ?? undefined).then(() => ({ file: out, source: "provider-snapshot" }), (e: unknown) => ({ error: ((e as { message?: string }).message ?? String(e)).replace(/\s+/g, " ").slice(0, 200), source: "provider-snapshot" }))
        : await capture(cam, out);
      if ("error" in cap) { summary.failed++; console.log(`  ✗ ${tag}: ${cap.error}${latest && cam.still_url ? " (keeping previous still)" : ""}`); return; }
      let stats; try { stats = await checkFrame(out); } catch (e) { summary.failed++; console.log(`  ✗ ${tag}: unreadable frame (${(e as Error).message.slice(0, 80)})`); return; }
      if (stats.blank) { summary.blank++; console.log(`  ○ ${tag}: blank/dark frame (mean ${stats.mean.toFixed(0)}, spread ${stats.spread.toFixed(1)})${latest && cam.still_url ? " — keeping previous still" : ""}`); return; }
      const snow = snow24h.get(cam.resort_id) ?? null; const keeper = archive && isKeeper(snow);
      const note = archive ? ` · archive${keeper ? ` KEEPER ${snow}"` : snow != null ? ` ${snow}"` : ""}` : "";
      if (DRY) { if (latest) summary.stored++; if (archive) summary.archived++; if (keeper) summary.keepers++; console.log(`  ✓ ${tag}: ${stats.width}x${stats.height} via ${cap.source}${note} (dry run, not stored)`); return; }
      const now = new Date();
      if (latest) {
        try {
          const objectPath = `${cam.id}/${stamp(now)}.jpg`;
          const publicUrl = await upload(objectPath, out);
          await record(cam.id, { still_url: publicUrl, still_captured_at: now.toISOString(), still_source: cap.source });
          await pruneOld(cam.id, objectPath);
          summary.stored++; console.log(`  ✓ ${tag}: ${stats.width}x${stats.height} via ${cap.source}${note}`);
        } catch (e) { summary.failed++; console.log(`  ✗ ${tag}: store failed: ${(e as Error).message.slice(0, 120)}`); }
      }
      if (archive) {
        try {
          const objectPath = archivePath(cam.id, now);
          await upload(objectPath, out);
          await insertArchiveRow({ cam_id: cam.id, captured_at: now.toISOString(), path: objectPath, source: cap.source, width: stats.width, height: stats.height, bytes: fs.statSync(out).size, mean_luma: Math.round(stats.mean * 10) / 10, spread: Math.round(stats.spread * 10) / 10, snow_24h_at_capture: snow, keeper });
          summary.archived++; if (keeper) summary.keepers++;
          // Archive-only successes are counted, not logged line by line: ~250 per run.
          if (keeper && !latest) console.log(`  ✓ ${tag}: ${stats.width}x${stats.height} via ${cap.source}${note}`);
        } catch (e) { summary.failed++; console.log(`  ✗ ${tag}: archive failed: ${(e as Error).message.slice(0, 120)}`); }
      }
    }
    async function worker() {
      while (i < cams.length) {
        const cam = cams[i++]; const tag = `${cam.resorts?.slug ?? "?"}/${cam.name}`;
        inFlight.add(tag);
        try {
          await processCam(cam, tag);
        } catch (e) {
          summary.failed++;
          console.log(`  ✗ ${tag}: ${(e as Error).message}`);
        } finally {
          inFlight.delete(tag);
        }
      }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    fs.rmSync(tmp, { recursive: true, force: true });
    tmp = null;
    const prune = NO_ARCHIVE || ONLY ? { candidates: 0, selected: 0, removed: 0 } : await pruneArchive();
    const pruneNote = DRY ? `${prune.selected} of ${prune.candidates} candidate frames would be pruned` : `${prune.removed} archive frames pruned (${prune.selected} selected of ${prune.candidates} candidates, ${lookbackLabel()})`;
    console.log(`[cam-stills] done: ${summary.stored} latest stored, ${summary.archived} archived (${summary.keepers} keepers), ${summary.blank} blank, ${summary.failed} failed, ${pruneNote}`);
  } finally {
    if (tmp) fs.rmSync(tmp, { recursive: true, force: true });
    process.off("SIGTERM", onSigTerm);
    process.off("SIGINT", onSigInt);
    clearTimeout(watchdog);
  }
}

if (invokedDirectly) main().catch(e => { console.error("[cam-stills] fatal:", e); process.exit(1); });
