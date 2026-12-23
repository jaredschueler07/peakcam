import { test } from "node:test";
import assert from "node:assert/strict";
import { resortTimeZone } from "./resort-timezone";

const idaho = (lat: number | null, lng: number) => resortTimeZone({ state: "ID", country: "US", lat, lng });

test("Idaho: only the panhandle is on Pacific time", () => {
  // South-west Idaho lies west of the panhandle's longitude but keeps Mountain time.
  assert.equal(idaho(44.8236, -116.4189), "America/Denver"); // Brundage
  assert.equal(idaho(44.69, -115.7042), "America/Denver"); // Tamarack
  assert.equal(idaho(43.7636, -116.1011), "America/Denver"); // Bogus Basin
  assert.equal(idaho(43.6877, -114.351), "America/Denver"); // Sun Valley
  assert.equal(idaho(48.3683, -116.6203), "America/Los_Angeles"); // Schweitzer
  assert.equal(idaho(47.5405, -116.1327), "America/Los_Angeles"); // Silver Mountain
  assert.equal(idaho(47.4631, -115.7092), "America/Los_Angeles"); // Lookout Pass
});

test("Idaho without a latitude falls back to the longitude split", () => {
  assert.equal(idaho(null, -116.6203), "America/Los_Angeles");
  assert.equal(resortTimeZone({ state: "ID", country: "US", lng: -111.6303 }), "America/Denver");
});

const bc = (lat: number | null, lng: number) => resortTimeZone({ state: "BC", country: "CA", lat, lng });

const BC_MOUNTAIN_RESORTS: readonly [string, number, number][] = [
  ["fernie", 49.4632, -115.0862],
  ["kicking-horse", 51.2976, -117.0486],
  ["kimberley", 49.6891, -116.006],
  ["panorama", 50.4603, -116.238],
];

const BC_PACIFIC_RESORTS: readonly [string, number, number][] = [
  ["whitewater", 49.4411, -117.1629],
  ["red-mountain", 49.1024, -117.8195],
  ["revelstoke", 50.9572, -118.1566],
  ["big-white", 49.7272, -118.9358],
  ["silverstar", 50.3572, -119.0594],
  ["baldy-mountain", 49.1528, -119.2364],
  ["sun-peaks", 50.8831, -119.8872],
  ["apex-mountain", 49.3878, -119.904],
  ["manning-park", 49.0675, -120.917],
  ["sasquatch-mountain", 49.3769, -121.935],
  ["powder-king", 55.3641, -122.6119],
  ["mt-seymour", 49.3654, -122.9483],
  ["whistler-blackcomb", 50.1158, -122.9542],
  ["grouse-mountain", 49.381, -123.082],
  ["cypress-mountain", 49.3956, -123.203],
  ["mount-washington-alpine", 49.743, -125.307],
  ["hudson-bay-mountain", 54.776, -127.29],
  ["shames-mountain", 54.4842, -128.954],
];

test("BC: RDEK resorts and Golden/Kicking Horse use America/Edmonton without a slug", () => {
  for (const [name, lat, lng] of BC_MOUNTAIN_RESORTS) {
    assert.equal(bc(lat, lng), "America/Edmonton", name);
  }
});

test("BC: all other 18 resorts and nearby controls stay on America/Vancouver", () => {
  for (const [name, lat, lng] of BC_PACIFIC_RESORTS) {
    assert.equal(bc(lat, lng), "America/Vancouver", name);
  }
  // Whitewater latitude at Kicking Horse longitude, plus missing latitude.
  assert.equal(bc(49.4411, -117.0486), "America/Vancouver");
  assert.equal(bc(49.0955, -116.5135), "America/Vancouver"); // Creston
  assert.equal(bc(51.3, -117.52), "America/Vancouver"); // Rogers Pass
  assert.equal(resortTimeZone({ state: "BC", country: "CA", lng: -115.0862 }), "America/Vancouver");
});

test("BC: optional slug explicitly matches the four permanent-MDT resorts", () => {
  for (const [slug] of BC_MOUNTAIN_RESORTS) {
    assert.equal(resortTimeZone({ state: "BC", country: "CA", slug, lat: null, lng: -117 }), "America/Edmonton", slug);
  }
  assert.equal(resortTimeZone({ state: "BC", country: "CA", slug: "whitewater", lat: 49.4411, lng: -117.1629 }), "America/Vancouver");
});
