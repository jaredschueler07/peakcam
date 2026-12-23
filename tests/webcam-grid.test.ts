import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { WebcamGrid } from "../components/resort/WebcamGrid";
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
    embed_type: "iframe",
    embed_url: "https://player.example.com/embed/summit",
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: CHECKED,
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

/** The health word under one cam tile: the bold first span of its health line. */
function healthWord(c: Cam): string {
  const html = renderToStaticMarkup(createElement(WebcamGrid, { cams: [c], resortSlug: "alta", resortName: "Alta Ski Area", resortUrl: null, timelines: {} }));
  const match = html.match(/<p class="mt-1 px-1 font-mono[^"]*"><span class="font-bold [^"]*">([^<]*)<\/span>/);
  assert.ok(match, "health line not found");
  return match[1];
}

/** The health line text rendered under one cam tile. */
function healthLine(c: Cam): string {
  const html = renderToStaticMarkup(createElement(WebcamGrid, { cams: [c], resortSlug: "alta", resortName: "Alta Ski Area", resortUrl: null, timelines: {} }));
  const match = html.match(/<p class="mt-1 px-1 font-mono[^"]*">(.*?)<\/p>/);
  assert.ok(match, "health line not found");
  return match[1].replace(/<[^>]+>/g, "");
}

test("cam health lines describe players, snapshots, links, failed checks, and unchecked cams truthfully", () => {
  assert.equal(healthWord(cam()), "Live");
  assert.equal(healthWord(cam({ embed_type: "youtube", youtube_id: "abcdefghijk", embed_url: null })), "Live");
  assert.equal(healthWord(cam({ consecutive_failures: 1 })), "Failed last check");
  assert.equal(healthWord(cam({ last_checked_at: null })), "Not yet checked");
  assert.equal(healthWord(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg" })), "Snapshot passed last check");
  assert.equal(healthWord(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg", consecutive_failures: 1 })), "Snapshot failed last check");
  assert.equal(healthWord(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg", last_checked_at: null })), "Not yet checked");
  assert.match(healthLine(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg" })), /^Snapshot passed last check · (?!checked)/);
  assert.match(healthLine(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg", consecutive_failures: 1 })), /^Snapshot failed last check · (?!checked)/);
  assert.match(healthLine(cam()), /^Live · checked /);
  assert.match(healthLine(cam({ embed_type: "youtube", youtube_id: "abcdefghijk", embed_url: null })), /^Live · checked /);
  assert.match(healthLine(cam({ consecutive_failures: 1 })), /^Failed last check · (?!checked)/);
});

test("a link-out is never called live: its probe only ever saw a web page answer (audit #9)", () => {
  const link = (over: Partial<Cam> = {}) => cam({ embed_type: "link", embed_url: "https://resort.example/cams", ...over });
  assert.equal(healthWord(link()), "Link working");
  assert.equal(healthWord(link({ consecutive_failures: 2 })), "Link failed last check");
  assert.equal(healthWord(link({ last_checked_at: null })), "Not yet checked");
  assert.match(healthLine(link()), /^Link working · checked .* · opens on the resort site$/);
  assert.match(healthLine(link({ consecutive_failures: 2 })), /^Link failed last check · (?!checked).* · opens on the resort site$/);
});

// The health line is 11px mono on the page's paper. Bright alpen is 3.23:1 on
// cream and 3.62:1 on cream-50 there; alpen-dk is 4.99:1 and 5.60:1
// (tests/design-tokens.test.ts computes both).
test("a failed cam's health word is alpen-dk, the accent that clears AA on paper", () => {
  const tone = (c: Cam) => {
    const html = renderToStaticMarkup(createElement(WebcamGrid, { cams: [c], resortSlug: "alta", resortName: "Alta Ski Area", resortUrl: null, timelines: {} }));
    return html.match(/<p class="mt-1 px-1 font-mono text-\[11px\][^"]*"><span class="([^"]*)">/)?.[1];
  };
  assert.equal(tone(cam({ consecutive_failures: 1 })), "font-bold text-alpen-dk", "Failed last check");
  assert.equal(tone(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg", consecutive_failures: 1 })), "font-bold text-alpen-dk", "Snapshot failed last check");
  assert.equal(tone(cam({ embed_type: "link", embed_url: "https://resort.example/cams", consecutive_failures: 2 })), "font-bold text-alpen-dk", "Link failed last check");
  // The other two words keep their colours.
  assert.equal(tone(cam()), "font-bold text-forest");
  assert.equal(tone(cam({ embed_type: "image", embed_url: "https://cams.example/summit.jpg" })), "font-bold text-forest");
  assert.equal(tone(cam({ last_checked_at: null })), "font-bold text-bark");
});

test("every listed cam gets a tile, whatever its health", () => {
  const cams = [cam(), cam({ id: "cam-2", consecutive_failures: 2 }), cam({ id: "cam-3", embed_type: "link", embed_url: "https://resort.example/cams" })];
  const html = renderToStaticMarkup(createElement(WebcamGrid, { cams, resortSlug: "alta", resortName: "Alta Ski Area", resortUrl: null, timelines: {} }));
  assert.equal((html.match(/<li id="cam-/g) ?? []).length, 3);
  assert.match(html, /<ol[^>]+aria-label="Webcams"/);
});
