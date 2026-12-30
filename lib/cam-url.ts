import cameraOrigins from "./cam-frame-origins.json";
import { BIG_WHITE_PAGE, bigWhiteKey } from "./big-white.mjs";
import { SITE_URL } from "./site";
import type { Cam } from "./types";

const YOUTUBE_ID_RE = /^[\w-]{11}$/;
const CAMSTREAMER_EMBED_URL_RE = /^https:\/\/camstreamer\.com\/embed\/[A-Za-z0-9]{40}$/;
const BROWNRICE_EMBED_URL_RE = /^https:\/\/(?:player|live[1-4])\.brownrice\.com\/embed\/[A-Za-z0-9_-]{1,80}$/;
// Wolf Creek uses a literal &em=1 in the path of the Base iframe on https://wolfcreekski.com/webcams/.
const WOLF_CREEK_BASE_EMBED_URL = "https://live2.brownrice.com/embed/wolfcreektreasure&em=1";
// Legacy WetMet widget URLs omit player settings and serve generic recorded clips.
const WETMET_PLAYER_FRAMES = new Map<string, string>([
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-03-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-03-01&CFVER=CB&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-02-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-02-01&CFVER=CB&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-01-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-01-01&CFVER=WM&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=162-04-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=162-04-01&CFVER=WM&WIDTH=100%&HEIGHT=100%",
  ],
]);

/** The short ruc widget can play a recording. Keep the same camera and use
 * the operator's exact version and dimensions. Never expand unknown widgets. */
export function wetMetPlayer(raw: string): string | null {
  const frame = WETMET_PLAYER_FRAMES.get(raw);
  return frame && cameraOrigins.includes(new URL(frame).origin) ? frame : null;
}

/** Stable PeakCam redirect URL for a reviewed Big White rotating JPEG, else null. */
export function bigWhiteFrameUrl(raw: string | null | undefined): string | null {
  const key = bigWhiteKey(raw);
  return key ? `${SITE_URL}/cam-frames/big-white/${key}` : null;
}

/** Official Big White webcams page for a reviewed Big White image cam, else null. */
export function bigWhiteSourceUrl(
  cam: Pick<Cam, "embed_type" | "embed_url">,
): string | null {
  return cam.embed_type === "image" && bigWhiteKey(cam.embed_url) ? BIG_WHITE_PAGE : null;
}

/** Return normalized href if URL parses under an allowed scheme, else null. */
export function safeCamUrl(
  raw: string | null | undefined,
  protocols: readonly string[] = ["https:", "http:"],
): string | null {
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    return protocols.includes(parsed.protocol) && !parsed.username && !parsed.password ? parsed.href : null;
  } catch {
    return null;
  }
}

/** Explicitly reviewed HTTPS origins, including exact nonstandard ports.
 * Unknown providers are still available as ordinary external links. */
export function cameraFrameSrc(raw: string | null | undefined): string | null {
  const candidate = raw ? wetMetPlayer(raw) ?? raw : raw;
  const href = safeCamUrl(candidate, ["https:"]);
  if (!href) return null;
  const url = new URL(href);
  if (!cameraOrigins.includes(url.origin)) return null;
  if (url.hostname === "www.youtube.com" && !/^\/embed\/[\w-]{11}$/.test(url.pathname)) return null;
  return href;
}

/** True only for an exact allowlisted CamStreamer embed URL with no query, hash, or credentials. */
export function isTrustedCamStreamerEmbed(raw: string | null | undefined): boolean {
  return !!raw && CAMSTREAMER_EMBED_URL_RE.test(raw) && cameraFrameSrc(raw) === raw;
}

/** True only for an exact allowlisted Brownrice live embed URL with no query, hash, credentials, or port. */
export function isTrustedBrownriceEmbed(raw: string | null | undefined): boolean {
  return !!raw && (BROWNRICE_EMBED_URL_RE.test(raw) || raw === WOLF_CREEK_BASE_EMBED_URL) && cameraFrameSrc(raw) === raw;
}

/** Resolve safe embed/feed URL for a camera, enforcing HTTPS for iframes and valid IDs for YouTube. */
export function camEmbedSrc(
  cam: Pick<Cam, "embed_type" | "embed_url" | "youtube_id">,
): string | null {
  if (cam.embed_type === "youtube") {
    return cam.youtube_id && YOUTUBE_ID_RE.test(cam.youtube_id)
      ? `https://www.youtube.com/embed/${cam.youtube_id}?autoplay=1&mute=1`
      : null;
  }
  if (cam.embed_type === "iframe") {
    return cameraFrameSrc(cam.embed_url);
  }
  if (cam.embed_type === "image") {
    return bigWhiteFrameUrl(cam.embed_url) ?? safeCamUrl(cam.embed_url, ["https:", "http:"]);
  }
  return safeCamUrl(cam.embed_url, ["https:", "http:"]);
}
