import type { Cam } from "./types";
import { wetMetPlayer } from "./cam-url";

// The official players below reject third-party framing even when the
// playlist is healthy. Keep the original cam IDs for favorites and reports.
// A change to the operator's embed URL automatically retires the fallback.
const springs = "https://www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx";
const laurel = "https://www.laurelmountainski.com/the-mountain/mountain-conditions/mountain-cams.aspx";
const windham = "https://www.windhammountainclub.com/mountain-cam/";
const avalanche = "https://player.brownrice.com/embed/sevenspringsavalanche";
const sites = new Map<string, { page: string; cameras: Map<string, [string, string?]> }>([
  ["seven-springs", { page: springs, cameras: new Map<string, [string, string?]>([
    ["https://player.brownrice.com/embed/sevensprings", ["#webcam_brownrice_1", "Stowe & Wagner Slopes"]],
    ["https://player.brownrice.com/embed/sevenspringstahoe", ["#webcam_brownrice_2", "North Face Summit"]],
    ["https://player.brownrice.com/embed/sevenspringsnorthface", ["#webcam_brownrice_3", "North Face Base"]],
    ["https://player.brownrice.com/embed/sevenspringstubing", ["#webcam_brownrice_4", "Tubing Park"]],
    [avalanche, ["", "Avalanche unavailable · Other resort cameras"]],
  ]) }],
  ["laurel-mountain", { page: laurel, cameras: new Map<string, [string, string?]>([
    ["https://player.brownrice.com/embed/laurelmainlodge", ["#webcam_brownrice_1"]],
  ]) }],
  ["windham", { page: windham, cameras: new Map<string, [string, string?]>([
    ["https://player.brownrice.com/embed/windhammountainclub/timelapse/24hr", ["", "Base Area"]],
  ]) }],
]);

// Gunstock's desktop and mobile players both associate 03 with the lodge
// and 02 with the tubing hill. Scope captions to the two legacy widgets.
const gunstockLabels = new Map<string, string>([
  ["https://api.wetmet.net/widgets/stream/frame.php?ruc=196-03-01", "Historic Lodge (trails, summit, Ramrod and Panorama lifts)"],
  ["https://api.wetmet.net/widgets/stream/frame.php?ruc=196-02-01", "Base Area (tubing hill and Penny Lift)"],
]);

/** Resolve the public player at read time. Never change camera records or reuse
 * the embed health check as evidence that the external page is playing. */
export function resortPlayback<T extends { slug: string; cams: Cam[]; cam_page_url?: string | null }>(resort: T): T {
  const site = sites.get(resort.slug);
  if (resort.slug === "gunstock" || resort.slug === "silver-mountain") {
    let updated = false;
    const cams = resort.cams.map((cam): Cam => {
      if (cam.embed_type !== "iframe" || !cam.embed_url) return cam;
      const url = wetMetPlayer(cam.embed_url);
      if (!url) return cam;
      const name = resort.slug === "gunstock" ? gunstockLabels.get(cam.embed_url) ?? cam.name : cam.name;
      updated = true;
      return { ...cam, name, embed_url: url, last_checked_at: null, last_probe_ok: null, consecutive_failures: 0 };
    });
    return updated ? { ...resort, cams } : resort;
  }
  if (!site) return resort;
  let changed = false;
  let retired: Cam | undefined;
  const cams = resort.cams.map((cam): Cam => {
    if (cam.embed_type !== "iframe" || !cam.embed_url) return cam;
    const choice = site.cameras.get(cam.embed_url);
    if (!choice) return cam;
    const [anchor, name] = choice;
    changed = true;
    const link: Cam = {
      ...cam, name: name ?? cam.name, embed_type: "link", embed_url: site.page + anchor,
      last_checked_at: null, last_probe_ok: null, consecutive_failures: 0,
    };
    if (cam.embed_url === avalanche) retired = link;
    return link;
  });
  // Alphabetical order would make the retired view the first tile on a phone.
  if (retired) cams.sort((a, b) => Number(a === retired) - Number(b === retired));
  return changed ? { ...resort, cams, cam_page_url: site.page } : resort;
}
