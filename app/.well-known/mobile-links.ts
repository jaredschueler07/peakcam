// Mirrors the two native route tables and tools/release/link_files.py.
// Only public identifiers belong here. Never supply a private key or profile.
const bundleID = "io.peakcam.app";
const canonical = "www.peakcam.io";
const exact = [
  "/", "/resorts", "/connect", "/map", "/compare", "/snow-report", "/ski-cams",
  "/passes", "/opening-dates", "/alerts", "/alerts/manage", "/favorites", "/dashboard",
  "/drop-in", "/auth", "/auth/update-password", "/account", "/about", "/privacy",
  "/terms", "/methodology", "/admin/bug-reports",
];

function domain(request: Request) {
  const host = (request.headers.get("host") ?? new URL(request.url).host).toLowerCase();
  return host === canonical || host === "peakcam.io" ? host : null;
}

function disabled() {
  return Response.json({ error: "Not found" }, { status: 404, headers: { "Cache-Control": "no-store" } });
}

function association(body: unknown) {
  return Response.json(body, { headers: { "Cache-Control": "public, max-age=3600" } });
}

export function appleResponse(request: Request, prefix?: string) {
  const host = domain(request);
  if (!host || !prefix || !/^[A-Z0-9]{10}$/.test(prefix)) return disabled();
  const components: Array<{ "/": string; exclude?: boolean; "?"?: Record<string, string> }> =
    exact.map(path => ({ "/": path }));
  // Only a signup confirmation on the canonical origin is an HTTPS auth link.
  if (host === canonical) {
    components.push({ "/": "/auth/callback", "?": { type: "signup", token_hash: "?*" } });
  }
  // Apple matches in order and wildcards can include slashes.
  components.push({ "/": "/resorts/*/*/*", exclude: true });
  for (const page of ["snow-report", "snow-forecast", "webcams", "history", "drop-in"]) {
    components.push({ "/": "/resorts/?*/" + page });
  }
  for (const parent of ["resorts", "passes", "ski-cams", "snow-report"]) {
    components.push({ "/": "/" + parent + "/*/*", exclude: true }, { "/": "/" + parent + "/?*" });
  }
  return association({ applinks: { details: [{ appIDs: [prefix + "." + bundleID], components }] } });
}

export function androidResponse(request: Request, signingCertificates?: string) {
  if (!domain(request) || !signingCertificates) return disabled();
  const fingerprints = [...new Set(signingCertificates.split(",").map(value => value.trim().toUpperCase()))];
  if (fingerprints.some(value => !/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(value))) return disabled();
  return association([{
    relation: ["delegate_permission/common.handle_all_urls"],
    target: { namespace: "android_app", package_name: bundleID, sha256_cert_fingerprints: fingerprints },
  }]);
}
