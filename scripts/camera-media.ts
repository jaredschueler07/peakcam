// Admission for provider-specific media. Never add a shared cloud origin to
// the generic allowlist. A redirect target is valid only for its own source.
const snapshotNodes = new Set([
  3, 30, 33, 37, 42, 47, 53, 63, 73, 81, 94, 96, 106, 117, 125, 132, 134,
  136, 137, 138, 141, 143, 152, 157, 164,
].map(n => `https://s${n}.ipcamlive.com`));

const skaping = "https://skaping.s3.gra.io.cloud.ovh.net";
const skapingPaths = new Set([
  "cape-smokey", "Bromont/RM5", "bromont/rm-6", "bromont/rm4", "bromont-sommet",
  "bromont/haut-montagne", "blue-mountain/mountain-top", "blue-mountain/village",
  "banff/mount-norquay", "sommet-edelweiss/photo", "tourisme-gaspesie/val-d-irene",
  "tremblant/pic-flying-mile", "mont-tremblant/panoramique", "grouse-mountain/peak-cam",
  "massif-de-charlevoix", "les-sommets-saint-sauveur/parc-fun",
  "les-sommets-saint-sauveur/versant-avila", "les-sommets-saint-sauveur/piste-principale",
  "les-sommets-saint-sauveur/remontee",
]);

export function providerImage(url: URL): boolean {
  if (url.search || url.hash) return false;
  const path = url.pathname;
  switch (url.origin) {
    case skaping: {
      const prefix = path.match(/^\/(.+)\/\d{4}\/\d{2}\/\d{2}\/(?:hd\/|large\/)?\d{2}-\d{2}\.jpg$/)?.[1];
      return !!prefix && skapingPaths.has(prefix);
    }
    case "https://s3.amazonaws.com":
      return /^\/images\.repo\.mh\.wetmet\.net\/(?:162-04|196-0[123])-01\/current_thumbnail\.jpg$/.test(path);
    case "https://storage.googleapis.com": return path === "/shames_webcam_images/camera2-latest-timestamp.png";
    case "https://eaglecams.ci.juneau.ak.us": return /^\/eagle-ptarm-(?:top|bot)-cam-[23]\.jpeg$/.test(path);
    case "https://api.mtbachelor.com": return /^\/api\/v1\/cams\/mtn\/\d+$/.test(path);
    case "https://static.earthcam.com": return /^\/images\/myearthcam\/userthumbs\/8\/[\w.-]+\.jpg$/.test(path);
    case "https://skapingcan.quanteec.com": return /^\/contents\/encodings\/live\/[\w-]+\/thumbnail\.jpg$/.test(path);
    default: return false;
  }
}

// Only image requests may use these one-way transitions. Never forward headers,
// query credentials or cookies to a CDN. The target goes through publicHttps
// with a new DNS check, the same deadline and byte limit, and no further hops.
export function snapshotRedirect(from: URL, to: URL): boolean {
  if (to.protocol !== "https:" || to.username || to.password || to.hash || to.search) return false;
  if (/^https:\/\/(?:(?:g[013]|www)\.)?ipcamlive\.com$/.test(from.origin)) {
    return from.pathname === "/player/snapshot.php" && /^[\w-]{1,64}$/.test(from.searchParams.get("alias") ?? "") &&
      snapshotNodes.has(to.origin) && /^\/streams\/[\w-]{17}\/snapshot\.jpg$/.test(to.pathname);
  }
  if (from.origin === "https://api.skaping.com") {
    return /^\/(?:media\/getLatest|[\w-]+\/media\/latest\/hd\.jpg)$/.test(from.pathname) &&
      to.origin === skaping && providerImage(to);
  }
  if (from.origin === "https://skicastle.ca") {
    return to.origin === "https://www.skicastle.ca" && to.pathname === from.pathname &&
      /^\/images\/708[1-4]\/(?:video|webcamimage)\.jpg$/.test(to.pathname);
  }
  if (from.origin === "https://webcam.io") {
    const id = from.pathname.match(/^\/webcams\/(\w+)\/latest\.jpg$/)?.[1];
    const node = to.origin === "https://assets12.webcam.io" ? "12" : to.origin === "https://assets13.webcam.io" ? "13" : null;
    return !!node && !!id && to.pathname.startsWith(`/w${node}/${id}/`) &&
      /^\/w1[23]\/\w+\/\d{8}\/\d{6}-[a-f0-9]+\.jpg$/.test(to.pathname);
  }
  return false;
}
