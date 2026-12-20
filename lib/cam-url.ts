import cameraOrigins from "./cam-frame-origins.json";
import type { Cam } from "./types";

const YOUTUBE_ID_RE = /^[\w-]{11}$/;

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
  const href = safeCamUrl(raw, ["https:"]);
  if (!href) return null;
  const url = new URL(href);
  if (!cameraOrigins.includes(url.origin)) return null;
  if (url.hostname === "www.youtube.com" && !/^\/embed\/[\w-]{11}$/.test(url.pathname)) return null;
  return href;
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
  return safeCamUrl(cam.embed_url, ["https:", "http:"]);
}
