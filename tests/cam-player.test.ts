import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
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
