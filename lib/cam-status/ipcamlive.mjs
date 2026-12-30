// Shared with the scheduled check. Build a fixed provider URL, never forward the embed query.
/** @param {string} embedUrl */
export function ipcamliveStateUrl(embedUrl, allowLegacyHttp = false) {
  if (typeof embedUrl !== "string" || !embedUrl) return null;
  let url;
  try {
    url = new URL(embedUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && !(allowLegacyHttp && url.protocol === "http:")) return null;
  if (url.username || url.password || url.port || url.pathname !== "/player/player.php") return null;
  if (!/^(?:(?:www|g[013])\.)?ipcamlive\.com$/.test(url.hostname)) return null;
  const aliases = url.searchParams.getAll("alias");
  if (aliases.length !== 1 || !/^[A-Za-z0-9]{1,64}$/.test(aliases[0])) return null;
  const alias = aliases[0];
  return { alias, stateUrl: `https://${url.hostname}/player/getcamerastreamstate.php?alias=${alias}` };
}

/**
 * Pure. Reads a getcamerastreamstate.php body.
 *   "up"      details.streamavailable is "1" / 1
 *   "down"    details.streamavailable is "0" / 0
 *   "unknown" anything else (not JSON, no details, another value) — the caller
 *             falls back to the generic probe rather than count a failure.
 */
export function ipcamliveVerdict(payload) {
  let data = payload;
  if (typeof payload === "string") {
    try {
      data = JSON.parse(payload);
    } catch {
      return "unknown";
    }
  }
  const flag = data && typeof data === "object" ? data.details?.streamavailable : undefined;
  if (flag === "1" || flag === 1) return "up";
  if (flag === "0" || flag === 0) return "down";
  return "unknown";
}
