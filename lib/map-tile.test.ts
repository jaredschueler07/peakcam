import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { MAPTILER_STYLE, MAP_TILE_CREDITS, mapTileUrl } from "./map-tile";

const source = (path: string): string => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

test("a resort's tile is the MapTiler tile that holds its point", () => {
  // Alta: 40.5883 N, 111.6358 W. At zoom 11 that is column 388, row 770.
  assert.equal(mapTileUrl(40.5883, -111.6358, "k"), "https://api.maptiler.com/maps/landscape/256/11/388/770@2x.webp?key=k");
  // Ski Portillo, south of the equator: 32.8353 S, 70.1295 W.
  assert.equal(mapTileUrl(-32.8353, -70.1295, "k"), "https://api.maptiler.com/maps/landscape/256/11/625/1221@2x.webp?key=k");
  assert.equal(mapTileUrl(0, 0, "k", 1), "https://api.maptiler.com/maps/landscape/256/1/1/1@2x.webp?key=k");
});

test("the edges of the world stay inside the tile grid", () => {
  for (const [lat, lng] of [[90, 180], [-90, -180], [85, 180], [-85, 179.999]] as const) {
    const [, x, y] = /\/11\/(-?\d+)\/(-?\d+)@2x/.exec(mapTileUrl(lat, lng, "k")!)!;
    assert.ok(Number(x) >= 0 && Number(x) < 2048, `x ${x} for ${lat},${lng}`);
    assert.ok(Number(y) >= 0 && Number(y) < 2048, `y ${y} for ${lat},${lng}`);
  }
});

test("no key or no point means no tile, never a keyless request", () => {
  for (const key of [undefined, null, "", "  \n"]) assert.equal(mapTileUrl(40.6, -111.6, key), null);
  assert.equal(mapTileUrl(undefined, -111.6, "k"), null);
  assert.equal(mapTileUrl(40.6, null, "k"), null);
  assert.equal(mapTileUrl(Number.NaN, -111.6, "k"), null);
  assert.equal(mapTileUrl(40.6, Number.POSITIVE_INFINITY, "k"), null);
});

test("a key is trimmed, and reserved characters in it are escaped", () => {
  assert.match(mapTileUrl(40.6, -111.6, " k\n")!, /\?key=k$/);
  assert.match(mapTileUrl(40.6, -111.6, "a&b=c")!, /\?key=a%26b%3Dc$/);
});

test("the dashboard credits the provider it draws, and no longer calls CARTO", () => {
  const widget = source("components/dashboard/DashboardWidget.tsx");
  assert.match(widget, /mapTileUrl\(resort\.lat, resort\.lng, process\.env\.NEXT_PUBLIC_MAPTILER_KEY\)/);
  assert.match(widget, /MAP_TILE_CREDITS\.map/);
  assert.doesNotMatch(widget, /carto/i);
  assert.deepEqual(MAP_TILE_CREDITS.map((c) => c.name), ["MapTiler", "OpenStreetMap contributors"]);
});

test("the small map uses the style the large map draws", () => {
  assert.ok(source("components/map/MapView.tsx").includes(`https://api.maptiler.com/maps/${MAPTILER_STYLE}/style.json`));
});

test("a map without a configured key uses a public style allowed by the site's connection policy", () => {
  const view = source("components/map/MapView.tsx");
  assert.ok(view.includes("https://tiles.openfreemap.org/styles/positron"));
  assert.doesNotMatch(view, /basemaps\.cartocdn\.com/);
  assert.match(source("next.config.ts"), /connect-src [^\n]+https:\/\/tiles\.openfreemap\.org /);
});
