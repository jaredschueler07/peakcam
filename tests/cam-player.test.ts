import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { resortPlayback } from "../lib/cam-playback";
import { CamPlayer } from "../components/cam/CamPlayer";
import type { Cam } from "../lib/types";

// FavoriteButton builds a Supabase browser client while rendering; any
// well-formed values do, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const CHECKED = "2026-12-08T12:00:00Z";

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1",
    resort_id: "r",
    name: "Summit",
    elevation: null,
    embed_type: "youtube",
    embed_url: null,
    youtube_id: "abcdefghijk",
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: CHECKED,
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

const IPCAMLIVE = "https://g1.ipcamlive.com/player/player.php?alias=conejo";

function render(c: Cam, index = 0): string {
  return renderToStaticMarkup(createElement(CamPlayer, { cam: c, resortSlug: "ski-portillo", resortName: "Ski Portillo", index }));
}

/** The pulsing dot's animation class; present only on a tile that claims live. */
const PULSE = /livePulse/;

test("a cam that passed its last health check keeps the live prompt and the pulsing dot", () => {
  for (const c of [cam(), cam({ embed_type: "iframe", youtube_id: null, embed_url: IPCAMLIVE })]) {
    const html = render(c);
    assert.match(html, />Tap to load live cam<\/span>/);
    assert.match(html, PULSE);
  }
});

test("a cam that failed its last health check says so and makes no live claim", () => {
  for (const over of [{ consecutive_failures: 1 }, { consecutive_failures: 2 }, { auto_disabled: true }]) {
    const html = render(cam({ embed_type: "iframe", youtube_id: null, embed_url: IPCAMLIVE, ...over }));
    assert.match(html, />Offline at last check · Tap to try<\/span>/);
    assert.doesNotMatch(html, /Tap to load live cam/);
    assert.doesNotMatch(html, PULSE);
    // Degraded, not hidden: the tile, its button and its still are all there.
    assert.match(html, /<button class="absolute inset-0/);
    assert.doesNotMatch(html, /ipcamlive|<iframe/);
  }
});

test("a cam the health check has not reached yet is not called live either", () => {
  const html = render(cam({ last_checked_at: null }));
  assert.match(html, />Tap to load cam<\/span>/);
  assert.doesNotMatch(html, /Tap to load live cam/);
  assert.doesNotMatch(html, PULSE);
});

test("unclicked tiles load only local artwork, including the first two images", () => {
  for (const index of [0, 1, 3]) {
    for (const c of [cam(), cam({ embed_type: "image", embed_url: "https://operator.test/live.jpg" }),
      cam({ embed_type: "iframe", embed_url: IPCAMLIVE, still_url: "https://other.test/still.jpg" })]) {
      const html = render(c, index);
      assert.match(html, /src="\/images\/cam-placeholder.jpg"/);
      assert.doesNotMatch(html, /<iframe|<img[^>]+src="https?:|ytimg|operator\.test|ipcamlive|other\.test/);
    }
  }
});

test("an unapproved frame provider is offered as a link", () => {
  const html = render(cam({ embed_type: "iframe", embed_url: "https://new.test/feed" }));
  assert.match(html, /href="https:\/\/new.test\/feed" target="_blank" rel="noopener noreferrer"/);
  assert.doesNotMatch(html, /<iframe/);
});

test("image and link-out tiles are untouched: their prompts never said live", () => {
  const image = render(cam({ embed_type: "image", youtube_id: null, embed_url: "https://cams.example/summit.jpg" }), 5);
  assert.match(image, /Tap to load snapshot/);
  assert.doesNotMatch(image, /live cam|Offline at last check|Preview unavailable/);
  const link = render(cam({ embed_type: "link", youtube_id: null, embed_url: "https://resort.example/cams", consecutive_failures: 2 }));
  assert.match(link, /Opens on resort website/);
  assert.doesNotMatch(link, /live cam|Offline at last check|Preview unavailable/);
});

test("the first mobile camera points to a current view ahead of the retired Avalanche player", () => {
  const seven = (id: string) => cam({id, embed_type:"iframe", youtube_id:null, embed_url:"https://player.brownrice.com/embed/" + id});
  const cams = [seven("sevenspringsavalanche"), seven("sevensprings"), seven("sevenspringsnorthface")];
  const result = resortPlayback({slug:"seven-springs", cams});
  assert.deepEqual(result.cams.map(c => c.id), ["sevensprings", "sevenspringsnorthface", "sevenspringsavalanche"]);
  assert.equal(cams[0].id, "sevenspringsavalanche");
});

test("White Pass offers the current camera page after its other views for the offline Couloir player", () => {
  const player = (id: string) => cam({ id, embed_type: "iframe", youtube_id: null,
    embed_url: "https://player.brownrice.com/embed/" + id, last_probe_ok: true });
  const couloir = player("couloir");
  const base = player("whitepasslive");
  const page = "https://skiwhitepass.com/mountain-cams";
  const raw = { slug: "white-pass", cam_page_url: "https://skiwhitepass.com/plan-your-visit/mountain-cams/", cams: [couloir, base] };
  const result = resortPlayback(raw);
  assert.equal(result.cam_page_url, page);
  assert.equal(result.cams[0], base);
  const link = result.cams[1];
  assert.equal(link.id, couloir.id);
  assert.equal(link.embed_type, "link");
  assert.equal(link.embed_url, page);
  assert.equal(link.last_probe_ok, null);
  assert.equal(link.last_checked_at, null);
  assert.match(render(link), /Couloir Express/);
  assert.doesNotMatch(render(link), /<iframe|livePulse|Tap to load live cam/);
  assert.equal(resortPlayback(result), result);
  assert.equal(raw.cams[0], couloir);
  assert.equal(resortPlayback({ ...raw, slug: "unrelated" }).cams, raw.cams);
  const replacement = { ...raw, cams: [player("couloir2")] };
  assert.equal(resortPlayback(replacement).cams, replacement.cams);
  assert.equal(resortPlayback({ ...raw, cams: [] }).cam_page_url, page);
  const newer = { ...replacement, cam_page_url: "https://skiwhitepass.com/new-cameras" };
  assert.equal(resortPlayback(newer), newer);
  assert.equal(resortPlayback({ ...newer, cams: [couloir] }).cam_page_url, newer.cam_page_url);
});

test("Mt. Rose routes only the broken North Views playlist to the operator after playable views", () => {
  const down = cam({ id: "north", embed_type: "iframe", youtube_id: null, last_probe_ok: true,
    embed_url: "https://player.brownrice.com/embed/mtrosesummit", still_url: "https://example.com/frame.jpg" });
  const healthy = { ...down, id: "other", embed_url: "https://player.brownrice.com/embed/mtrose1" };
  const result = resortPlayback({ slug: "mt-rose", cams: [down, healthy] });
  const [first, link] = result.cams;
  assert.equal(first, healthy);
  assert.equal(link.id, "north");
  assert.equal(link.embed_url, "https://skirose.com/the-mountain-web-cams/");
  assert.equal(link.embed_type, "link");
  assert.equal(link.still_url, null);
  assert.equal(link.last_probe_ok, null);
  assert.match(render(link), /North Views unavailable/);
  assert.doesNotMatch(render(link), /<iframe|livePulse|Tap to load live cam/);
  assert.equal(resortPlayback({ slug: "another", cams: [down] }).cams[0], down);
  assert.equal(resortPlayback(result), result);
});

test("a successful playlist check after the confirmed outages restores native playback", () => {
  for (const [slug, id] of [["white-pass", "couloir"], ["mt-rose", "mtrosesummit"]]) {
    const good = cam({ id, embed_type: "iframe", youtube_id: null, last_probe_ok: true,
      last_checked_at: "2026-12-31T12:00:00Z", embed_url: "https://player.brownrice.com/embed/" + id });
    assert.equal(resortPlayback({ slug, cams: [good] }).cams[0], good);
    for (const patch of [{ last_probe_ok: false }, { last_probe_ok: null }, { consecutive_failures: 1 },
      { last_checked_at: null }, { last_checked_at: "invalid" }]) {
      assert.equal(resortPlayback({ slug, cams: [{ ...good, ...patch }] }).cams[0].embed_type, "link");
    }
  }
});

test("Ski Apache keeps its retryable player and uses the current resort link even with no active cams", () => {
  const apache = cam({ embed_type: "iframe", embed_url: "https://player.brownrice.com/embed/apache" });
  const raw = { slug: "ski-apache", cam_page_url: "https://www.skiapache.com/webcam", cams: [apache] };
  const current = "https://www.skiapache.com/mountain-info/live-webcams/";
  assert.equal(resortPlayback(raw).cam_page_url, current);
  assert.equal(resortPlayback(raw).cams[0], apache);
  assert.equal(resortPlayback({ ...raw, cams: [] }).cam_page_url, current);
  const newer = { ...raw, cam_page_url: "https://www.skiapache.com/new" };
  assert.equal(resortPlayback(newer), newer);
});

test("a restricted Andes camera keeps its ID and offers the resort page after working views", () => {
  for (const [slug, alias, page] of [
    ["cerro-catedral", "6a2c31a02eaf9&skin=white&autoplay=1&mute=1&disableautofullscreen=1&disablezoombutton=1&disableframecapture=1&disablestorageplayer=1&disabledownloadbutton=1&disableplaybackspeedbutton=1", "https://catedralaltapatagonia.com/webcams/"],
    ["nevados-de-chillan", "pistanovicios&autoplay=1", "https://www.nevadosdechillan.com/camaras"],
  ]) {
    const blocked = cam({id:"blocked", embed_type:"iframe", embed_url:"https://g3.ipcamlive.com/player/player.php?alias=" + alias, youtube_id:null});
    const other = cam({id:"other", embed_type:"iframe", embed_url:IPCAMLIVE, youtube_id:null});
    const still = cam({id:"still", embed_type:"image", embed_url:"https://varitech.ar/cameras/cam001/latest.jpg", youtube_id:null});
    const inputs = slug === "cerro-catedral" ? [blocked, other, still] : [blocked, other];
    const resolved = resortPlayback({slug, cams:inputs});
    const link = resolved.cams.at(-1)!;
    assert.equal(link.id, blocked.id);
    assert.equal(link.embed_url, page);
    assert.equal(link.embed_type, "link");
    assert.equal(link.last_checked_at, null);
    assert.match(render(link), /unavailable/);
    assert.doesNotMatch(render(link), /<iframe|livePulse|Tap to load live cam/);
    assert.equal(resolved.cams[0], slug === "cerro-catedral" ? still : other);
    assert.equal(inputs[0], blocked);
    assert.equal(resortPlayback(resolved), resolved);
    const updated = {slug, cams:[{...blocked, embed_url:blocked.embed_url + "&new=1"}]};
    assert.equal(resortPlayback(updated), updated);
    assert.equal(resortPlayback({slug:"unrelated", cams:inputs}).cams, inputs);
  }
});

test("operator-restricted players offer the matching public camera without claiming verified playback", () => {
  for (const [slug, key, site] of [
    ["seven-springs", "sevensprings", "www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx#webcam_brownrice_1"],
    ["seven-springs", "sevenspringstahoe", "www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx#webcam_brownrice_2"],
    ["seven-springs", "sevenspringsnorthface", "www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx#webcam_brownrice_3"],
    ["seven-springs", "sevenspringstubing", "www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx#webcam_brownrice_4"],
    ["seven-springs", "sevenspringsavalanche", "www.7springs.com/the-mountain/mountain-conditions/mountain-cams.aspx"],
    ["laurel-mountain", "laurelmainlodge", "www.laurelmountainski.com/the-mountain/mountain-conditions/mountain-cams.aspx#webcam_brownrice_1"],
    ["windham", "windhammountainclub/timelapse/24hr", "www.windhammountainclub.com/mountain-cam/"],
  ]) {
    const raw = cam({embed_type:"iframe", embed_url:"https://player.brownrice.com/embed/" + key, youtube_id:null, last_probe_ok:true});
    const resort = {slug, cams:[raw], cam_page_url:"https://example.org/"};
    const result = resortPlayback(resort);
    const link = result.cams[0];
    assert.equal(link.embed_type, "link");
    assert.equal(link.embed_url, "https://" + site);
    assert.equal(link.id, raw.id);
    assert.equal(link.last_checked_at, null);
    assert.equal(link.last_probe_ok, null);
    assert.equal(result.cam_page_url, link.embed_url.split("#")[0]);
    assert.equal(raw.embed_type, "iframe");
    const html = render(link);
    assert.ok(html.includes('href="https://' + site + '"'));
    assert.doesNotMatch(html, /<iframe|livePulse|Tap to load live cam/);
    if (key.endsWith("avalanche")) assert.match(html, /Avalanche unavailable/);
    assert.equal(resortPlayback(result), result);
    assert.equal(resortPlayback({...resort,slug:"another-resort"}).cams[0],raw);
    const changed = {...resort,cams:[{...raw,embed_url:raw.embed_url + "?updated"}]};
    assert.equal(resortPlayback(changed), changed);
  }
});
