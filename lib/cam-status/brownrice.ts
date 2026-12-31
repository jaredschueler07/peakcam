/** Provider metadata is parsed as text, never executed. All upstream hosts and paths are constrained. */
export type FeedState = "available" | "unavailable" | "unknown";
export function brownriceCamera(url: string): string | null {
  try {
    const u = new URL(url);
    return u.origin === "https://player.brownrice.com" && !u.username && !u.password ? /^\/embed\/([a-zA-Z0-9_-]{1,80})\/?$/.exec(u.pathname)?.[1] ?? null : null;
  } catch { return null; }
}
function providerURL(raw: string, kind: "player" | "stream"): URL | null {
  try {
    const u = new URL(raw.replaceAll("&amp;", "&"));
    if (u.protocol !== "https:" || u.username || u.password) return null;
    if (kind === "player") {
      return /^live\d{1,3}p?\.brownrice\.com$/.test(u.hostname) && !u.port ? u : null;
    }
    // Current Brownrice players use liveN on 444 or streamerN on default HTTPS.
    if (/^streamer\d{1,3}\.brownrice\.com$/.test(u.hostname)) return !u.port ? u : null;
    return /^live\d{1,3}\.brownrice\.com$/.test(u.hostname) && (!u.port || u.port === "444") ? u : null;
  } catch { return null; }
}
export function playerScript(html: string, camera: string): string | null {
  for (const match of html.matchAll(/<script\b[^>]*\bsrc=["']([^"']+)["']/gi)) {
    const u = providerURL(match[1], "player");
    if (u && u.pathname === "/" && u.searchParams.get("sn") === camera && !u.port) return u.href;
  }
  return null;
}
export function streamURL(script: string, camera: string): string | null {
  // Bind the playlist and legacy fields to a single provider object.
  // Reject mixed and repeated assignments without executing the script.
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(camera)) return null;
  const fields = new Map<string, string>();
  let object: string | undefined;
  const assignment = /\b(camera(?:_[a-f0-9]{20})?)\[['"](name|streamurl|typeid|playlistUrl)['"]\]\s*=\s*(['"])([^'"\r\n]*)\3/g;
  for (const [, id, key, , value] of script.matchAll(assignment)) {
    if ((object && object !== id) || fields.has(key)) return null;
    object = id;
    fields.set(key, value);
  }
  if (fields.has("name") && fields.get("name") !== camera) return null;
  const base = providerURL(fields.get("streamurl") ?? "", "stream");
  if (fields.has("streamurl") && (!base || base.pathname !== "/" || base.search || base.hash)) return null;
  const published = fields.get("playlistUrl");
  if (published !== undefined) {
    // Only the scoped player publishes this field. Compare its exact spelling
    // before URL normalization can discard dot segments or a default port.
    if (!object?.startsWith("camera_") || published.length > 512) return null;
    const url = providerURL(published, "stream");
    if (!url || (base && base.origin !== url.origin)) return null;
    const stem = url.origin + "/" + camera + "/" + camera;
    const paths = [".stream/main_playlist.m3u8", ".stream_360p/playlist.m3u8", ".stream_aac/playlist.m3u8"];
    return paths.some(path => published === stem + path) ? published : null;
  }
  if (!base || !fields.has("name")) return null;
  const suffix = fields.get("typeid") === "20" ? ".stream_360p/playlist.m3u8" : fields.get("typeid") === "5" ? ".stream_aac/playlist.m3u8" : ".stream/main_playlist.m3u8";
  return new URL(`/${camera}/${camera}${suffix}`, base).href;
}
export async function boundedText(response: Response, limit: number): Promise<string> {
  const reader = response.body?.getReader(); if (!reader) throw new Error("empty");
  let size = 0, text = ""; const decoder = new TextDecoder();
  try {
    for (;;) { const { done, value } = await reader.read(); if (done) break; size += value.length; if (size > limit) { await reader.cancel(); throw new Error("large"); } text += decoder.decode(value, { stream: true }); }
    return text + decoder.decode();
  } finally { reader.releaseLock(); }
}
function mediaState(text: string): FeedState {
  const lines = text.trim().split(/\r?\n/).map(line => line.trim());
  if (lines[0] !== "#EXTM3U") return "unknown";
  const targets = lines.filter(line => line.startsWith("#EXT-X-TARGETDURATION:"));
  if (targets.length > 1) return "unknown";
  if (targets.length === 1) {
    const target = Number(/^#EXT-X-TARGETDURATION:(\d+)$/.exec(targets[0])?.[1]);
    if (!Number.isSafeInteger(target)) return "unknown";
    // Brownrice can keep listing segments with a zero target while the
    // player stalls at 0:00. Recheck on the next probe, as for a missing feed.
    if (target === 0) return "unavailable";
  }
  let timed = false;
  for (const line of lines) {
    if (line.startsWith("#EXTINF:")) {
      const duration = Number(/^#EXTINF:(\d+(?:\.\d+)?)(?:,|$)/.exec(line)?.[1]);
      timed = Number.isFinite(duration) && duration > 0;
    } else if (line && !line.startsWith("#")) {
      return timed ? "available" : "unknown";
    }
  }
  return "unavailable";
}

/** HLS playlist availability only; it cannot certify that a browser is decoding video. */
export async function checkBrownrice(embed: string, fetcher: typeof fetch = fetch): Promise<FeedState> {
  const camera = brownriceCamera(embed); if (!camera) return "unknown";
  const signal = AbortSignal.timeout(7000);
  const get = (url: string) => fetcher(url, { signal, redirect: "error", headers: { "User-Agent": "PeakCam/1.0 camera availability", "Referer": "https://www.peakcam.io/" } });
  try {
    const page = await get(`https://player.brownrice.com/embed/${camera}`);
    if (!page.ok) { await page.body?.cancel(); return "unknown"; }
    const scriptURL = playerScript(await boundedText(page, 200_000), camera); if (!scriptURL) return "unknown";
    const config = await get(scriptURL); if (!config.ok) { await config.body?.cancel(); return "unknown"; }
    const playlistURL = streamURL(await boundedText(config, 500_000), camera); if (!playlistURL) return "unknown";
    const playlist = await get(playlistURL);
    if (!playlist.ok) { await playlist.body?.cancel(); return playlist.status === 404 || playlist.status === 410 || playlist.status >= 500 ? "unavailable" : "unknown"; }
    const text = await boundedText(playlist, 100_000);
    if (!text.includes("#EXT-X-STREAM-INF")) return mediaState(text);
    if (!text.trimStart().startsWith("#EXTM3U")) return "unknown";
    // Resolve one variant within the SAME directory/origin. Never fetch arbitrary playlist URLs.
    const variant = text.split(/\r?\n/).map(line => line.trim()).find(line => line && !line.startsWith("#"));
    if (!variant) return "unavailable";
    const next = new URL(variant, playlistURL), root = new URL(playlistURL);
    if (next.origin !== root.origin || !next.pathname.startsWith(root.pathname.slice(0, root.pathname.lastIndexOf("/") + 1)) || !next.pathname.endsWith(".m3u8") || next.username || next.password) return "unknown";
    const media = await get(next.href);
    if (!media.ok) { await media.body?.cancel(); return media.status === 404 || media.status === 410 || media.status >= 500 ? "unavailable" : "unknown"; }
    return mediaState(await boundedText(media, 100_000));
  } catch { return "unknown"; }
}
