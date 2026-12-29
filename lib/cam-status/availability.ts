import { boundedText, brownriceCamera, checkBrownrice, type FeedState } from "./brownrice";
import { ipcamliveStateUrl, ipcamliveVerdict } from "./ipcamlive.mjs";

export function hasAvailabilityCheck(embed: string): boolean {
  return Boolean(brownriceCamera(embed) || ipcamliveStateUrl(embed));
}

/** Only a provider verdict may stop the player. Connectivity trouble leaves manual playback intact. */
export async function checkCamera(embed: string, fetcher: typeof fetch = fetch): Promise<FeedState> {
  const camera = ipcamliveStateUrl(embed);
  if (!camera) return checkBrownrice(embed, fetcher);
  try {
    const response = await fetcher(camera.stateUrl, {
      signal: AbortSignal.timeout(5000), redirect: "error", cache: "no-store",
      headers: { "User-Agent": "PeakCam/1.0 camera availability", "Accept": "application/json,*/*" },
    });
    if (!response.ok) {
      await response.body?.cancel();
      return "unknown";
    }
    const verdict = ipcamliveVerdict(await boundedText(response, 64 * 1024));
    if (verdict === "up") return "available";
    if (verdict === "down") return "unavailable";
  } catch {
    // A timeout or unexpected body says nothing about the actual stream.
  }
  return "unknown";
}
