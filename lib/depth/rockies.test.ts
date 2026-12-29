import assert from "node:assert/strict";
import test from "node:test";
import { MAX_BODY } from "./report-body";
import { rockiesSources } from "./rockies";
import type { DepthSource } from "./types";

const bySlug = (slug: string): DepthSource => {
  const source = rockiesSources.find((item) => item.slug === slug);
  assert.ok(source, `missing source ${slug}`);
  return source;
};

const page = (url: string, title: string, body: string, ogUrl?: string | null) =>
  `<!doctype html><html><head><title>${title}</title>` +
  `<link rel="canonical" href="${url}" />` +
  (ogUrl === null ? "" : `<meta property="og:url" content="${ogUrl ?? url}" />`) +
  `</head><body>${body}</body></html>`;

const GRANBY_URL = "https://granbyranch.com/mountain-info/";
const GRANBY_TITLE = "Mountain Information and Weather Report at Granby Ranch";
const GRANBY_BODY =
  "Snow Report Lifts + Trail Status Web Cam Trail Map " +
  "Snow Report Updated December 29, 2026 at 5:53 AM Base 22 “ 24 Hour 0 “ 48 Hour 0 “ 72 Hour 0 “ " +
  "Lifts + Trails 30% TERRAIN OPEN";

const LOVELAND_URL = "https://skiloveland.com/snow-report/";
const LOVELAND_TITLE = "Loveland Snow Report | Loveland Ski Area";
const LOVELAND_BODY =
  `Snow Report &amp; Forecast Time 24hr 48hr 72hr Total 6:00 0" 0" 0" 43" ` +
  `SNOW REPORT &amp; WEATHER TRAIL &amp; LIFT REPORT ` +
  `Snow Report &amp; Weather 6:00 AM REPORT – December 29 2026 ` +
  `0" 24 HOUR 0" 48 HOUR 0" 72 HOUR 43" TOTAL ` +
  `OTHER INFORMATION 21" MID-MTN 6 of 10 LIFTS`;

const MONARCH_URL = "https://skimonarch.com/conditions/";
const MONARCH_TITLE = "Snow Report &amp; Mountain Conditions | Monarch Mountain";
const MONARCH_BODY =
  `Snow Report 0" 0" 0" 7" 27" 64" Overnight 24 hours 48 hours 7 days Base Season total ` +
  `Last Updated: December 29, 2026 - 05:30 AM Lifts Open: 9 of 9`;

const RED_RIVER_URL = "https://www.redriverskiarea.com/winter/winter-mountain/snow-report/";
const RED_RIVER_TITLE = "New Mexico snow ski conditions report at Red River Ski Area";
const RED_RIVER_BODY =
  `Snow Report The Mountain is Open Updated 06:16 AM, December 29, 2026 ` +
  `Base Depth 20 - 26" Last 24 Hours 0" Last 72 Hours 0" Last 5 Days 0" Season Total 31"`;

test("exports verified Rockies sources and omits unverifiable beaver-mountain", () => {
  assert.deepEqual(
    rockiesSources.map((source) => source.slug),
    ["granby-ranch", "loveland", "monarch-mountain", "red-river"],
  );
});

test("granby-ranch parses sample excerpt and dynamic dates/depths", () => {
  const source = bySlug("granby-ranch");
  assert.deepEqual(source.parse(page(GRANBY_URL, GRANBY_TITLE, GRANBY_BODY), new Date("2027-05-01T00:00:00Z")), {
    minIn: 22,
    maxIn: 22,
    observedAt: "2026-12-29T12:53:00.000Z",
    label: "Base",
  });
  const winter = `Snow Report Updated January 14, 2028 at 6:05 AM MST Base 41" 24 Hour 3.5" 48 Hour 6" 72 Hour 10"`;
  assert.deepEqual(source.parse(page(GRANBY_URL, GRANBY_TITLE, winter)), {
    minIn: 41,
    maxIn: 41,
    observedAt: "2028-01-14T13:05:00.000Z",
    label: "Base",
  });
  const summer = `Snow Report Updated July 4, 2027 at 6:30 AM MDT Base 12&#8243; 24 Hour 0&#8243; 48 Hour 0&#8243; 72 Hour 0&#8243;`;
  assert.deepEqual(source.parse(page(GRANBY_URL, GRANBY_TITLE, summer)), {
    minIn: 12,
    maxIn: 12,
    observedAt: "2027-07-04T12:30:00.000Z",
    label: "Base",
  });
});

test("loveland parses sample excerpt and dynamic entities/DST", () => {
  const source = bySlug("loveland");
  assert.deepEqual(source.parse(page(LOVELAND_URL, LOVELAND_TITLE, LOVELAND_BODY), new Date("2027-05-01T00:00:00Z")), {
    minIn: 21,
    maxIn: 21,
    observedAt: "2026-12-29T13:00:00.000Z",
    label: "Mid-mountain",
  });
  const march =
    `Snow Report &amp; Weather 5:45 AM REPORT &ndash; March 2, 2027 ` +
    `OTHER INFORMATION 58&quot; MID-MTN Mid-Mtn Lodge open`;
  assert.deepEqual(source.parse(page(LOVELAND_URL, LOVELAND_TITLE, march)), {
    minIn: 58,
    maxIn: 58,
    observedAt: "2027-03-02T12:45:00.000Z",
    label: "Mid-mountain",
  });
  const june = `Snow Report & Weather 6:15 AM REPORT – June 15 2027 OTHER INFORMATION 9" MID-MTN`;
  assert.deepEqual(source.parse(page(LOVELAND_URL, LOVELAND_TITLE, june)), {
    minIn: 9,
    maxIn: 9,
    observedAt: "2027-06-15T12:15:00.000Z",
    label: "Mid-mountain",
  });
});

test("monarch-mountain decodes HTML title entity and parses columnar base depth", () => {
  const source = bySlug("monarch-mountain");
  assert.deepEqual(source.parse(page(MONARCH_URL, MONARCH_TITLE, MONARCH_BODY), new Date("2027-05-01T00:00:00Z")), {
    minIn: 27,
    maxIn: 27,
    observedAt: "2026-12-29T12:30:00.000Z",
    label: "Base",
  });
  const dynamic =
    `Snow Report 2.5" 4.5" 6" 14" 52" 148" Overnight 24 hours 48 hours 7 days Base Season total ` +
    `Last Updated: February 18, 2028 - 05:15 a.m. Lifts Open: 9 of 9`;
  assert.deepEqual(source.parse(page(MONARCH_URL, MONARCH_TITLE, dynamic)), {
    minIn: 52,
    maxIn: 52,
    observedAt: "2028-02-18T12:15:00.000Z",
    label: "Base",
  });
});

test("red-river parses sample base range without og:url and handles dynamic ranges", () => {
  const source = bySlug("red-river");
  assert.deepEqual(
    source.parse(page(RED_RIVER_URL, RED_RIVER_TITLE, RED_RIVER_BODY, null), new Date("2027-05-01T00:00:00Z")),
    {
      minIn: 20,
      maxIn: 26,
      observedAt: "2026-12-29T13:16:00.000Z",
      label: "Base depth",
    },
  );
  const dynamic =
    `Updated 07:05 AM, January 22, 2028 Base Depth 34&Prime; &ndash; 42&Prime; Last 24 Hours 1.5&Prime;`;
  assert.deepEqual(source.parse(page(RED_RIVER_URL, RED_RIVER_TITLE, dynamic, null)), {
    minIn: 34,
    maxIn: 42,
    observedAt: "2028-01-22T14:05:00.000Z",
    label: "Base depth",
  });
});

test("rejects bad identity, duplicate canonical, oversized body, and scripted content", () => {
  const source = bySlug("granby-ranch");
  assert.equal(source.parse(page("https://evil.example/mountain-info/", GRANBY_TITLE, GRANBY_BODY)), null);
  assert.equal(source.parse(page(GRANBY_URL, GRANBY_TITLE, GRANBY_BODY, "https://evil.example/")), null);
  assert.equal(source.parse(page(GRANBY_URL, "Wrong Title", GRANBY_BODY)), null);
  assert.equal(
    source.parse(
      `<html><head><title>${GRANBY_TITLE}</title>` +
        `<link rel="canonical" href="${GRANBY_URL}" />` +
        `<link rel="canonical" href="${GRANBY_URL}" /></head><body>${GRANBY_BODY}</body></html>`,
    ),
    null,
  );
  assert.equal(
    source.parse(
      `<html><head><title>${GRANBY_TITLE}</title><meta property="og:url" content="${GRANBY_URL}" /></head>` +
        `<body>${GRANBY_BODY}</body></html>`,
    ),
    null,
  );
  assert.equal(
    source.parse(page(GRANBY_URL, GRANBY_TITLE, `<script>${GRANBY_BODY}</script>`)),
    null,
  );
  assert.equal(
    source.parse(page(GRANBY_URL, GRANBY_TITLE, `<!-- ${GRANBY_BODY} -->`)),
    null,
  );
  assert.equal(
    source.parse(page(GRANBY_URL, GRANBY_TITLE, GRANBY_BODY + " ".repeat(MAX_BODY))),
    null,
  );
});

test("rejects malformed values, units, stations, times, and duplicates", () => {
  const granby = bySlug("granby-ranch");
  for (const body of [
    GRANBY_BODY.replace("22 “", "22 - 26 “"),
    GRANBY_BODY.replace("22 “", "22.5 “"),
    GRANBY_BODY.replace("22 “", "0 “"),
    GRANBY_BODY.replace("22 “", "22 cm"),
    GRANBY_BODY.replace("22 “", "22 '"),
    GRANBY_BODY.replace("22 “", "22"),
    GRANBY_BODY.replace("Base", "Summit"),
    GRANBY_BODY.replace("24 Hour 0 “", "24 Hour 0 cm"),
    GRANBY_BODY.replace("5:53 AM", "5:53"),
    GRANBY_BODY.replace("5:53 AM", "5:53 AM EST"),
    GRANBY_BODY.replace("5:53 AM", "5:53 AM MDT"),
    GRANBY_BODY.replace("5:53 AM", "5:53 AM UTC"),
    GRANBY_BODY.replace("December 29, 2026", "February 30, 2026"),
    GRANBY_BODY.replace("December 29, 2026 at 5:53 AM", "November 1, 2026 at 1:30 AM"),
    `${GRANBY_BODY} ${GRANBY_BODY}`,
  ]) {
    assert.equal(granby.parse(page(GRANBY_URL, GRANBY_TITLE, body)), null, body);
  }

  const loveland = bySlug("loveland");
  for (const body of [
    LOVELAND_BODY.replace(`21" MID-MTN`, `21 - 24" MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `21" - 24" MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `21.5" MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `0" MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `21 cm MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `21 MID-MTN`),
    LOVELAND_BODY.replace(`21" MID-MTN`, `21" BASE`),
    `${LOVELAND_BODY} 30" MID-MTN`,
    LOVELAND_BODY.replace(`21" MID-MTN 6 of 10 LIFTS`, `21" MID-MTN - 24"`),
    LOVELAND_BODY.replace("6:00 AM REPORT – December 29 2026", "6:00 AM"),
    LOVELAND_BODY.replace("December 29 2026", "December 29 2026 UTC"),
    LOVELAND_BODY.replace("6:00 AM", "6:00 AM EST"),
    `${LOVELAND_BODY} ${LOVELAND_BODY}`,
  ]) {
    assert.equal(loveland.parse(page(LOVELAND_URL, LOVELAND_TITLE, body)), null, body);
  }

  const monarch = bySlug("monarch-mountain");
  for (const body of [
    MONARCH_BODY.replace(`0" 0" 0" 7" 27" 64"`, `0" 0" 7" 27" 64"`),
    MONARCH_BODY.replace(`0" 0" 0" 7" 27" 64"`, `0" 0" 0" 0" 7" 27" 64"`),
    MONARCH_BODY.replace("7 days Base", "Base 7 days"),
    MONARCH_BODY.replace(`27"`, `25 - 27"`),
    MONARCH_BODY.replace(`27"`, `27.5"`),
    MONARCH_BODY.replace(`27"`, `0"`),
    MONARCH_BODY.replace(`27"`, `27 cm`),
    MONARCH_BODY.replace(`27"`, `27`),
    MONARCH_BODY.replace("05:30 AM", "05:30"),
    MONARCH_BODY.replace("05:30 AM", "05:30 AM EST"),
    MONARCH_BODY.replace("05:30 AM", "05:30 AM UTC"),
    MONARCH_BODY.replace("December 29, 2026", "February 30, 2026"),
    `${MONARCH_BODY} ${MONARCH_BODY}`,
  ]) {
    assert.equal(monarch.parse(page(MONARCH_URL, MONARCH_TITLE, body)), null, body);
  }

  const redRiver = bySlug("red-river");
  for (const body of [
    RED_RIVER_BODY.replace(`20 - 26"`, `20"`),
    RED_RIVER_BODY.replace(`20 - 26"`, `26 - 20"`),
    RED_RIVER_BODY.replace(`20 - 26"`, `0 - 26"`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20 - 26`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20" - 26`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20 - 26 cm`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20 cm - 26"`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20.5 - 26"`),
    RED_RIVER_BODY.replace(`20 - 26"`, `20 - 26" - 30"`),
    RED_RIVER_BODY.replace("Base Depth", "Summit Depth"),
    RED_RIVER_BODY.replace(`Last 24 Hours 0"`, `Season Total 31"`),
    RED_RIVER_BODY.replace(`Last 24 Hours 0"`, `Last 24 Hours 0 cm`),
    RED_RIVER_BODY.replace("06:16 AM", "06:16"),
    RED_RIVER_BODY.replace("06:16 AM", "06:16 AM EST"),
    RED_RIVER_BODY.replace("06:16 AM", "06:16 AM MDT"),
    RED_RIVER_BODY.replace("06:16 AM, December 29, 2026", "06:16 AM MST, December 29, 2026 MST"),
    `${RED_RIVER_BODY} ${RED_RIVER_BODY}`,
  ]) {
    assert.equal(redRiver.parse(page(RED_RIVER_URL, RED_RIVER_TITLE, body, null)), null, body);
  }
});
