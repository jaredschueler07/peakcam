import type { Cam } from "./types";

// The one rule that turns the cam-health job's columns into "live". It sits
// in its own dependency-free module so client components (cam tiles, the
// homepage strips, hub tiles) can ask it without bundling the public-API
// serializer; lib/public-api/serialize.ts re-exports it for the API, the
// markdown alternates and the internal tools.

/**
 * Health → `live`. Null until the health check has run once; false when the
 * last probe failed (any non-zero counter: counted failures, or the -1 the
 * health check writes for a failure that does not count toward auto-disable)
 * or the cam was auto-disabled. True means "passed the last daily probe",
 * never proof of a live broadcast.
 */
export function camLive(cam: Pick<Cam, "auto_disabled" | "consecutive_failures" | "last_checked_at">): boolean | null {
  if (cam.auto_disabled) return false;
  if (!cam.last_checked_at) return null;
  return (cam.consecutive_failures ?? 0) === 0;
}

/** The pill on a healthy click-to-play tile. tests/e2e/mobile-flows.spec.ts clicks this text. */
export const CAM_PROMPT_LIVE = "Tap to load live cam";

export interface CamPlayPrompt {
  text: string;
  /** True only when the tile may say "live" and show the pulsing dot. */
  claimLive: boolean;
}

/**
 * The words on a click-to-play (YouTube / iframe) tile before anything plays.
 * "Live" needs a passed health check AND a still that loaded: for the
 * providers whose snapshot is their own liveness signal (ipcamlive,
 * Brownrice) a still that fails is a stream that is dark right now, whatever
 * the last daily probe said. A failed still outranks the health word because
 * it is the newer evidence. The tile is never hidden: the count and the grid
 * stay put and the cam is one tap away when it comes back.
 *
 * `stillDown` is "this tile had a still and it failed to load", not "this cam
 * has no still": a player with no still endpoint is judged on health alone.
 */
export function camPlayPrompt(health: boolean | null, stillDown: boolean): CamPlayPrompt {
  if (stillDown) return { text: "Preview unavailable · Tap to try", claimLive: false };
  if (health === false) return { text: "Offline at last check · Tap to try", claimLive: false };
  if (health === true) return { text: CAM_PROMPT_LIVE, claimLive: true };
  return { text: "Tap to load cam", claimLive: false };
}

/**
 * The badge over a cam the visitor has opened on a strip that plays cams in
 * place (the homepage "Live feeds" and "Snow forecast" strips).
 *   "live"  a video player (YouTube / iframe) whose last health check passed
 *   "still" an operator's refreshing image: PeakCam does not know its age,
 *           so it is named for what it is and never called live
 *   null    a link-out, or a player whose last probe failed or has not run
 */
export function openedCamBadge(cam: Pick<Cam, "embed_type" | "auto_disabled" | "consecutive_failures" | "last_checked_at">): "live" | "still" | null {
  if (cam.embed_type === "image") return "still";
  if (cam.embed_type === "link") return null;
  return camLive(cam) === true ? "live" : null;
}
