import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "csv-parse/sync";
import type { ResortWithData, SnowReport } from "./types";
import { listHubs } from "./hubs";
import { RESERVED_SNOW_REPORT_SEGMENTS, buildSnowHub, hasSnowBase, measuredRow, rankByBase, rowBaseText, snowHubDescription, snowHubMarkdown, snowHubSentence, snowHubTitle } from "./snow-hubs";

// Pure: hand-made resort rows, no Supabase. Hub resolution itself is covered
// by lib/hubs.test.ts; these tests cover the ranking, the dated sentence and
// the markdown over it.

const AT = "2026-12-20T13:00:00.000Z"; // 6:00 a.m. MST

function snow(over: Partial<SnowReport>): SnowReport {
  return {
    id: "s", resort_id: "r", base_depth: null, new_snow_24h: null, new_snow_48h: null, trails_open: null, trails_total: null,
    lifts_open: null, lifts_total: null, conditions: null, source: "snotel", updated_at: AT, swe_in: null, pct_of_normal: null,
    trend_7d: null, outlook: null, auto_cond_rating: null, snowing_now: false, ...over,
  };
}

function resort(over: Partial<ResortWithData> & { slug: string; name: string }): ResortWithData {
  return {
    id: over.slug, state: "CO", country: "US", region: "Front Range", lat: 39.6, lng: -105.9, website_url: null, cam_page_url: null,
    cond_rating: "fair", snotel_station_id: null, x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: AT,
    snow_report: null, cams: [], ...over,
  } as ResortWithData;
}

const ROWS: ResortWithData[] = [
  resort({ slug: "wolf-creek", name: "Wolf Creek", region: "San Juan Mountains", snotel_station_id: "874:CO:SNTL", snow_report: snow({ base_depth: 42, new_snow_24h: 3, swe_in: 11.4, pct_of_normal: 120 }) }),
  resort({ slug: "loveland", name: "Loveland", snow_report: snow({ base_depth: 12, new_snow_24h: 0, source: "open_meteo", updated_at: "2026-12-20T12:00:00.000Z" }) }),
  resort({ slug: "copper", name: "Copper Mountain", region: "Summit County", snow_report: snow({ base_depth: 12, new_snow_24h: 2 }) }),
  resort({ slug: "eldora", name: "Eldora" }),
  resort({ slug: "alta", name: "Alta Ski Area", state: "UT", region: "Little Cottonwood Canyon", snow_report: snow({ base_depth: 60 }) }),
];

test("date-only reports keep the local date even when Mountain time is a day earlier", () => {
  const resortRow = resort({ slug: "early", name: "Early", snow_report: snow({
    official_depth: { minIn: 14, maxIn: 14, url: "https://example.com/base", observedAt: "2026-12-30T05:00:00.000Z", label: "Base (date only)" },
    source: "snotel", observed_date: "2026-12-25",
  }) });
  const page = buildSnowHub("colorado", [resortRow], undefined, {}, new Date("2026-12-30T09:00:00Z"))!;
  assert.match(page.sentence.text, /Dec 30/);
  assert.doesNotMatch(page.sentence.text, /Dec 29/);
  assert.match(snowHubMarkdown(page), /Base: Dec 30/);
});

test("rankByBase: deepest first, new snow breaks ties, no report last", () => {
  const ranked = rankByBase(ROWS.map((r) => measuredRow(r))).map((r) => r.slug);
  assert.deepEqual(ranked, ["alta", "wolf-creek", "copper", "loveland", "eldora"]);
});

test("measuredRow keeps the source, station name and percent of normal only for SNOTEL rows", () => {
  const wolf = measuredRow(ROWS[0]);
  assert.equal(wolf.source, "snotel");
  assert.equal(wolf.stationId, "874:CO:SNTL");
  assert.equal(wolf.pctOfNormal, 120);
  const loveland = measuredRow(ROWS[1]);
  assert.equal(loveland.source, "open_meteo");
  assert.equal(loveland.stationId, null);
  assert.equal(measuredRow(ROWS[3]).source, null);
});

test("measuredRow publishes a percent of normal only under the one publishable rule (audit #6b)", () => {
  const station = (over: Partial<SnowReport>) =>
    measuredRow(resort({ slug: "hood", name: "Mt. Hood Meadows", state: "OR", snotel_station_id: "651:OR:SNTL", snow_report: snow({ base_depth: 9, ...over }) }));
  // An early-December pillow: 0.9 in. of SWE reads as 7% of normal. The API withholds it, and so does the hub.
  assert.equal(station({ swe_in: 0.9, pct_of_normal: 7 }).pctOfNormal, null);
  assert.equal(station({ swe_in: 1.9, pct_of_normal: 41 }).pctOfNormal, null);
  assert.equal(station({ swe_in: 6, pct_of_normal: 450 }).pctOfNormal, null);
  assert.equal(station({ swe_in: 2, pct_of_normal: 41 }).pctOfNormal, 41);
  // A stray percentage on a model row, or on a resort with no station, is never printed.
  assert.equal(station({ swe_in: 6, pct_of_normal: 90, source: "open_meteo" }).pctOfNormal, null);
  assert.equal(measuredRow(resort({ slug: "x", name: "X", snow_report: snow({ swe_in: 6, pct_of_normal: 90 }) })).pctOfNormal, null);
  // The markdown table prints the en dash for a withheld figure, not the raw 7%.
  const early = resort({ slug: "hood", name: "Mt. Hood Meadows", snotel_station_id: "651:OR:SNTL", snow_report: snow({ base_depth: 9, swe_in: 0.9, pct_of_normal: 7 }) });
  const md = snowHubMarkdown(buildSnowHub("colorado", [early])!);
  assert.match(md, /\| 1 \| \[Mt\. Hood Meadows\]\(.*\) \| 9 in\. \| – \| – \| – \| SNOTEL/);
  assert.doesNotMatch(md, /7%/);
});

test("buildSnowHub resolves a state like /ski-cams and ranks its resorts", () => {
  const page = buildSnowHub("colorado", ROWS);
  assert.ok(page);
  assert.equal(page.hub.label, "Colorado");
  assert.equal(page.count, 4);
  assert.equal(page.reported, 3);
  assert.equal(page.asOf, AT);
  assert.equal(page.pageUrl, "https://www.peakcam.io/snow-report/colorado");
  assert.equal(page.markdownUrl, "https://www.peakcam.io/snow-report/colorado/index.md");
  assert.deepEqual(page.rows.map((r) => r.slug), ["wolf-creek", "copper", "loveland", "eldora"]);
  assert.equal(page.sentence.text, "As of 6:00 a.m. MT Dec 20, the deepest base in Colorado is Wolf Creek at base 42 in., 3 in. of new snow in 24 h (SNOTEL, Wolf Creek Summit), then Copper Mountain at base 12 in., 2 in. of new snow in 24 h (SNOTEL); 3 of 4 resorts have a report.");
  assert.equal(page.sentence.href, "/resorts/wolf-creek");
  assert.equal(buildSnowHub("nowhere", ROWS), null);
  assert.equal(buildSnowHub("deepest-base", ROWS), null);
});

test("the sentence says so when nothing is reported or nothing is on the ground", () => {
  const utah = { where: "in Utah", group: "Utah" };
  assert.equal(snowHubSentence([measuredRow(ROWS[3])], utah).text, "No snow reports yet this season for the 1 Utah resort PeakCam tracks.");
  const bare = measuredRow(resort({ slug: "x", name: "X", snow_report: snow({ base_depth: 0 }) }));
  assert.match(snowHubSentence([bare], utah).text, /no positive base depth is available in Utah/);
  const missing = measuredRow(resort({ slug: "y", name: "Y", snow_report: snow({ source: "open_meteo", base_depth: 0 }) }));
  assert.doesNotMatch(snowHubSentence([missing], utah).text, /has snow on the ground/);
});

test("title, description and markdown carry the count and the leader", () => {
  const page = buildSnowHub("colorado", ROWS)!;
  assert.equal(snowHubTitle(page.hub, page.count), "Colorado Snow Report — 4 Resorts, Measured Base & New Snow | PeakCam");
  // End-anchored: the unanchored pattern also matched "42 in..", which is what the meta description said.
  assert.match(snowHubDescription(page.hub, page), /Deepest base right now: Wolf Creek, 42 in\.$/);
  assert.doesNotMatch(snowHubDescription(page.hub, page), /\.\./);
  const md = snowHubMarkdown(page);
  assert.match(md, /^# Colorado snow report, 4 resorts/);
  assert.match(md, /\| 1 \| \[Wolf Creek\]\(https:\/\/www\.peakcam\.io\/resorts\/wolf-creek\) \| 42 in\. \| 3 in\. \| – \| 120% \| SNOTEL \(Wolf Creek Summit\)/);
  assert.match(md, /\| 4 \| \[Eldora\]\(.*\) \| – \| – \| – \| – \| no report yet \| – \| 0 \|/);
  // The cam column counts listed cams, not probe-passing ones: no "Live" on it (audit #7).
  assert.match(md, /\| Dated \| Cams \| Lifts open/);
  assert.doesNotMatch(md, /Live cams/i);
});

test("no hub slug in the catalogue shadows a static /snow-report child", () => {
  const rows = parse(readFileSync(join(__dirname, "..", "data", "resorts.csv"), "utf-8"), { columns: true, skip_empty_lines: true, bom: true, relax_column_count: true }) as Array<{ slug: string; name: string; state: string; region: string }>;
  const { states, regions } = listHubs(rows);
  const slugs = [...states, ...regions].map((g) => g.hub.slug);
  for (const reserved of RESERVED_SNOW_REPORT_SEGMENTS) {
    assert.ok(!slugs.includes(reserved), `hub slug "${reserved}" collides with a static /snow-report page`);
  }
  assert.ok(slugs.includes("colorado"));
});

test("a row carries its lift count and the markdown table prints it with the feed's time", () => {
  const lifts = { [ROWS[0].id]: { state: "operated" as const, open: 8, total: 35, scheduled: null, observedAt: "2026-11-20T17:00:00.000Z", current: true, carried: false } };
  const page = buildSnowHub("colorado", ROWS, "https://x.test", lifts)!;
  const wolf = page.rows.find((r) => r.slug === ROWS[0].slug)!;
  assert.deepEqual(wolf.lifts, lifts[ROWS[0].id]);
  assert.equal(page.rows.filter((r) => r.lifts).length, 1);
  const md = snowHubMarkdown(page, "https://x.test");
  assert.match(md, /Lifts open \(operator feed\)/);
  assert.match(md, /\| 8 of 35 \(10:00 a\.m\. MT Nov 20\) \|/);
  assert.match(md, /open per that feed; it is not a confirmation/);
  // Without a feed the column is a dash and there is no note.
  const bare = snowHubMarkdown(buildSnowHub("colorado", ROWS, "https://x.test")!, "https://x.test");
  assert.doesNotMatch(bare, /open per that feed/);
});

test("official range outranks model base while keeping model new snow independent and quieting model zero", () => {
  const now = new Date("2026-12-29T20:00:00.000Z");
  const modelAt = "2026-12-29T18:00:00.000Z";
  const officialAt = "2026-12-29T19:00:00.000Z"; // 12:00 p.m. MT Dec 29
  const fixtures: ResortWithData[] = [
    resort({
      slug: "loveland",
      name: "Loveland",
      snow_report: snow({
        source: "open_meteo",
        base_depth: 50,
        new_snow_24h: 2,
        model_valid_at: modelAt,
        updated_at: modelAt,
        official_depth: { minIn: 18, maxIn: 30, observedAt: officialAt, label: "Snow report", url: "https://example.com/loveland" },
      }),
    }),
    resort({
      slug: "arapa",
      name: "Arapahoe Basin",
      snow_report: snow({
        source: "open_meteo",
        base_depth: 10,
        model_valid_at: modelAt,
        updated_at: modelAt,
        official_depth: { minIn: 24, maxIn: 26, observedAt: officialAt, label: "Lift report", url: "https://example.com/abasin" },
      }),
    }),
    resort({
      slug: "cooper",
      name: "Ski Cooper",
      snow_report: snow({
        source: "open_meteo",
        base_depth: 0,
        new_snow_24h: 1,
        model_valid_at: modelAt,
        updated_at: modelAt,
      }),
    }),
    resort({
      slug: "echo",
      name: "Echo Mountain",
      snow_report: snow({
        source: "open_meteo",
        base_depth: 0,
        model_valid_at: modelAt,
        updated_at: modelAt,
        official_depth: { minIn: 0, maxIn: 12, observedAt: officialAt, label: "Opening report", url: "https://example.com/echo" },
      }),
    }),
  ];
  const page = buildSnowHub("colorado", fixtures, "https://x.test", {}, now)!;
  assert.deepEqual(page.rows.map((r) => r.slug), ["arapa", "loveland", "echo", "cooper"]);
  const loveland = page.rows.find((r) => r.slug === "loveland")!;
  assert.equal(loveland.baseIn, 18);
  assert.equal(loveland.depth.formatted, "18–30″");
  assert.equal(loveland.depth.label, "Resort");
  assert.equal(loveland.depth.isEstimated, false);
  assert.equal(loveland.new24In, 2);
  const cooper = page.rows.find((r) => r.slug === "cooper")!;
  assert.equal(cooper.baseIn, null);
  assert.equal(cooper.depth.formatted, "—");
  assert.equal(cooper.new24In, 1);
  const echo = page.rows.find((r) => r.slug === "echo")!;
  assert.equal(echo.baseIn, 0);
  assert.equal(echo.depth.formatted, "0–12″");
  assert.equal(hasSnowBase(echo), true);
  assert.match(page.sentence.text, /Arapahoe Basin at base 24–26 in\. \(resort-reported, Lift report, 12:00 p\.m\. MT Dec 29\)/);
  assert.match(page.sentence.text, /Loveland at base 18–30 in\. \(resort-reported, Snow report, 12:00 p\.m\. MT Dec 29\), 2 in\. of new snow in 24 h \(model estimate\)/);
  assert.match(snowHubDescription(page.hub, page), /Deepest base right now: Arapahoe Basin, 24–26 in\. \(resort-reported\)\.$/);
  const md = snowHubMarkdown(page, "https://x.test");
  assert.match(md, /\| 2 \| \[Loveland\]\(.*\) \| 18–30 in\. \| 2 in\. \| – \| – \| Base: resort-reported \(Snow report\); Snow: model estimate \| Base: 12:00 p\.m\. MT Dec 29; Snow: 11:00 a\.m\. MT Dec 29 \|/);
  assert.match(md, /\| 4 \| \[Ski Cooper\]\(.*\) \| – \| 1 in\. \| – \| – \| model estimate \|/);
});

test("very old station values are hidden while verified official depth stands and true zeros remain visible", () => {
  const now = new Date("2026-12-29T20:00:00.000Z");
  const officialAt = "2026-12-29T19:00:00.000Z";
  const syncedAt = "2026-12-29T19:30:00.000Z";
  const fixtures: ResortWithData[] = [
    resort({
      slug: "wolf-creek",
      name: "Wolf Creek",
      snotel_station_id: "874:CO:SNTL",
      snow_report: snow({
        source: "snotel",
        observed_date: "2026-11-15",
        observed_time_zone: "America/Denver",
        base_depth: 80,
        new_snow_24h: 12,
        new_snow_48h: 18,
        swe_in: 12,
        pct_of_normal: 140,
        updated_at: syncedAt,
        official_depth: { minIn: 20, maxIn: 32, observedAt: officialAt, label: "Resort report", url: "https://example.com/wolf" },
      }),
    }),
    resort({
      slug: "stale-only",
      name: "Stale Only",
      snotel_station_id: "874:CO:SNTL",
      snow_report: snow({
        source: "snotel",
        observed_date: "2026-11-15",
        observed_time_zone: "America/Denver",
        base_depth: 90,
        new_snow_24h: 10,
        updated_at: syncedAt,
      }),
    }),
    resort({
      slug: "zero-station",
      name: "Zero Station",
      snow_report: snow({
        source: "snotel",
        observed_date: "2026-12-29",
        observed_time_zone: "America/Denver",
        base_depth: 0,
        updated_at: syncedAt,
      }),
    }),
    resort({
      slug: "zero-official",
      name: "Zero Official",
      snow_report: snow({
        source: "open_meteo",
        base_depth: 0,
        model_valid_at: "2026-12-29T18:00:00.000Z",
        updated_at: "2026-12-29T18:00:00.000Z",
        official_depth: { minIn: 0, maxIn: 0, observedAt: officialAt, label: "Closed report", url: "https://example.com/zero" },
      }),
    }),
  ];
  const page = buildSnowHub("colorado", fixtures, "https://x.test", {}, now)!;
  assert.deepEqual(page.rows.map((r) => r.slug), ["wolf-creek", "zero-official", "zero-station", "stale-only"]);
  assert.equal(page.reported, 3);
  assert.equal(page.asOf, syncedAt);
  const wolf = page.rows[0];
  assert.equal(wolf.baseIn, 20);
  assert.equal(wolf.depth.formatted, "20–32″");
  assert.equal(wolf.depth.label, "Resort");
  assert.equal(wolf.new24In, null);
  assert.equal(wolf.new48In, null);
  assert.equal(wolf.pctOfNormal, null);
  assert.equal(wolf.source, null);
  assert.equal(wolf.stationName, null);
  assert.equal(wolf.measuredAt, null);
  const stale = page.rows[3];
  assert.equal(stale.baseIn, null);
  assert.equal(stale.new24In, null);
  assert.equal(stale.depth.label, "Stale");
  assert.equal(stale.depth.formatted, "—");
  assert.equal(stale.source, null);
  assert.equal(stale.measuredAt, null);
  const zeroStation = page.rows[2];
  assert.equal(zeroStation.baseIn, 0);
  assert.equal(zeroStation.depth.formatted, "0″");
  assert.equal(zeroStation.depth.label, "Station");
  assert.equal(rowBaseText(zeroStation), "0 in.");
  const zeroOfficial = page.rows[1];
  assert.equal(zeroOfficial.baseIn, 0);
  assert.equal(zeroOfficial.depth.formatted, "0″");
  assert.equal(hasSnowBase(zeroOfficial), false);
  assert.doesNotMatch(page.sentence.text, /SNOTEL|Wolf Creek Summit|80 in\.|12 in\.|140%/);
  assert.match(page.sentence.text, /Wolf Creek at base 20–32 in\. \(resort-reported, Resort report, 12:00 p\.m\. MT Dec 29\)/);
  const md = snowHubMarkdown(page, "https://x.test");
  assert.match(md, /\| 1 \| \[Wolf Creek\]\(.*\) \| 20–32 in\. \| – \| – \| – \| Base: resort-reported \(Resort report\) \| Base: 12:00 p\.m\. MT Dec 29 \|/);
  assert.match(md, /\| 4 \| \[Stale Only\]\(.*\) \| – \| – \| – \| – \| Outdated station reading from 2026-11-15 \| – \|/);
  assert.doesNotMatch(md, /Wolf Creek Summit|80 in\.|90 in\.|140%/);
});

test("fresh official range keeps fresh station new snow attributed separately", () => {
  const now = new Date("2026-12-29T20:00:00.000Z");
  const wolf = resort({
    slug: "wolf-creek",
    name: "Wolf Creek",
    snotel_station_id: "874:CO:SNTL",
    snow_report: snow({
      source: "snotel",
      observed_date: "2026-12-29",
      observed_time_zone: "America/Denver",
      base_depth: 30,
      new_snow_24h: 4,
      swe_in: 8,
      pct_of_normal: 110,
      updated_at: "2026-12-29T18:00:00.000Z",
      official_depth: { minIn: 36, maxIn: 48, observedAt: "2026-12-29T19:00:00.000Z", label: "Ski report", url: "https://example.com/wolf" },
    }),
  });
  const page = buildSnowHub("colorado", [wolf], "https://x.test", {}, now)!;
  const row = page.rows[0];
  assert.match(row.depth.title ?? "", /Resort-reported base depth \(Ski report\) · Station 30″/);
  assert.equal(row.new24In, 4);
  assert.equal(row.pctOfNormal, 110);
  assert.equal(page.sentence.text, "As of 12:00 p.m. MT Dec 29, the deepest base in Colorado is Wolf Creek at base 36–48 in. (resort-reported, Ski report, 12:00 p.m. MT Dec 29), 4 in. of new snow in 24 h (SNOTEL, Wolf Creek Summit); 1 of 1 resorts have a report.");
  const md = snowHubMarkdown(page, "https://x.test");
  assert.match(md, /\| 1 \| \[Wolf Creek\]\(.*\) \| 36–48 in\. \| 4 in\. \| – \| 110% \| Base: resort-reported \(Ski report\); Snow: SNOTEL \(Wolf Creek Summit\) \| Base: 12:00 p\.m\. MT Dec 29; Snow: 11:00 a\.m\. MT Dec 29 \|/);
});

test("stale-only hub wording does not claim no reports yet this season", () => {
  const now = new Date("2026-12-29T20:00:00.000Z");
  const stale = measuredRow(
    resort({
      slug: "old",
      name: "Old Station",
      snotel_station_id: "874:CO:SNTL",
      snow_report: snow({ source: "snotel", observed_date: "2026-11-15", observed_time_zone: "America/Denver", base_depth: 20 }),
    }),
    {},
    now,
  );
  assert.equal(snowHubSentence([stale], { where: "in Utah", group: "Utah" }).text, "No current snow reports for the 1 Utah resort PeakCam tracks.");
});
