// What the homepage's server HTML says before any script runs. The hero, the
// resort cards and the live-feed tiles used to ship with `opacity:0` written
// inline by a motion `initial` prop and only became visible after hydration
// (audit #11). The resting state has to be the visible one: an entrance is a
// CSS class, never an inline style.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { PeakHero } from "../components/home/PeakHero";
import { LiveWebcams } from "../components/home/LiveWebcams";
import { FeatureShowcase } from "../components/home/FeatureShowcase";
import { PowderTicker } from "../components/home/PowderTicker";
import { SnowCams } from "../components/home/SnowCams";
import type { Cam, ResortWithData } from "../lib/types";

// BrowsePage's favourites hook builds a Supabase browser client while
// rendering; any well-formed values do, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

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

// ── Audit #20 ────────────────────────────────────────────────

/** A resort the "Best right now" strip accepts: in season, rated, two active cams. */
function featuredResort(slug: string): ResortWithData {
  return {
    id: slug, name: `Resort ${slug}`, slug, state: "CO", country: "US", region: "Colorado Rockies", lat: 39.6, lng: -106.4,
    website_url: null, cam_page_url: null, cond_rating: "good", snotel_station_id: "1234:CO:SNTL",
    x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: "2026-01-01T00:00:00Z",
    snow_report: {
      id: `s-${slug}`, resort_id: slug, base_depth: 36, new_snow_24h: 4, new_snow_48h: 6, trails_open: null, trails_total: null,
      lifts_open: null, lifts_total: null, conditions: null, source: "snotel", updated_at: "2026-12-09T12:00:00Z",
      swe_in: 9.5, pct_of_normal: 95, trend_7d: "stable", outlook: "stable", auto_cond_rating: "good", snowing_now: false,
    },
    cams: [cam({ id: `${slug}-1`, resort_id: slug }), cam({ id: `${slug}-2`, resort_id: slug, name: "Collins" })],
  };
}

/** The browse section of the home page as the server sends it, on 9 December (in season up north). */
async function browseHtml(t: TestContext): Promise<string> {
  t.mock.timers.enable({ apis: ["Date"], now: Date.parse("2026-12-09T18:00:00Z") });
  const { BrowsePage } = await import("../components/browse/BrowsePage");
  return renderToStaticMarkup(
    createElement(AppRouterContext.Provider, { value: ROUTER }, createElement(BrowsePage, {
      resorts: [featuredResort("alpha"), featuredResort("bravo")],
      powderRows: [{ slug: "alpha", name: "Resort alpha", snow24h: 10, modelEstimate: false }],
    })),
  );
}

test("the poster nav and the header nav are both labelled, with different names", async (t) => {
  const hero = renderToStaticMarkup(createElement(PeakHero, { resortCount: 318, freshness: null }));
  assert.equal(hero.match(/<nav /g)?.length, 1);
  assert.match(hero, /<nav aria-label="Page top navigation" /);

  const browse = await browseHtml(t);
  const navs = [...browse.matchAll(/<nav ([^>]*)>/g)].map((match) => match[1]);
  assert.equal(navs.length, 1, "the Header's desktop nav; the phone menu nav only exists while it is open");
  assert.match(navs[0], /^aria-label="Main navigation" /);
});

test("poster links and filter chips grow to 44px on a coarse pointer only", async (t) => {
  const hero = renderToStaticMarkup(createElement(PeakHero, { resortCount: 318, freshness: null }));
  const nav = hero.slice(hero.indexOf("<nav "), hero.indexOf("</nav>"));
  const links = [...nav.matchAll(/<a class="([^"]*)"[^>]*>([^<]*)</g)].filter((match) => match[2] !== "");
  assert.ok(links.length >= 5, "the menu links and Sign In");
  assert.equal(links.at(-1)?.[2], "Sign In");
  for (const [, className, label] of links) {
    assert.match(className, /(^|\s)inline-flex items-center pointer-coarse:min-h-11(\s|$)/, label);
    assert.doesNotMatch(className, /(^|\s)min-h-11(\s|$)/, `${label}: the desktop size is unchanged`);
  }

  const browse = await browseHtml(t);
  // FilterChip: the phone row's "The Goods" plus the md+ feature and condition chips.
  const chips = [...browse.matchAll(/<button type="button"[^>]*aria-pressed="(?:true|false)"[^>]*class="(inline-flex items-center gap-1\.5 rounded-full px-4 py-2 [^"]*)"/g)].map((match) => match[1]);
  assert.equal(chips.length, 9);
  for (const className of chips) assert.match(className, / min-h-\[40px\] pointer-coarse:min-h-11 /);
});

// The clear-search button grew to 44px on a coarse pointer with nothing to
// centre its icon (Preflight makes an svg a block, so it sat 2px left) and the
// input kept the 40px of right padding that only clears the 32px desktop
// button. "Show map" beside the 44px sort buttons stayed 37px.
test("the search box and the map toggle fit a coarse pointer, and keep their desktop size", async (t) => {
  const browse = await browseHtml(t);
  const input = browse.match(/<input [^>]*id="resort-search"[^>]*class="([^"]*)"/)?.[1];
  assert.ok(input, "no search input");
  // The 44px button sits 8px from the edge: typed text stops 56px short of it, not 40.
  assert.match(input, /(^|\s)pr-10 pointer-coarse:pr-14(\s|$)/);

  const toggle = browse.match(/<button class="([^"]*)"><svg [^>]*><path [^>]*><\/path><\/svg>Show map<\/button>/)?.[1];
  assert.ok(toggle, "no map toggle");
  assert.match(toggle, /(^|\s)py-2 pointer-coarse:min-h-11(\s|$)/);
  assert.doesNotMatch(toggle, /(^|\s)min-h-11(\s|$)/, "the desktop size is unchanged");

  // The clear button only renders once something is typed, so it is read from the source.
  const source = readFileSync("components/browse/BrowsePage.tsx", "utf8");
  const clear = source.match(/<button\s[^>]*?onClick=\{handleClearSearch\}[^>]*?aria-label="Clear search"/)?.[0];
  assert.ok(clear, "no clear-search button");
  assert.match(clear, /\stype="button"\s/);
  assert.match(clear, /className="[^"]*\binline-flex items-center justify-center p-2 pointer-coarse:p-3 pointer-coarse:min-h-11 pointer-coarse:min-w-11\b/);
  assert.doesNotMatch(clear, /className="[^"]*(?<![:\w-])min-[hw]-11\b/, "the desktop size is unchanged");
});

// The md+ sort row is four plain buttons, not FilterChips. The phone sheet's
// sort chips say which one is chosen (aria-pressed); these said nothing, and
// had no type.
test("the desktop sort buttons report which sort is chosen", async (t) => {
  const browse = await browseHtml(t);
  const sorts = [...browse.matchAll(/<button ([^>]*)>(Popular|Best|Snow|Name)<\/button>/g)].map((match) => ({ attributes: match[1], label: match[2] }));
  assert.deepEqual(sorts.map((sort) => sort.label), ["Popular", "Best", "Snow", "Name"]);
  for (const { attributes, label } of sorts) assert.match(attributes, /^type="button" aria-pressed="(?:true|false)" class="/, label);
  assert.deepEqual(sorts.filter((sort) => sort.attributes.includes('aria-pressed="true"')).map((sort) => sort.label), ["Popular"], "the default sort");
});

test("the Best right now strip and the ticker print inches with the double prime", async (t) => {
  const browse = await browseHtml(t);
  const strip = browse.match(/<a class="group relative flex-shrink-0 w-72[^"]*" href="\/resorts\/alpha">([\s\S]*?)<\/a>/)?.[1];
  assert.ok(strip, "no Best right now card");
  // The unit rides on the value, as on the resort cards; the labels are plain.
  assert.match(strip, />36″<\/div><div class="pc-eyebrow mt-1" style="font-size:9\.5px">Base<\/div>/);
  assert.match(strip, />4″<\/div><div class="pc-eyebrow mt-1" style="font-size:9\.5px">24h<\/div>/);
  // The "Pow Day" banner.
  assert.match(browse, />\+10″<\/span>/);
  // No straight quote stands in for inches anywhere in the browse markup.
  assert.doesNotMatch(browse, /[\d>]&quot;</);

  const ticker = renderToStaticMarkup(createElement(PowderTicker, { rows: [{ slug: "x", name: "X", snow24h: 10, modelEstimate: false }] }));
  assert.match(ticker, />\+10″<\/span>/);
  assert.doesNotMatch(ticker, /&quot;/);
});

// The marquee renders every row twice so the loop closes. The clone is for
// sighted motion only: it is aria-hidden, and under Reduce Motion (where the
// row wraps instead of scrolling) it is not displayed, so no name shows twice.
test("the ticker's marquee clone is hidden from assistive tech and under reduced motion", () => {
  const rows = [
    { slug: "shames", name: "Shames Mountain", snow24h: 10, modelEstimate: false },
    { slug: "alta", name: "Alta", snow24h: 9, modelEstimate: true },
  ];
  const html = renderToStaticMarkup(createElement(PowderTicker, { rows }));
  const items = [...html.matchAll(/<div (aria-hidden="true" )?class="(flex items-center gap-2 shrink-0[^"]*)">/g)];
  assert.equal(items.length, 4, "two rows, each rendered twice");
  for (const [index, item] of items.entries()) {
    const clone = index >= rows.length;
    assert.equal(item[1] !== undefined, clone, `item ${index} aria-hidden`);
    assert.equal(item[2].includes("motion-reduce:hidden"), clone, `item ${index} motion-reduce:hidden`);
  }
  // The scrolling row itself stops and wraps under Reduce Motion.
  assert.match(html, /motion-safe:animate-ticker motion-reduce:flex-wrap motion-reduce:whitespace-normal/);
  assert.equal(renderToStaticMarkup(createElement(PowderTicker, { rows: [] })), "");
});

// app/page.tsx mounts the live-feed and snow-forecast sections with no
// <Suspense> boundary. A boundary there made React deliver each section as a
// hidden segment after the footer that an inline script swapped in, so
// "Live feeds" never appeared without JavaScript. That is only safe while
// neither component suspends, which this pins.
test("the live-feed and snow-forecast sections render to completion outside a Suspense boundary", () => {
  // renderToStaticMarkup throws if a component suspends with no boundary above it.
  const live = renderToStaticMarkup(createElement(LiveWebcams, { cams: [cam()], resortCount: 318 }));
  assert.match(live, /^<section /);
  assert.match(live, />Live <em [^>]*>feeds<\/em>\.<\/h2>/);

  const snowing = featuredResort("alpha");
  snowing.snow_report = { ...snowing.snow_report!, snowing_now: true };
  const snowCams = renderToStaticMarkup(createElement(SnowCams, { snowCams: [{ cam: cam(), resort: snowing }] }));
  assert.equal(snowCams, "", "the server has no clock for a snowing-this-hour claim, so the section waits for the browser");

  const page = readFileSync("app/page.tsx", "utf8");
  assert.match(page, /<LiveWebcams /);
  assert.match(page, /<SnowCams /);
  assert.doesNotMatch(page, /<Suspense\b[^>]*>\s*<(?:LiveWebcams|SnowCams)\b/);
  // What would make them suspend (or bail out of static rendering) later.
  for (const file of ["components/home/LiveWebcams.tsx", "components/home/SnowCams.tsx"]) {
    assert.doesNotMatch(readFileSync(file, "utf8"), /useSearchParams|next\/dynamic|\blazy\(|\buse\(/, file);
  }
});
