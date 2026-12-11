// ─────────────────────────────────────────────────────────────
// One static map tile, for a small picture of where a resort is.
//
// The dashboard draws it behind a resort card that has no camera. It is a
// plain <img>, not a map: one 256 px tile at 2x, which MapTiler bills as a
// single request. The interactive map (components/map/MapView.tsx) uses the
// same provider, style and key.
//
// These tiles came from CARTO's keyless basemap until December 2026, when
// that address began to answer "API KEY REQUIRED" drawn as a picture. It is
// still a 200 with an image type, so an <img> onError never fires: a
// provider that wants a key must never be called without one.
// ─────────────────────────────────────────────────────────────

/** The style MapView draws, so the small map and the large one match. */
export const MAPTILER_STYLE = "landscape";

/** Both credits MapTiler asks for beside its tiles (the `attribution` field of the style's tiles.json). */
export const MAP_TILE_CREDITS = [
  { name: "MapTiler", href: "https://www.maptiler.com/copyright/" },
  { name: "OpenStreetMap contributors", href: "https://www.openstreetmap.org/copyright" },
] as const;

/** The latitude where the Web Mercator square ends; a tile row past it does not exist. */
const MAX_LAT = 85;

/** The tile that holds a point, or null when the point or the key is missing. */
export function mapTileUrl(lat: number | null | undefined, lng: number | null | undefined, key: string | null | undefined, zoom = 11): string | null {
  // A key pasted into an environment variable can end in a newline, which a URL would carry as %0A.
  const trimmedKey = key?.trim();
  if (!trimmedKey || typeof lat !== "number" || typeof lng !== "number" || !Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  const n = 2 ** zoom;
  const latRad = (Math.max(-MAX_LAT, Math.min(MAX_LAT, lat)) * Math.PI) / 180;
  const x = Math.min(n - 1, Math.max(0, Math.floor(((lng + 180) / 360) * n)));
  const y = Math.floor(((1 - Math.log(Math.tan(latRad) + 1 / Math.cos(latRad)) / Math.PI) / 2) * n);
  return `https://api.maptiler.com/maps/${MAPTILER_STYLE}/256/${zoom}/${x}/${y}@2x.webp?key=${encodeURIComponent(trimmedKey)}`;
}
