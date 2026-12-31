import assert from "node:assert/strict";
import test from "node:test";
import { divideSources } from "./divide";
import { MAX_BODY } from "./report-body";
import type { DepthSource } from "./types";

const bySlug = (slug: string): DepthSource => {
  const source = divideSources.find((entry) => entry.slug === slug);
  assert.ok(source, `missing source: ${slug}`);
  return source;
};

const page = (head: string, body: string) =>
  `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;

const sunValley = bySlug("sun-valley");
const redLodge = bySlug("red-lodge");
const telluride = bySlug("telluride");
const whitefish = bySlug("whitefish");

const sunHead = `<title>Mountain Report | Sun Valley</title><link rel="canonical" href="${sunValley.url}">`;
const sunHero =
  "Lifts Open 10 / 12 December 29, 2026 High 21°F Low 16°F Wind 4 mph SE Snowfall 0” Overnight 0” 24 hours 7” 7 days 32” Base 55” Season Last Updated: Dec 29, 5:10 AM MT Current Dollar 30°F";
const sunBald =
  "Last Updated Dec 29, 5:16 AM MT Last Updated: Dec 29, 5:10 AM MT Bald Mountain Dollar Mountain Snow Report Overnight 0” Base 32” 24 hours 0” Season 55” 7 days 7” Conditions Top of Bald Mountain 18°F Mostly Sunny Wind 7 mph SE Bottom of Bald Mountain 34°F Snow Report Overnight 0” 24 hours 0” Season 26.5” 7 days 7” Conditions Dollar Mountain 30°F";

const redHead = `<title>Snow Report - Red Lodge Mountain</title><link rel="canonical" href="${redLodge.url}" /><meta property="og:url" content="${redLodge.url}" />`;
const redBody =
  "Snow & Conditions Daily Report for: Tue, December 29, 2026 PM Grooming: 4pm - 12am | AM Grooming: 5am - 9am TODAY’S REPORT 24 Hour & Overnight Snow Totals are updated daily at 6:00 AM (MDT) 12/29/26 9:53 | Grizzly Peak – Now Open Road Conditions Ski Run Road Status: &nbsp Base Overnight 0″ 24 Hr 0″ 48 Hr 0″ 7 Day 0″ Base Depth 14″ &nbsp Mid-Mountain &nbsp 0″ &nbsp 0″ &nbsp 0″ &nbsp 0″ &nbsp 20″";

const tellHead = `<title>Snow Report | Telluride Ski &amp; Golf</title><meta property="og:url" content="${telluride.url}" />`;
const tellBody =
  'Snow Report Snow Report Last Updated: December 29, 2026 at 4:10pm Click to refresh Snow Report 0" last 24 hr Details Lifts Status 2 /17 lifts open Details Trail Status 90 /149 trails open Details Snow depth 32" Season total 95" Current snow condition Packed powder By Joel Gratz, Founding Meteorologist December 29, 2026 9:47am MST Looking ahead';

const wfHead = `<title>Snow Report - Whitefish Mountain Resort</title><link rel="canonical" href="${whitefish.url}"><meta property="og:url" content="${whitefish.url}">`;
const wfBody =
  'The Stats Summit 6,817 feet Overnight Fresh 0" Past 24 Hours 0" Past 7 Days 18" Settled Base 62" Season to Date 114" Base Area 4,464 feet Past 24 Hours 0" Past 7 Days 8" The Snow Report Today\'s Snow Reporter: Helena Tuesday, Dec. 29, 2026: 9:45 a.m. update: Come get a breath of fresh air up here!';

test("divideSources exports verified sources and omits tamarack", () => {
  assert.deepEqual(
    divideSources.map((s) => s.slug),
    ["sun-valley", "red-lodge", "telluride", "whitefish"],
  );
  for (const s of divideSources) {
    assert.ok(s.url.startsWith("https://"));
    assert.equal(s.feedUrl, undefined);
  }
});

test("sun-valley parses Bald Mountain Base from real excerpt and dynamic MDT input", () => {
  assert.deepEqual(sunValley.parse(page(sunHead, `${sunHero} ${sunBald}`)), {
    minIn: 32,
    maxIn: 32,
    observedAt: "2026-12-29T12:10:00.000Z",
    label: "Bald Mountain Base",
  });
  const alt = `${sunHero} ${sunBald}`
    .replace("December 29, 2026", "July 15, 2027")
    .replace("Wind 4 mph SE", "Wind Calm")
    .replaceAll("Dec 29, 5:10 AM MT", "Jul 15, 6:05 AM MT")
    .replace("32” Base", "41” Base")
    .replace("Base 32”", "Base 41”");
  assert.deepEqual(sunValley.parse(page(sunHead, alt)), {
    minIn: 41,
    maxIn: 41,
    observedAt: "2027-07-15T12:05:00.000Z",
    label: "Bald Mountain Base",
  });
});

test("Sun Valley's optional since-5am snowfall stays separate from overnight and base totals", () => {
  const current = sunBald.replace("Report Overnight", "Report Since 5am 6” Overnight");
  const html = page(sunHead, sunHero + " " + current);
  assert.deepEqual(sunValley.parse(html), sunValley.parse(page(sunHead, sunHero + " " + sunBald)));
  for (const bad of [html.replace("6” Overnight", "6 cm Overnight"), html.replace("Base 32”", "Base 6”"),
    html.replace("Since 5am", "Since 5am 3” Since 5am"), html.replace("Overnight 0” Base", "Base")]) {
    assert.equal(sunValley.parse(bad), null);
  }
});

test("sun-valley rejects identity, station, conflict, time, range, unit, and script controls", () => {
  const full = `${sunHero} ${sunBald}`;
  assert.equal(sunValley.parse(page(sunHead, sunHero)), null);
  assert.equal(sunValley.parse(page(sunHead, sunBald)), null);
  assert.equal(sunValley.parse(page(sunHead.replace("www.", ""), full)), null);
  assert.equal(sunValley.parse(page(sunHead.replace("Sun Valley", "Other"), full)), null);
  assert.equal(sunValley.parse(page(`${sunHead}<meta property="og:url" content="https://other.example/">`, full)), null);
  assert.equal(sunValley.parse(page(sunHead, full).padEnd(MAX_BODY + 1, " ")), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("Conditions Top of Bald Mountain", "Conditions Dollar Mountain"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("Base 32”", "Base 33”"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("Dec 29, 5:10 AM MT", "Dec 28, 5:10 AM MT"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("Last Updated: Dec 29, 5:10 AM MT Bald", "Last Updated: Dec 29, 5:16 AM MT Bald"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replaceAll("5:10 AM MT", "5:10 AM MDT"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replaceAll("5:10 AM MT", "5:10 AM PT"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("December 29, 2026", "November 1, 2026").replaceAll("Dec 29, 5:10 AM MT", "Nov 1, 1:30 AM MT"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("32” Base", "32”-36” Base"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replace("32” Base", "32 cm Base").replace("Base 32”", "Base 32 cm"))), null);
  assert.equal(sunValley.parse(page(sunHead, full.replaceAll("32", "0"))), null);
  assert.equal(sunValley.parse(page(sunHead, `${full} ${sunBald}`)), null);
  assert.equal(sunValley.parse(page(sunHead, `<script>${full}</script>`)), null);
});

test("red-lodge parses date-only Base depth and dynamic dates", () => {
  assert.deepEqual(redLodge.parse(page(redHead, redBody)), {
    minIn: 14,
    maxIn: 14,
    observedAt: "2026-12-29T07:00:00.000Z",
    label: "Base (date only)",
  });
  const alt = redBody
    .replace("Tue, December 29, 2026", "Mon, January 11, 2027")
    .replace(" &nbsp", "")
    .replace("Base Depth 14″", "Base Depth 28″");
  assert.deepEqual(redLodge.parse(page(redHead, alt)), {
    minIn: 28,
    maxIn: 28,
    observedAt: "2027-01-11T07:00:00.000Z",
    label: "Base (date only)",
  });
  assert.deepEqual(
    redLodge.parse(page(redHead, redBody.replace("Tue, December 29, 2026", "Wed, July 7, 2027"))),
    { minIn: 14, maxIn: 14, observedAt: "2027-07-07T06:00:00.000Z", label: "Base (date only)" },
  );
});

test("red-lodge rejects wrong identity, weekday, station, range, unit, and duplicate controls", () => {
  assert.equal(redLodge.parse(page(redHead.replace("redlodgemountain.com", "evil.example"), redBody)), null);
  assert.equal(redLodge.parse(page(redHead.replace("Red Lodge Mountain", "Other"), redBody)), null);
  assert.equal(redLodge.parse(page(redHead, redBody).padEnd(MAX_BODY + 1, " ")), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Tue, December 29, 2026", "Wed, December 29, 2026"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Tue, December 29, 2026", "Tue, December 29, 2026 - Dec 30, 2026"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Overnight", "Mid-Mountain Overnight"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Overnight", "Mid-Mountain Base Overnight"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Depth 14″", "Base Depth 14″ - 18″"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Depth 14″", "Base Depth 14″ to 18″"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Depth 14″", "Base Depth 14 cm"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Depth 14″", "Base Depth 14′"))), null);
  assert.equal(redLodge.parse(page(redHead, redBody.replace("Base Depth 14″", "Base Depth 0″"))), null);
  assert.equal(redLodge.parse(page(redHead, `${redBody} ${redBody}`)), null);
  assert.equal(redLodge.parse(page(redHead, `<template>${redBody}</template>`)), null);
});

test("telluride pins og:url and decoded title, parses operator Snow Depth dynamically", () => {
  assert.deepEqual(telluride.parse(page(tellHead, tellBody)), {
    minIn: 32,
    maxIn: 32,
    observedAt: "2026-12-29T23:10:00.000Z",
    label: "Snow Depth",
  });
  assert.deepEqual(telluride.parse(page(tellHead.replace("&amp;", "&"), tellBody)), {
    minIn: 32,
    maxIn: 32,
    observedAt: "2026-12-29T23:10:00.000Z",
    label: "Snow Depth",
  });
  assert.deepEqual(
    telluride.parse(page(`${tellHead}<link rel="canonical" href="${telluride.url}">`, tellBody)),
    { minIn: 32, maxIn: 32, observedAt: "2026-12-29T23:10:00.000Z", label: "Snow Depth" },
  );
  const alt = tellBody
    .replace("December 29, 2026 at 4:10pm", "July 7, 2027 at 8:05am")
    .replace('Snow depth 32" Season total 95"', 'Snow depth 44" Season total 120"');
  assert.deepEqual(telluride.parse(page(tellHead, alt)), {
    minIn: 44,
    maxIn: 44,
    observedAt: "2027-07-07T14:05:00.000Z",
    label: "Snow Depth",
  });
});

test("telluride rejects duplicate/conflicting identities, OpenSnow-only, bad TZ, ranges, and script tags", () => {
  assert.equal(telluride.parse(page(`<title>Snow Report | Telluride Ski &amp; Golf</title>`, tellBody)), null);
  assert.equal(telluride.parse(page(tellHead.replace("tellurideskiresort.com", "www.tellurideskiresort.com"), tellBody)), null);
  assert.equal(telluride.parse(page(`${tellHead}<meta property="og:url" content="${telluride.url}" />`, tellBody)), null);
  assert.equal(telluride.parse(page(`${tellHead}<link rel="canonical" href="https://evil.example/">`, tellBody)), null);
  assert.equal(telluride.parse(page(`${tellHead}<link rel="canonical" href="${telluride.url}"><link rel="canonical" href="${telluride.url}">`, tellBody)), null);
  assert.equal(telluride.parse(page(tellHead.replace("&amp;", "&amp;amp;"), tellBody)), null);
  assert.equal(telluride.parse(page(`${tellHead}<title></title>`, tellBody)), null);
  assert.equal(telluride.parse(page(tellHead, tellBody).padEnd(MAX_BODY + 1, " ")), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("Snow Report Last Updated: December 29, 2026 at 4:10pm", ""))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("4:10pm", "4:10pm PT"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("4:10pm", "4:10pm MT"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("4:10pm", "4:10pm MDT"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("4:10pm", "4:10pm UTC"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace("December 29, 2026 at 4:10pm", "November 1, 2026 at 1:30am"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace('Snow depth 32"', 'Snow depth 32"-36"'))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace('Snow depth 32"', "Snow depth 32 cm"))), null);
  assert.equal(telluride.parse(page(tellHead, tellBody.replace('Snow depth 32"', 'Snow depth 0"'))), null);
  assert.equal(telluride.parse(page(tellHead, `${tellBody} ${tellBody}`)), null);
  assert.equal(telluride.parse(page(tellHead, `<noscript>${tellBody}</noscript>`)), null);
});

test("whitefish parses Summit 6817ft date-only and never labels it a base", () => {
  const parsed = whitefish.parse(page(wfHead, wfBody));
  assert.deepEqual(parsed, {
    minIn: 62,
    maxIn: 62,
    observedAt: "2026-12-29T07:00:00.000Z",
    label: "Summit 6817ft (date only)",
  });
  assert.ok(parsed);
  assert.ok(!/base/i.test(parsed.label));
  const alt = wfBody
    .replace("Today's", "Today&#39;s")
    .replace("Helena Tuesday, Dec. 29, 2026:", "Mary Beth Wednesday Jul. 7, 2027:")
    .replace('Settled Base 62"', 'Settled Base 75"');
  assert.deepEqual(whitefish.parse(page(wfHead, alt)), {
    minIn: 75,
    maxIn: 75,
    observedAt: "2027-07-07T06:00:00.000Z",
    label: "Summit 6817ft (date only)",
  });
});

test("whitefish rejects bad identity, weekday, elevation, range, unit, and duplicate controls", () => {
  assert.equal(whitefish.parse(page(wfHead.replace("skiwhitefish.com", "evil.example"), wfBody)), null);
  assert.equal(whitefish.parse(page(wfHead.replace("Whitefish Mountain Resort", "Other"), wfBody)), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody).padEnd(MAX_BODY + 1, " ")), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace("Tuesday, Dec. 29, 2026", "Wednesday, Dec. 29, 2026"))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace("Tuesday, Dec. 29, 2026", "Wednesday Dec. 29, 2026"))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace("Tuesday, Dec. 29, 2026", "Tuesday, Dec. 29, 2026 - Dec. 30, 2026"))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace("Today's Snow Reporter: Helena Tuesday, Dec. 29, 2026:", ""))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace("6,817 feet", "6,000 feet"))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace('Settled Base 62"', 'Settled Base 62"-66"'))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace('Settled Base 62"', "Settled Base 62 cm"))), null);
  assert.equal(whitefish.parse(page(wfHead, wfBody.replace('Settled Base 62"', "Settled Base 0\""))), null);
  assert.equal(whitefish.parse(page(wfHead, `${wfBody} ${wfBody}`)), null);
  assert.equal(whitefish.parse(page(wfHead, `<script>${wfBody}</script>`)), null);
});
