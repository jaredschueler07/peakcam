// What the homepage's server HTML says before any script runs. The hero, the
// resort cards and the live-feed tiles used to ship with `opacity:0` written
// inline by a motion `initial` prop and only became visible after hydration
// (audit #11). The resting state has to be the visible one: an entrance is a
// CSS class, never an inline style.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { PeakHero } from "../components/home/PeakHero";
import { LiveWebcams } from "../components/home/LiveWebcams";
import { FeatureShowcase } from "../components/home/FeatureShowcase";
import type { Cam } from "../lib/types";

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1",
    resort_id: "r",
    name: "Mt Baldy",
    elevation: null,
    embed_type: "iframe",
    embed_url: "https://player.example.com/embed/baldy",
    youtube_id: null,
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: "2026-12-08T12:00:00Z",
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

/** Every inline style in the markup that would hide or dim its element. */
function hidingStyles(html: string): string[] {
  return [...html.matchAll(/style="([^"]*)"/g)]
    .map((match) => match[1])
    .filter((style) => /opacity:\s*0(?:\.\d+)?(?:;|$)/.test(style) || /visibility:\s*hidden/.test(style));
}

test("the hero's headline, subhead and CTA are visible in the server HTML", () => {
  const html = renderToStaticMarkup(createElement(PeakHero, { resortCount: 318, freshness: null }));
  assert.doesNotMatch(html, /style="[^"]*opacity/, "no inline opacity anywhere in the hero");
  assert.doesNotMatch(html, /style="[^"]*transform/, "no inline transform anywhere in the hero");
  assert.match(html, /<h1 [^>]*>Where’s it good\?<\/h1>/);
  assert.match(html, /Live webcams and real snow reports from the Rockies to the Andes\./);
  assert.match(html, /<a href="#conditions"[^>]*>See conditions →<\/a>/);
  assert.match(html, /Est\. 2025 · 318 Resorts/);
});

test("the hero's entrances are motion-safe CSS classes, and the scroll arrow is decorative", () => {
  const html = renderToStaticMarkup(createElement(PeakHero, { resortCount: 318, freshness: null }));
  assert.match(html, /<h1 class="[^"]*motion-safe:animate-hero-fade-2[^"]*"/);
  assert.match(html, /<a href="#conditions" class="[^"]*motion-safe:animate-hero-cta[^"]*"/);
  // Every animation class in the hero is gated on prefers-reduced-motion.
  const ungated = [...html.matchAll(/(\S*)animate-[a-z0-9-]+/g)].filter((match) => !match[1].endsWith("motion-safe:"));
  assert.deepEqual(ungated.map((match) => match[0]), []);
  assert.match(html, /<div aria-hidden="true" class="[^"]*motion-safe:animate-nudge-down[^"]*"><svg/);
});

test("live-feed tiles are visible in the server HTML", () => {
  const html = renderToStaticMarkup(
    createElement(LiveWebcams, { cams: [cam(), cam({ id: "cam-2", name: "Collins" })], resortCount: 318 }),
  );
  assert.deepEqual(hidingStyles(html), []);
  assert.doesNotMatch(html, /style="[^"]*transform/);
  assert.equal(html.match(/motion-safe:animate-enter-rise/g)?.length, 2, "one entrance class per tile");
  assert.match(html, />Mt Baldy<\/h3>/);
  assert.match(html, />Collins<\/h3>/);
});

// Audit #15: `cams.elevation` is free text; production holds bare digit
// strings, which the tile printed raw ("11068", no separator, no unit).
test("a live-feed tile prints the cam elevation through the shared formatter, or not at all", () => {
  const tile = (elevation: string | null) => renderToStaticMarkup(createElement(LiveWebcams, { cams: [cam({ elevation })] }));
  const pill = /<span class="mt-2 inline-block font-mono[^"]*">([^<]*)<\/span>/;
  assert.equal(tile("11068").match(pill)?.[1], "11,068′");
  assert.doesNotMatch(tile("11068"), />11068</);
  assert.equal(tile("12,840").match(pill)?.[1], "12,840′");
  for (const none of [null, "", "   ", "summit", "0"]) {
    assert.doesNotMatch(tile(none), pill, `${JSON.stringify(none)} gets no pill`);
  }
});

// Audit #12: BrowsePage renders the showcase slot twice (one copy per
// breakpoint), so the section itself may carry nothing that has to be unique.
// The two wrappers in BrowsePage hold the test ids.
test("the feature showcase carries no id or test id of its own", () => {
  const html = renderToStaticMarkup(createElement(FeatureShowcase, { resort: { slug: "alta", name: "Alta Ski Area" } }));
  assert.match(html, /^<section aria-label="More PeakCam features"/);
  assert.doesNotMatch(html, /data-testid=/);
  assert.doesNotMatch(html, /\sid="/);
});
