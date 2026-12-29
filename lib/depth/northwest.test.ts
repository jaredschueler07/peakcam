import assert from "node:assert/strict";
import test from "node:test";
import type { DepthSource } from "./types";
import { northwestSources } from "./northwest";
import { MAX_BODY } from "./report-body";

const YEAR = 2026;
const YY = String(YEAR % 100).padStart(2, "0");

function bySlug(slug: string): DepthSource {
  const found = northwestSources.find((entry) => entry.slug === slug);
  assert.ok(found, `missing source ${slug}`);
  return found;
}

function page(
  url: string,
  rawTitle: string,
  body: string,
  opts: { canonical?: string | null; ogUrl?: string | null; extraHead?: string; extraBody?: string } = {},
): string {
  const canonical = opts.canonical === null ? "" : `<link rel="canonical" href="${opts.canonical ?? url}" />`;
  const ogUrl = opts.ogUrl === null ? "" : `<meta property="og:url" content="${opts.ogUrl ?? url}" />`;
  return `<!doctype html><html><head><title>${rawTitle}</title>${canonical}${ogUrl}${opts.extraHead ?? ""}</head><body>${body}${opts.extraBody ?? ""}</body></html>`;
}

const ANTHONY_TITLE = "Bert&#039;s Report &amp; Weather - Anthony Lakes Mountain Resort";
const BRUNDAGE_TITLE = "Snow Report - Brundage Mountain Resort";
const DISCOVERY_TITLE = "Snow Report &#8211; Discovery Ski Area";
const LOST_TRAIL_TITLE = "Snow Report - Lost Trail Ski Area";
const ASHLAND_TITLE = "Mountain Report &#8211; Mt. Ashland Ski Area";
const SKIBOWL_TITLE = "Winter Condition &amp; Lift Status | Mt. Hood Skibowl";

const anthonyBody = (date = `12/29/${YY}`, depth = '40"', second = `Snow Report Last Updated: ${date} 0" 24 Hour Snowfall 0" 48 Hour Snowfall 1" 72 Hour Snowfall ${depth} Base Depth`) =>
  `Snow Report Last Updated: ${date} 0" 24 Hour Snowfall 0" 48 Hour Snowfall 1" 72 Hour Snowfall ${depth} Base Depth Bert's Report Date & Time Dec 29 3:01 pm Temperature 24°F ${second}`;

const brundageBody = (
  stamp = `12/29/${YY} 12:33PM MST`,
  first = "Base: 35″ Lakeview: 49″ Summit: 50″",
  second = "Snow Depths Base 35” LakeView 49” Summit 50” Total Season Snowfall (Base) 74”",
) =>
  `Base 32° Summit 26° Trail Conditions Report (Last Updated ${stamp}) Snow Depths ${first} Total Season Snowfall (Base): 74″ ${second}`;

const discoveryBody = (
  stamp = `December 29, ${YEAR} at 5:34 am`,
  row = "Snow Depth - Bottom 26 Snow Depth - Top 42",
  card = "75 TERRAIN OPEN 26 BASE DEPTH 42 SUMMIT DEPTH",
) => `${card} Updated: ${stamp} New Snow, 72 hours 2 Snowfall, YTD 57 ${row} Surface Conditions (Primary) Groomed`;

const lostTrailBody = (
  stamp = `December 29, ${YEAR} 6:00 am`,
  row = 'Snow Depth - Top 39" Snow Depth - Bottom 30"',
) => `Welcome to Lost Trail Snow Report for ${stamp} Good morning! Season Snowfall 98" ${row} Surface Conditions (Primary) Groomed`;

const ashlandBody = (
  stamp = `December 29, ${YEAR} at 6:59 AM`,
  row = 'Snow Base 30" Lower Mountain 39" Mid-Mountain 0" Summit',
) =>
  `Updated ${stamp} Mt. Ashland Ski Area is CLOSED Due To Heavy Wind. Snow Report This page is updated at 7 a.m. every day. Updated ${stamp} The Snow Report is sponsored by KDRV NewsWatch 12 6" 24-Hour Snowfall 21" 7-Day Snowfall 37" Season Snowfall ${row} Ski Surface`;

const skibowlBody = (
  date = `Date December 29, ${YEAR} Time 2:58 pm`,
  depth = 'Snow Depth 49"',
  updated = "Snow, lift and grooming report updated December 29 at 11:47 am.",
  midway = "About Our Snow Report Skibowl's official snowfall measurements are recorded at Midway, providing a consistent reference point.",
) => `${date} Temperature 31 degrees ${depth} New Snow (Last 24 Hours) 0.5" Weather updates automatically. ${updated} ${midway}`;

test("exports the six northwest sources", () => {
  assert.deepEqual(
    northwestSources.map((s) => s.slug),
    ["anthony-lakes", "brundage", "discovery", "lost-trail", "mt-ashland", "ski-bowl"],
  );
});

test("rejects mismatched, duplicate, oversized, and scripted identities", () => {
  const src = bySlug("lost-trail");
  const body = lostTrailBody();
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, body, { canonical: "https://evil.example/snow-report/" })), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, body, { canonical: "http://losttrail.com/snow-report/" })), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, body, { ogUrl: "https://evil.example/snow-report/" })), null);
  assert.equal(src.parse(page(src.url, "Wrong Title", body)), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, body, { extraHead: `<link rel="canonical" href="${src.url}">` })), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, `<script>${body}</script>`)), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, `<!-- ${body} -->`)), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, `<template>${body}</template>`)), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, `${body}${" ".repeat(MAX_BODY)}`)), null);
  assert.equal(bySlug("mt-ashland").parse(page(bySlug("mt-ashland").url, "Mountain Report - Mt. Ashland Ski Area", ashlandBody(), { ogUrl: null })), null);
});

test("anthony-lakes uses date-only local midnight and guards 2-digit years and conflicts", () => {
  const src = bySlug("anthony-lakes");
  const html = page(src.url, ANTHONY_TITLE, anthonyBody());
  const expected = { minIn: 40, maxIn: 40, observedAt: `${YEAR}-12-29T08:00:00.000Z`, label: "Base (date only)" };
  assert.deepEqual(src.parse(html), expected);
  assert.deepEqual(src.parse(html, new Date(Date.UTC(YEAR, 11, 29, 23, 30))), expected);
  assert.deepEqual(
    src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/31/${YY}`)), new Date(Date.UTC(YEAR + 1, 0, 1, 12, 0))),
    { minIn: 40, maxIn: 40, observedAt: `${YEAR}-12-31T08:00:00.000Z`, label: "Base (date only)" },
  );
  assert.equal(src.parse(html, new Date(Date.UTC(YEAR + 1, 0, 5, 0, 0))), null);
  assert.equal(src.parse(html, new Date(Date.UTC(YEAR - 1, 11, 29, 20, 0))), null);
  assert.equal(src.parse(html, new Date("invalid")), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, '40"', `Snow Report Last Updated: 12/29/${YY} 0" 24 Hour Snowfall 42" Base Depth`))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, '40"', `Snow Report Last Updated: 12/28/${YY} 0" 24 Hour Snowfall 40" Base Depth`))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, "38-40\"", ""))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, "40 cm", ""))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, '40.5"', ""))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, anthonyBody(`12/29/${YY}`, '0"', ""))), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, `Snow Report Last Updated: 12/29/${YY} 3:01 pm 40" Base Depth`)), null);
  assert.equal(src.parse(page(src.url, ANTHONY_TITLE, `Snow Report Last Updated: 12/29/${YY} 40" Summit Depth`)), null);
});

test("brundage parses prime and curly inch quotes with Boise timezone and guards conflicts", () => {
  const src = bySlug("brundage");
  const expected = { minIn: 35, maxIn: 35, observedAt: `${YEAR}-12-29T19:33:00.000Z`, label: "Base" };
  assert.deepEqual(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody()), new Date(Date.UTC(YEAR, 11, 29, 20, 0))), expected);
  assert.deepEqual(
    src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/31/${YY} 12:33PM MST`)), new Date(Date.UTC(YEAR + 1, 0, 2, 5, 0))),
    { minIn: 35, maxIn: 35, observedAt: `${YEAR}-12-31T19:33:00.000Z`, label: "Base" },
  );
  assert.deepEqual(
    src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35″ Lakeview: — Summit: 50″", ""))),
    expected,
  );
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`)), new Date(Date.UTC(YEAR + 1, 0, 5, 0, 0))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM PST`))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MDT`))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM UTC`))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35″ Lakeview: 49″", "Snow Depths Base 38” LakeView 49”"))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35-49″ Lakeview: 49″", ""))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35 cm Lakeview: 49 cm", ""))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35″ Lakeview: 49 cm", ""))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 35.5″ Lakeview: 49″", ""))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Base: 0″ Lakeview: 49″", ""))), null);
  assert.equal(src.parse(page(src.url, BRUNDAGE_TITLE, brundageBody(`12/29/${YY} 12:33PM MST`, "Lakeview: 49″ Summit: 50″", ""))), null);
});

test("discovery parses bottom depth, cross-checks summary card, and rejects bad units or ranges", () => {
  const src = bySlug("discovery");
  const expected = { minIn: 26, maxIn: 26, observedAt: `${YEAR}-12-29T12:34:00.000Z`, label: "Bottom" };
  assert.deepEqual(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody())), expected);
  assert.deepEqual(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, undefined, ""))), expected);
  assert.deepEqual(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 in Snow Depth - Top 42 in"))), expected);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, undefined, "28 BASE DEPTH"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, undefined, "26-42 BASE DEPTH"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 cm Snow Depth - Top 42 cm"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 ft Snow Depth - Top 42 ft"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 Snow Depth - Top 42 cm"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 Snow Depth - Top 42.5"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26-42 Snow Depth - Top 42"))), null);
  assert.deepEqual(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26 Snow Depth - Top 42 Mostly Cloudy"))), expected);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26.5 Snow Depth - Top 42"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 0 Snow Depth - Top 42"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(undefined, "Snow Depth - Bottom 26"))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(`December 29, ${YEAR} at 5:34 am PST`))), null);
  assert.equal(src.parse(page(src.url, DISCOVERY_TITLE, discoveryBody(`December 29, ${YEAR} at 5:34 am UTC`))), null);
});

test("lost-trail parses bottom rather than top and guards ranges and units", () => {
  const src = bySlug("lost-trail");
  assert.deepEqual(
    src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody())),
    { minIn: 30, maxIn: 30, observedAt: `${YEAR}-12-29T13:00:00.000Z`, label: "Bottom" },
  );
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Bottom 30-39"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Bottom 30" - 39"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Bottom 30" / 39"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, "Snow Depth - Bottom 30 cm"))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Bottom 30.5"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Bottom 0"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(undefined, 'Snow Depth - Top 39"'))), null);
  assert.equal(src.parse(page(src.url, LOST_TRAIL_TITLE, lostTrailBody(`December 29, ${YEAR} 6:00 am PST`))), null);
});

test("mt-ashland parses Lower depth without og:url and guards conflicts and wrong stations", () => {
  const src = bySlug("mt-ashland");
  assert.deepEqual(
    src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(), { ogUrl: null })),
    { minIn: 30, maxIn: 30, observedAt: `${YEAR}-12-29T14:59:00.000Z`, label: "Lower" },
  );
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(), { ogUrl: "https://other.example/mountain-report/" })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, `Updated December 29, ${YEAR} at 6:59 AM Updated December 29, ${YEAR} at 7:30 AM Snow Base 30" Lower Mountain`, { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, 'Snow Base 30-39" Lower Mountain'), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, 'Snow Base 30" Lower Mountain - 39"'), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, "Snow Base 30 cm Lower Mountain"), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, 'Snow Base 30.5" Lower Mountain'), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, 'Snow Base 0" Lower Mountain'), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(undefined, 'Snow Base 30" Mid-Mountain'), { ogUrl: null })), null);
  assert.equal(src.parse(page(src.url, ASHLAND_TITLE, ashlandBody(`December 29, ${YEAR} at 6:59 AM MST`), { ogUrl: null })), null);
});

test("ski-bowl labels Midway, verifies year from matching page Date, and ignores weather clock", () => {
  const src = bySlug("ski-bowl");
  const expected = { minIn: 49, maxIn: 49, observedAt: `${YEAR}-12-29T19:47:00.000Z`, label: "Midway" };
  assert.deepEqual(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody())), expected);
  assert.deepEqual(
    src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody("", undefined, `Snow, lift and grooming report updated December 29, ${YEAR} at 11:47 am.`))),
    expected,
  );
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(`Date December 30, ${YEAR} Time 2:58 pm`))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(""))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, undefined, undefined, "Measurements recorded at Summit."))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, 'Snow Depth 49-55"'))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, 'Snow Depth 49" - 55"'))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, "Snow Depth 49 cm"))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, 'Snow Depth 49.5"'))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, 'Snow Depth 0"'))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, 'Snow Depth 49" Snow Depth 50"'))), null);
  assert.equal(src.parse(page(src.url, SKIBOWL_TITLE, skibowlBody(undefined, undefined, "Snow, lift and grooming report updated December 29 at 11:47 am MST."))), null);
});
