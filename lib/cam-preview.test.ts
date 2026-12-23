import assert from "node:assert/strict";
import test from "node:test";
import type { Cam } from "./types";
import { availableCameras, cameraPreview, cameraPreviews, providerStill, structuredDataStill } from "./cam-preview";
import { readFileSync } from "node:fs";
import { camLive } from "./cam-health";
import { join } from "node:path";
const cam = (patch: Partial<Cam> = {}): Cam => ({ id: "image", resort_id: "resort", name: "Summit", elevation: null, embed_type: "image", embed_url: "https://cam.example/summit.jpg", youtube_id: null, is_active: true, auto_disabled: false, consecutive_failures: 0, last_checked_at: null, created_at: "2026-01-01", ...patch });
test("counts only enabled cameras with a usable source and rejects non-web URLs", () => {
  const cams=[cam(),cam({id:"disabled",is_active:false}),cam({id:"auto",auto_disabled:true}),cam({id:"bad",embed_url:"javascript:alert(1)"}),cam({id:"empty",embed_url:null}),cam({id:"site",embed_type:"link"})];
  assert.deepEqual(availableCameras(cams).map(c=>c.id),["image","site"]);
});
test("preview selection prefers a healthy still, with YouTube as fallback, without mutating source order", () => {
  const youtube=cam({id:"youtube",embed_type:"youtube",youtube_id:"dQw4w9WgXcQ",embed_url:null});
  const cams=[youtube,cam({id:"failing",consecutive_failures:2}),cam()];
  assert.deepEqual(cameraPreviews(cams).map(p=>p.cam.id),["image","youtube","failing"]);
  assert.deepEqual(cams.map(c=>c.id),["youtube","failing","image"]);
  assert.equal(cameraPreviews([youtube])[0].src,"https://i.ytimg.com/vi/dQw4w9WgXcQ/hqdefault.jpg");
});
test("links, iframes and insecure image sources remain available without pretending to have a thumbnail", () => {
  const cams=[cam({embed_type:"link"}),cam({embed_type:"iframe"}),cam({embed_url:"http://cam.example/still.jpg"})];
  assert.equal(availableCameras(cams).length,3);
  assert.deepEqual(cameraPreviews(cams),[]);
});
test("a recent health check does not label a still or thumbnail as live", () => {
  const preview=cameraPreviews([cam({last_checked_at:new Date().toISOString()})])[0];
  assert.equal(preview.label,"Camera still");
  assert.equal(preview.src,"https://cam.example/summit.jpg");
  assert.equal(availableCameras([cam({embed_type:"youtube",youtube_id:"invalid"})]).length,0);
});
test("supported player thumbnails use provider-published URLs and reject lookalike hosts", () => {
  const brown=cam({embed_type:"iframe",embed_url:"https://player.brownrice.com/embed/vailch21"});
  assert.equal(cameraPreviews([brown])[0].src,"https://player.brownrice.com/snapshot/vailch21");
  assert.equal(cameraPreviews([cam({embed_type:"iframe",embed_url:"https://aspen.roundshot.com/aspen/"})])[0].src,"https://aspen.roundshot.com/cams/91/thumbnail");
  assert.deepEqual(cameraPreviews([cam({...brown,embed_url:"https://player.brownrice.com.evil.example/embed/vailch21"})]),[]);
});
test("cameraPreview resolves one cam's still and never throws on a malformed URL", () => {
  assert.equal(cameraPreview(cam({embed_type:"iframe",embed_url:"https://player.brownrice.com/embed/mammothmain"}))?.src,"https://player.brownrice.com/snapshot/mammothmain");
  assert.equal(cameraPreview(cam({embed_type:"youtube",youtube_id:"awxz_oIlJE0",embed_url:null}))?.src,"https://i.ytimg.com/vi/awxz_oIlJE0/hqdefault.jpg");
  assert.equal(cameraPreview(cam({embed_type:"iframe",embed_url:"not a url"})),null);
  assert.equal(cameraPreview(cam({embed_type:"iframe",embed_url:"https://g1.ipcamlive.com/player/player.php?alias=x"}))?.src,"https://g1.ipcamlive.com/player/snapshot.php?alias=x");
  assert.equal(cameraPreview(cam({embed_type:"link"})),null);
});
test("brownrice stills resolve from regional hosts, snapshot URLs and longer player paths", () => {
  const still=(embed_url:string)=>cameraPreview(cam({embed_type:"iframe",embed_url}))?.src ?? null;
  assert.equal(still("https://live3.brownrice.com/embed/mtrose1"),"https://player.brownrice.com/snapshot/mtrose1");
  assert.equal(still("https://live2.brownrice.com/embed/wolfcreektreasure&em=1"),"https://player.brownrice.com/snapshot/wolfcreektreasure");
  assert.equal(still("https://player.brownrice.com/embed/windhammountainclub/timelapse/24hr"),"https://player.brownrice.com/snapshot/windhammountainclub");
  assert.equal(still("https://player.brownrice.com/snapshot/santafe"),"https://player.brownrice.com/snapshot/santafe");
  assert.equal(still("https://tsvweather.brownrice.com/embed/poco"),null);
  assert.equal(still("https://live1.brownrice.com.evil.example/embed/afbasearea"),null);
  assert.equal(still("http://live1.brownrice.com/embed/afbasearea"),null);
});
test("ipcamlive stills come from the player's own snapshot endpoint and reject lookalikes", () => {
  const still=(embed_url:string)=>cameraPreview(cam({embed_type:"iframe",embed_url}))?.src ?? null;
  assert.equal(still("https://www.ipcamlive.com/player/player.php?alias=corralco1&autoplay=1"),"https://www.ipcamlive.com/player/snapshot.php?alias=corralco1");
  assert.equal(still("https://g3.ipcamlive.com/player/player.php?alias=laguna"),"https://g3.ipcamlive.com/player/snapshot.php?alias=laguna");
  assert.equal(still("https://ipcamlive.com.evil.example/player/player.php?alias=x"),null);
  assert.equal(still("https://g1.ipcamlive.com/player/player.php"),null);
  assert.equal(still("https://g1.ipcamlive.com/player/player.php?alias=bad%20alias%2F.."),null);
  assert.equal(still("https://g1.ipcamlive.com/other.php?alias=x"),null);
});
test("ozolio posters and the Taos weather still resolve; lookalikes and other commands do not", () => {
  const still=(embed_url:string)=>cameraPreview(cam({embed_type:"iframe",embed_url}))?.src ?? null;
  assert.equal(still("https://relay.ozolio.com/pub.api?cmd=embed&oid=EMB_ZIGI00000147"),"https://relay.ozolio.com/pub.api?cmd=poster&oid=EMB_ZIGI00000147");
  assert.equal(still("https://relay.ozolio.com/pub.api?cmd=poster&oid=EMB_ZIGI00000147"),null);
  assert.equal(still("https://relay.ozolio.com.evil.example/pub.api?cmd=embed&oid=EMB_X"),null);
  assert.equal(still("https://tsvweather.brownrice.com/poco-webcam.php"),"https://tsvweather.brownrice.com/img/poco.jpg");
  assert.equal(still("https://tsvweather.brownrice.com/other.php"),null);
});
test("a captured still fills in only when the provider publishes none, and carries its capture time", () => {
  const captured=cam({id:"hls",embed_type:"iframe",embed_url:"https://tv.streamcasthd.com/live-stream-video-widget/laslenas",still_url:"https://x.supabase.co/storage/v1/object/public/cam-stills/hls/20261014-1500.jpg",still_captured_at:"2026-10-14T15:00:00Z"});
  assert.equal(providerStill(captured),null);
  assert.deepEqual(cameraPreview(captured),{cam:captured,src:captured.still_url,label:"Captured still",capturedAt:"2026-10-14T15:00:00Z"});
  const brown=cam({id:"brown",embed_type:"iframe",embed_url:"https://player.brownrice.com/embed/vailch21",still_url:"https://x.supabase.co/old.jpg",still_captured_at:"2026-10-01T00:00:00Z"});
  assert.equal(cameraPreview(brown)?.src,"https://player.brownrice.com/snapshot/vailch21");
  assert.equal(cameraPreview(brown)?.capturedAt,null);
  assert.equal(cameraPreview(cam({embed_type:"iframe",embed_url:"https://tv.streamcasthd.com/x",still_url:"http://insecure.example/still.jpg"})),null);
});
test("card order honours preview_rank and card_preview before health and provider type", () => {
  const cams=[
    cam({id:"unranked-healthy"}),
    cam({id:"excluded",preview_rank:0,card_preview:false}),
    cam({id:"rank2",preview_rank:2,consecutive_failures:2}),
    cam({id:"rank1-youtube",embed_type:"youtube",youtube_id:"dQw4w9WgXcQ",embed_url:null,preview_rank:1}),
    cam({id:"unranked-failing",consecutive_failures:1}),
  ];
  assert.deepEqual(cameraPreviews(cams).map(p=>p.cam.id),["rank1-youtube","rank2","unranked-healthy","unranked-failing"]);
  assert.equal(availableCameras(cams).length,5,"card_preview=false still counts as an available camera on the resort page");
});

test("providerStill and cameraPreview reject malformed or missing YouTube IDs", () => {
  for (const youtube_id of [null, "", "short", "bad/../../id", "too-long-youtube-id"]) {
    const c = cam({ embed_type: "youtube", embed_url: null, youtube_id });
    assert.equal(providerStill(c), null);
    assert.equal(cameraPreview(c), null);
  }
});

// review r3-2: the resort page's JSON-LD dropped a failing cam's snapshot from SkiResort.image ("as likely a 404
// as a picture") and then emitted that same URL as the cam's VideoObject.thumbnailUrl. One rule for both now.
test("structuredDataStill: a cam's still for structured data, unless it failed its last health check", () => {
  const CHECKED = "2026-12-08T12:00:00Z";
  const ipcam = (patch: Partial<Cam> = {}) => cam({ id: "conejo", embed_type: "iframe", embed_url: "https://g1.ipcamlive.com/player/player.php?alias=conejo", last_checked_at: CHECKED, ...patch });
  const SNAPSHOT = "https://g1.ipcamlive.com/player/snapshot.php?alias=conejo";
  // camLive true: the still the tile shows.
  assert.equal(structuredDataStill(ipcam()), SNAPSHOT);
  assert.equal(structuredDataStill(ipcam()), cameraPreview(ipcam())!.src);
  // camLive null (never checked): nothing says the still is broken, so it stays, as it does in SkiResort.image.
  assert.equal(structuredDataStill(ipcam({ last_checked_at: null })), SNAPSHOT);
  // camLive false: one or two failed probes, or auto-disabled. No URL, so the caller falls back to its own image.
  for (const patch of [{ consecutive_failures: 1 }, { consecutive_failures: 2 }, { auto_disabled: true }]) {
    assert.equal(structuredDataStill(ipcam(patch)), null, JSON.stringify(patch));
    assert.ok(cameraPreview(ipcam(patch)), "the tile still has its still to try: only structured data drops it");
  }
  // A player with no still has none to give, healthy or not.
  assert.equal(structuredDataStill(cam({ embed_type: "iframe", embed_url: "https://example.com/player", last_checked_at: CHECKED })), null);

  // It is the rule the page's image list already applies (drop camLive false, then take the preview), for
  // every health state, so the thumbnail and the image list cannot disagree about a URL.
  const imageListStill = (c: Cam) => (camLive(c) !== false ? (cameraPreview(c)?.src ?? null) : null);
  for (const patch of [{}, { last_checked_at: null }, { consecutive_failures: 1 }, { consecutive_failures: 3, auto_disabled: true }]) {
    for (const c of [ipcam(patch), cam({ last_checked_at: CHECKED, ...patch }), cam({ embed_type: "youtube", embed_url: null, youtube_id: "dQw4w9WgXcQ", last_checked_at: CHECKED, ...patch })]) {
      assert.equal(structuredDataStill(c), imageListStill(c), `${c.embed_type} ${JSON.stringify(patch)}`);
    }
  }
  // The page: every iframe thumbnail comes from it with the OG card as the fallback, and the image list keeps its filter.
  const page = readFileSync(join(__dirname, "..", "app", "resorts", "[slug]", "page.tsx"), "utf8");
  assert.match(page, /\? \{ thumbnailUrl: structuredDataStill\(cam\) \?\? ogImage, embedUrl: cam\.embed_url \}/);
  assert.match(page, /const camStills = activeCams\.filter\(\(cam\) => camLive\(cam\) !== false\)\.flatMap\(\(cam\) => \{\s*const still = cameraPreview\(cam\);/);
  assert.doesNotMatch(page, /thumbnailUrl: cameraPreview\(cam\)\?\.src \?\? ogImage/);
});

// review fix-1: r3-2 moved the iframe thumbnail onto structuredDataStill() and left the YouTube branch printing
// its poster URL whatever the health check said, so a failing YouTube cam was dropped from SkiResort.image
// and still listed as its VideoObject.thumbnailUrl.
test("the resort page's VideoObject thumbnails, YouTube and iframe, both fall back to the OG card for a failing cam", () => {
  const CHECKED = "2026-12-08T12:00:00Z";
  const youtube = (patch: Partial<Cam> = {}) => cam({ id: "yt", embed_type: "youtube", embed_url: null, youtube_id: "dQw4w9WgXcQ", last_checked_at: CHECKED, ...patch });
  // The rule the YouTube branch now asks: a poster while the cam passed its last check or has never been checked...
  assert.ok(structuredDataStill(youtube()));
  assert.ok(structuredDataStill(youtube({ last_checked_at: null })));
  // ...and none after one or two failed probes or an auto-disable, exactly where SkiResort.image drops it.
  for (const patch of [{ consecutive_failures: 1 }, { consecutive_failures: 2 }, { auto_disabled: true }]) {
    assert.equal(structuredDataStill(youtube(patch)), null, JSON.stringify(patch));
    assert.equal(camLive(youtube(patch)), false);
  }

  // The page is an async Server Component over live reads, so both branches are pinned at the source: the
  // only two thumbnailUrl lines it has, each decided by structuredDataStill(cam) with ogImage as the fallback.
  const page = readFileSync(join(__dirname, "..", "app", "resorts", "[slug]", "page.tsx"), "utf8");
  const thumbnails = (page.match(/thumbnailUrl: [^\n]*/g) ?? []).map((line) => line.trim());
  assert.deepEqual(thumbnails, [
    "thumbnailUrl: structuredDataStill(cam) ? `https://img.youtube.com/vi/${cam.youtube_id}/hqdefault.jpg` : ogImage,",
    "thumbnailUrl: structuredDataStill(cam) ?? ogImage, embedUrl: cam.embed_url }",
  ]);
  assert.doesNotMatch(page, /thumbnailUrl: `https:\/\/img\.youtube\.com/, "no YouTube thumbnail is emitted without the health rule");
});

test("the bare IPCamLive player publishes its own snapshot", () => {
  const player = cam({embed_type:"iframe",embed_url:"https://ipcamlive.com/player/player.php?alias=pow&autoplay=1"});
  assert.equal(providerStill(player)?.src,"https://ipcamlive.com/player/snapshot.php?alias=pow");
});
