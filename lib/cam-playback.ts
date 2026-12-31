import type { Cam } from "./types";
import { wetMetPlayer } from "./cam-url";

// Some official players block framing or serve a broken playlist behind
// a working preview. Keep the original cam IDs for favorites and reports.
// A change to the operator's embed URL automatically retires the fallback.
const springs = "https://www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx";
const laurel = "https://www.laurelmountainski.com/the-mountain/mountain-conditions/mountain-cams.aspx";
const windham = "https://www.windhammountainclub.com/mountain-cam/";
const avalanche = "https://player.brownrice.com/embed/sevenspringsavalanche";
const whitePass = "https://skiwhitepass.com/mountain-cams";
const couloir = "https://player.brownrice.com/embed/couloir";
const northViews = "https://player.brownrice.com/embed/mtrosesummit";
// Ignore the old snapshot-only passes that predate the confirmed playlist
// failures. New successful media checks restore the same view and favorites.
const failedPlaylists = new Map([
  [couloir, Date.parse("2026-12-31T00:30:03.747Z")],
  [northViews, Date.parse("2026-12-31T00:27:21.586Z")],
]);
const skiApache = "https://www.skiapache.com/mountain-info/live-webcams/";
const puntaVideo = "https://g3.ipcamlive.com/player/player.php?alias=6a2c31a02eaf9&skin=white&autoplay=1&mute=1&disableautofullscreen=1&disablezoombutton=1&disableframecapture=1&disablestorageplayer=1&disabledownloadbutton=1&disableplaybackspeedbutton=1";
const puntaSnapshot = "https://varitech.ar/cameras/cam001/latest.jpg";
const novicios = "https://g3.ipcamlive.com/player/player.php?alias=pistanovicios&autoplay=1";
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
  // The Couloir frame and snapshot still return 200 while its playlist
  // returns 404. Keep the other five streams available on the resort page.
  ["white-pass", { page: whitePass, cameras: new Map<string, [string, string?]>([
    [couloir, ["", "Couloir Express · Other White Pass cameras"]],
  ]) }],
  ["mt-rose", { page: "https://skirose.com/the-mountain-web-cams/", cameras: new Map<string, [string, string?]>([
    [northViews, ["", "North Views unavailable · Other resort cameras"]],
  ]) }],
  ["cerro-catedral", { page: "https://catedralaltapatagonia.com/webcams/", cameras: new Map<string, [string, string?]>([
    [puntaVideo, ["", "Punta Princesa video unavailable · Resort cameras"]],
  ]) }],
  ["nevados-de-chillan", { page: "https://www.nevadosdechillan.com/camaras", cameras: new Map<string, [string, string?]>([
    [novicios, ["", "Novicios unavailable · Other resort cameras"]],
  ]) }],
]);

// Correct only known retired pages, even when no cameras are listed.
export function currentCameraPage(url: string | null | undefined) {
  if (url === "https://www.skiapache.com/webcam") return skiApache;
  return url === "https://skiwhitepass.com/plan-your-visit/mountain-cams/" ? whitePass : url;
}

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
  if (resort.slug === "ski-apache") {
    const page = currentCameraPage(resort.cam_page_url);
    return page === resort.cam_page_url ? resort : { ...resort, cam_page_url: page };
  }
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
  let unavailable: Cam | undefined;
  const cams = resort.cams.map((cam): Cam => {
    if (cam.embed_type !== "iframe" || !cam.embed_url) return cam;
    const choice = site.cameras.get(cam.embed_url);
    if (!choice) return cam;
    const failedAt = failedPlaylists.get(cam.embed_url);
    if (failedAt && cam.last_probe_ok === true && cam.consecutive_failures === 0 &&
        cam.last_checked_at && Date.parse(cam.last_checked_at) > failedAt) return cam;
    const [anchor, name] = choice;
    changed = true;
    const link: Cam = {
      ...cam, name: name ?? cam.name, embed_type: "link", embed_url: site.page + anchor,
      last_checked_at: null, last_probe_ok: null, consecutive_failures: 0,
      still_url: null, still_captured_at: null, still_source: null,
    };
    if ([avalanche, couloir, northViews, puntaVideo, novicios].includes(cam.embed_url)) unavailable = link;
    return link;
  });
  // Keep working views first on mobile. The resort already supplies a
  // separately identified, same-view still for Punta Princesa.
  if (unavailable) {
    const priority = (cam: Cam) => {
      if (cam === unavailable) return 1;
      if (resort.slug === "cerro-catedral" && cam.embed_type === "image" && cam.embed_url === puntaSnapshot) return -1;
      return 0;
    };
    cams.sort((a, b) => priority(a) - priority(b));
  }
  if (resort.slug === "white-pass") {
    const page = currentCameraPage(resort.cam_page_url);
    if (changed) return { ...resort, cams, cam_page_url: page || site.page };
    return page === resort.cam_page_url ? resort : { ...resort, cam_page_url: page };
  }
  return changed ? { ...resort, cams, cam_page_url: site.page } : resort;
}
