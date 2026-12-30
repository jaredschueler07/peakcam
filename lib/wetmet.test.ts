import assert from "node:assert/strict";
import { test } from "node:test";
import cameraOrigins from "./cam-frame-origins.json";
import { camEmbedSrc, cameraFrameSrc, safeCamUrl } from "./cam-url";
import { resortPlayback } from "./cam-playback";
import type { Cam } from "./types";

const WETMET_CASES: readonly (readonly [string, string])[] = [
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-03-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-03-01&CFVER=CB&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-02-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-02-01&CFVER=CB&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-01-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=196-01-01&CFVER=WM&WIDTH=640&HEIGHT=480",
  ],
  [
    "https://api.wetmet.net/widgets/stream/frame.php?ruc=162-04-01",
    "https://api.wetmet.net/client-content/PlayerFrame.php?CAMERA=162-04-01&CFVER=WM&WIDTH=100%&HEIGHT=100%",
  ],
];

const WETMET_ORIGIN = "https://api.wetmet.net";
const GUNSTOCK_LEGACY = "https://api.wetmet.net/widgets/stream/frame.php?ruc=196-03-01";
const SILVER_MOUNTAIN_LEGACY = "https://api.wetmet.net/widgets/stream/frame.php?ruc=162-04-01";

test("maps the 4 exact legacy WetMet iframe URLs with literal percent signs", () => {
  for (const [raw, expected] of WETMET_CASES) {
    assert.equal(cameraFrameSrc(raw), expected);
    assert.equal(cameraFrameSrc(expected), expected);
    assert.equal(new URL(expected).origin, WETMET_ORIGIN);
    assert.equal(
      camEmbedSrc({ embed_type: "iframe", embed_url: raw, youtube_id: null }),
      expected,
    );
  }

  const silver = cameraFrameSrc(SILVER_MOUNTAIN_LEGACY);
  assert.ok(silver);
  assert.ok(silver.includes("WIDTH=100%&HEIGHT=100%"));
  assert.ok(!silver.includes("%25"));
});

test("leaves non-iframe links and image embeds untouched", () => {
  for (const [raw] of WETMET_CASES) {
    assert.equal(safeCamUrl(raw), raw);
    assert.equal(safeCamUrl(raw, ["https:", "http:"]), raw);
    assert.equal(
      camEmbedSrc({ embed_type: "image", embed_url: raw, youtube_id: null }),
      raw,
    );
  }

  const httpLegacy = "http://api.wetmet.net/widgets/stream/frame.php?ruc=196-03-01";
  assert.equal(safeCamUrl(httpLegacy), httpLegacy);
  assert.equal(cameraFrameSrc(httpLegacy), null);
});

test("unrecognized WetMet players and link-outs do not inherit a reviewed configuration", () => {
  assert.ok(cameraOrigins.includes(WETMET_ORIGIN));
  for (const raw of [
    GUNSTOCK_LEGACY + "&uid=test", GUNSTOCK_LEGACY + "#a", GUNSTOCK_LEGACY.replace("ruc", "uid"),
    GUNSTOCK_LEGACY.replace("03-01", "04-01"), GUNSTOCK_LEGACY.replace(".net/", ".net:443/"),
    GUNSTOCK_LEGACY.replace("frame.php", "other.php"), " " + GUNSTOCK_LEGACY,
  ]) {
    assert.equal(cameraFrameSrc(raw), new URL(raw).href);
  }
  assert.equal(cameraFrameSrc(GUNSTOCK_LEGACY.replace("api.", "user@api.")), null);
  assert.equal(cameraFrameSrc(GUNSTOCK_LEGACY.replace(".net", ".net.invalid")), null);
  assert.equal(camEmbedSrc({ embed_type: "link", embed_url: GUNSTOCK_LEGACY, youtube_id: null }), GUNSTOCK_LEGACY);
});

test("the official view, name and original camera ID agree on both resort pages and cards", () => {
  const expected = ["Historic Lodge", "Base Area", "Summit", "KREM 2 Camera"];
  for (const [i, [raw, player]] of WETMET_CASES.entries()) {
    const cam: Cam = {
      id: String(i), name: ["Base Area", "Historic Lodge", "Summit", "KREM 2 Camera"][i], resort_id: "r",
      embed_url: raw, embed_type:"iframe", elevation:null, youtube_id:null, is_active:true, consecutive_failures:0,
      auto_disabled:false, last_checked_at:"2026-12-29T20:00:00.000Z", last_probe_ok:true, created_at:"",
    };
    const other = { ...cam, id:"other", embed_url:raw + "&changed=1" };
    const original = { slug: i < 3 ? "gunstock" : "silver-mountain", cams:[cam, other] };
    const fixed = resortPlayback(original);
    assert.ok(fixed.cams[0].name.startsWith(expected[i]));
    assert.equal(fixed.cams[0].embed_url, player);
    assert.equal(fixed.cams[0].id, cam.id);
    assert.equal(fixed.cams[0].last_probe_ok, null);
    assert.equal(fixed.cams[1], other);
    assert.equal(resortPlayback(fixed), fixed);
    assert.equal(cam.embed_url, raw);
    assert.equal(resortPlayback({...original,slug:"unrelated"}).cams[0],cam);
  }
});
