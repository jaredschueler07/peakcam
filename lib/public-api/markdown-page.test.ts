import { test } from "node:test";
import assert from "node:assert/strict";
import type { CamPublic, ResortListPublic, ResortPublic } from "./schema";
import { PUBLIC_API_ATTRIBUTION, PUBLIC_API_LICENSE_URL } from "./headers";
import { resortConditionsView } from "./conditions";
import {
  formatMountainTime,
  indexMarkdown,
  markdownPageHeaders,
  resortMarkdown,
  resortSummarySentence,
  sourceLabel,
  topMeasured24h,
} from "./markdown-page";

// ── Fixtures (wire shapes, built by hand) ────────────────────

const STATION = { id: "531:CO:SNTL", name: "Hoosier Pass", elevationFt: 11400 };
const AT = "2026-12-20T12:00:00.000Z"; // 05:00 MST

const EMPTY_PROFILE: ResortPublic["profile"] = {
  runsTotal: null,
  liftsTotal: null,
  skiableAcres: null,
  verticalFt: null,
  annualSnowfallIn: null,
  longestRunMi: null,
  description: null,
  descriptionSource: null,
  trailMapUrl: null,
  wikidataId: null,
  aliases: [],
  passes: [],
};

function m(value: number | null, unit: "in" | "percent" = "in", source: "snotel" | "open_meteo" | null = "snotel") {
  return { value, unit, source, measuredAt: AT, ...(source === "snotel" ? { station: STATION } : {}) };
}

function cam(over: Partial<CamPublic> = {}): CamPublic {
  return {
    id: "cam-1",
    name: "Summit",
    elevation: "11,000 ft",
    live: true,
    lastCheckedAt: "2026-12-20T11:00:00.000Z",
    stillUrl: "https://cams.example.com/summit.jpg",
    capturedAt: null,
    embedType: "image",
    pageUrl: "https://www.peakcam.io/resorts/breckenridge",
    sourceUrl: "https://cams.example.com/summit.jpg",
    kind: null,
    credit: null,
    sourceTermsUrl: null,
    ...over,
  };
}

function resort(over: Partial<ResortPublic> = {}): ResortPublic {
  return {
    slug: "breckenridge",
    name: "Breckenridge",
    canonicalUrl: "https://www.peakcam.io/resorts/breckenridge",
    apiUrl: "https://www.peakcam.io/api/v1/resorts/breckenridge",
    location: { state: "CO", region: "Summit County", country: "US", lat: 39.48, lon: -106.07, baseElevationFt: 9600, summitElevationFt: 12998 },
    profile: EMPTY_PROFILE,
    snow: {
      baseDepth: m(42),
      newSnow24h: m(6),
      newSnow48h: m(11),
      swe: m(9.5),
      pctOfNormal: m(118, "percent"),
      trend7d: { value: "rising", source: "snotel", measuredAt: AT, station: STATION },
      outlook: "more_snow",
      rating: "great",
      tags: ["powder", "fresh"],
      narrative: "Expect clear skies today..",
      reportedAt: AT,
      source: "snotel",
    },
    season: {
      status: "open",
      openDate: "2026-11-10",
      openDateKind: "confirmed",
      closingDate: null,
      seasonLabel: "2026-27",
      hemisphere: "north",
      asOf: "2026-12-20",
      source: "resort_openings",
      sourceUrl: null,
    },
    cams: [
      cam(),
      cam({ id: "cam-2", name: "Peak 8 Base", elevation: null, live: false, stillUrl: "https://www.peakcam.io/stills/peak8.jpg", capturedAt: "2026-12-20T11:30:00.000Z", embedType: "youtube" }),
      cam({ id: "cam-3", name: "Village", elevation: null, live: null, stillUrl: null, embedType: "iframe" }),
    ],
    websiteUrl: "https://www.breckenridge.com",
    attribution: PUBLIC_API_ATTRIBUTION,
    license: PUBLIC_API_LICENSE_URL,
    updatedAt: AT,
    ...over,
  };
}

function light(slug: string, name: string, state: string, snow: { base: number | null; h24: number | null; h48: number | null; source: "snotel" | "open_meteo" } | null) {
  return {
    slug,
    name,
    canonicalUrl: `https://www.peakcam.io/resorts/${slug}`,
    apiUrl: `https://www.peakcam.io/api/v1/resorts/${slug}`,
    location: { state, region: "r", country: state === "Chile" ? "CL" : "US", lat: 40, lon: -105 },
    snow: snow ? { baseDepth: snow.base, newSnow24h: snow.h24, newSnow48h: snow.h48, unit: "in" as const, source: snow.source, measuredAt: AT } : null,
    rating: null,
    seasonStatus: "unknown" as const,
    camCount: 2,
    liveCamCount: 1,
  };
}

function list(over: Partial<ResortListPublic> = {}): ResortListPublic {
  const resorts = [
    light("alta", "Alta", "UT", { base: 60, h24: 14, h48: 20, source: "snotel" }),
    light("breckenridge", "Breckenridge", "CO", { base: 42, h24: 6, h48: 11, source: "snotel" }),
    light("vail", "Vail", "CO", { base: 40, h24: 6, h48: 9, source: "snotel" }),
    light("whistler", "Whistler Blackcomb", "BC", { base: 80, h24: 30, h48: 40, source: "open_meteo" }),
    light("portillo", "Ski Portillo", "Chile", { base: 0, h24: 0, h48: 0, source: "open_meteo" }),
    light("loveland", "Loveland", "CO", { base: 30, h24: 0, h48: 2, source: "snotel" }),
    light("new-resort", "New Resort", "VT", null),
  ];
  return { count: resorts.length, resorts, attribution: PUBLIC_API_ATTRIBUTION, license: PUBLIC_API_LICENSE_URL, generatedAt: AT, ...over };
}

// ── Helpers ──────────────────────────────────────────────────

test("formatMountainTime renders the data clock in Mountain Time", () => {
  assert.equal(formatMountainTime(AT), "5:00 AM MT on Dec 20, 2026");
  assert.equal(formatMountainTime("2026-07-04T18:30:00Z"), "12:30 PM MT on Jul 4, 2026"); // MDT
  assert.equal(formatMountainTime("garbage"), "an unknown time");
});

test("sourceLabel names the station for SNOTEL and says estimate for the model", () => {
  assert.equal(sourceLabel(m(1)), "SNOTEL, Hoosier Pass, 11,400 ft");
  assert.equal(sourceLabel({ source: "snotel", station: { id: "1:X:SNTL", name: null, elevationFt: null } }), "SNOTEL, station 1:X:SNTL");
  assert.equal(sourceLabel(m(1, "in", "open_meteo")), "weather-model estimate");
  assert.equal(sourceLabel({ source: null }), "source unknown");
});

// ── Resort page ──────────────────────────────────────────────

test("the resort summary sentence is dated, labelled by source, and uses the narrative once", () => {
  const sentence = resortSummarySentence(resort());
  assert.equal(
    sentence,
    "As of 5:00 AM MT on Dec 20, 2026, the latest SNOTEL daily reading for Breckenridge shows a 42 in base, 6 in of new snow in the last 24 hours and 11 in over 48 hours (SNOTEL, Hoosier Pass, 11,400 ft). Snow water equivalent is 118% of the station's 1991-2020 median for today's date. Conditions rating: great; powder, fresh. Expect clear skies today.",
  );
});

test("a model-estimated resort says so and never claims a station", () => {
  const r = resort({
    name: "Whistler Blackcomb",
    location: { state: "BC", region: "Coast Mountains", country: "CA", lat: 50.1, lon: -122.9, baseElevationFt: null, summitElevationFt: null },
    snow: {
      ...resort().snow!,
      baseDepth: m(80, "in", "open_meteo"),
      newSnow24h: m(3, "in", "open_meteo"),
      newSnow48h: m(null, "in", "open_meteo"),
      swe: m(null, "in", "open_meteo"),
      pctOfNormal: m(null, "percent", "open_meteo"),
      trend7d: { value: null, source: "open_meteo", measuredAt: AT },
      rating: null,
      tags: [],
      narrative: null,
      source: "open_meteo",
    },
  });
  const md = resortMarkdown(r);
  assert.match(md, /^# Whistler Blackcomb, British Columbia: snow report and webcams\n/);
  assert.match(md, /As of 5:00 AM MT on Dec 20, 2026, Whistler Blackcomb has a 80 in base and 3 in of new snow in the last 24 hours \(weather-model estimate\)\./);
  assert.ok(!md.includes("SNOTEL,"), "no station label on a model resort");
  assert.match(md, /\| New snow, 48 h \| n\/a \| weather-model estimate \|/);
  // A model estimate observes nothing: the Observed cell is n/a, the Fetched cell is the sync instant.
  assert.match(md, /^\| Base depth \| 80 in \| weather-model estimate \| n\/a \| 2026-12-20T12:00:00\.000Z \|$/m);
  assert.doesNotMatch(md, /Whistler Blackcomb measures|daily reading/);
});

test("the snow table prints two times per number: the station reading's day and PeakCam's last read", () => {
  const day = "2026-12-19T23:59:59.000Z";
  const withDay = <T extends object>(x: T) => ({ ...x, fetchedAt: AT, observedAt: day });
  const base = resort().snow!;
  const md = resortMarkdown(resort({ snow: { ...base, baseDepth: withDay(base.baseDepth), newSnow24h: withDay(base.newSnow24h), newSnow48h: withDay(base.newSnow48h), swe: withDay(base.swe), pctOfNormal: withDay(base.pctOfNormal), observedAt: day } }));
  assert.ok(md.includes("| Measure | Value | Source | Observed (UTC day) | Fetched (UTC) |"));
  assert.ok(!md.includes("Measured at (UTC)"));
  // Day resolution only: the end-of-day stamp's clock is not printed as if it were a reading time.
  assert.ok(md.includes("| Base depth | 42 in | SNOTEL, Hoosier Pass, 11,400 ft | 2026-12-19 | 2026-12-20T12:00:00.000Z |"));
  assert.ok(!md.includes("23:59:59"));
});

test("a missing percent of normal says why in the table, on the overview and the snow-report alternate (audit #6b)", () => {
  const withStatus = (status: NonNullable<ResortPublic["snow"]>["pctOfNormalStatus"], source: "snotel" | "open_meteo" = "snotel") =>
    resort({ snow: { ...resort().snow!, pctOfNormal: m(null, "percent", source), pctOfNormalStatus: status } });
  // A weather-model resort.
  assert.ok(resortMarkdown(withStatus("no_station", "open_meteo")).includes("| Percent of normal | n/a (no station) | weather-model estimate |"));
  // A station whose figure is withheld this early: the reason, never the raw percentage.
  const early = resortMarkdown(withStatus("withheld_low_swe"));
  assert.ok(early.includes("| Percent of normal | n/a (under 2 in. of SWE) | SNOTEL, Hoosier Pass, 11,400 ft |"));
  assert.doesNotMatch(early, /Snow water equivalent is \d+% of the station/);
  assert.ok(resortMarkdown(withStatus("no_swe")).includes("| Percent of normal | n/a (no SWE reading) |"));
  assert.ok(resortMarkdown(withStatus("no_normal")).includes("| Percent of normal | n/a (no normal for this date) |"));
  assert.ok(resortMarkdown(withStatus("withheld_out_of_band")).includes("| Percent of normal | n/a (outside 10–300%) |"));
  // The snow-report alternate prints the same table.
  assert.ok(snowReportMarkdown(withStatus("no_normal"), { now: new Date(AT), history: [], forecast: null, userReportCount48h: 0 }).includes("| Percent of normal | n/a (no normal for this date) |"));
  // A published figure is unchanged, and a document without the status field keeps the bare n/a.
  assert.ok(resortMarkdown(resort({ snow: { ...resort().snow!, pctOfNormalStatus: "published" } })).includes("| Percent of normal | 118% |"));
  assert.ok(resortMarkdown(resort({ snow: { ...resort().snow!, pctOfNormal: m(null, "percent") } })).includes("| Percent of normal | n/a | SNOTEL"));
});

test("resortMarkdown carries the table, season, cams with capture provenance, links and attribution", () => {
  const md = resortMarkdown(resort());
  const lines = md.split("\n");
  assert.equal(lines[0], "# Breckenridge, Colorado: snow report and webcams");
  assert.match(lines[2], /^As of 5:00 AM MT on Dec 20, 2026, the latest SNOTEL daily reading for Breckenridge shows/);

  // The hand-built fixture predates observedAt / fetchedAt: reading day unknown, fetch time from the legacy measuredAt.
  assert.ok(md.includes("| Base depth | 42 in | SNOTEL, Hoosier Pass, 11,400 ft | n/a | 2026-12-20T12:00:00.000Z |"));
  assert.ok(md.includes("| Snow water equivalent | 9.5 in |"));
  assert.ok(md.includes("| Percent of normal | 118% |"));
  assert.ok(md.includes("7-day trend: rising; outlook: more snow."));
  assert.ok(md.includes("Season: open (2026-27 season); opening date Nov 10, 2026, as of 2026-12-20."));
  // audit #10: an open status that does not rest on a date says so, and a passed projection is called unconfirmed.
  const season = resort().season;
  const withSeason = (over: Partial<ResortPublic["season"]>) => resortMarkdown(resort({ season: { ...season, ...over } }));
  assert.ok(
    withSeason({ openDate: "2026-11-26", openDateKind: "projected", statusBasis: "feed_open", openedOn: "2026-11-26", operatingStatus: "OPEN", projectionPassed: false }).includes(
      "Season: open (2026-27 season); lift feed first showed lifts running Nov 26, 2026; projected opening Nov 26, 2026, as of 2026-12-20.",
    ),
  );
  assert.ok(
    withSeason({ openDate: null, openDateKind: null, seasonLabel: null, statusBasis: "operator_feed", openedOn: null, operatingStatus: "OPEN", projectionPassed: false }).includes(
      "Season: open; per the operator lift feed, as of 2026-12-20.",
    ),
  );
  assert.ok(
    withSeason({ status: "unknown", openDate: "2026-11-26", openDateKind: "projected", statusBasis: "projected_date", openedOn: null, operatingStatus: "UNKNOWN", projectionPassed: true }).includes(
      "Season: unknown (2026-27 season); projected opening Nov 26, 2026 has passed without confirmation, as of 2026-12-20.",
    ),
  );
  assert.ok(
    withSeason({ statusBasis: "confirmed_date", openedOn: "2026-11-10", operatingStatus: "CLOSED_TODAY", projectionPassed: false }).includes(
      "Season: open (2026-27 season); opening date Nov 10, 2026; closed today per the operator lift feed, as of 2026-12-20.",
    ),
  );

  assert.ok(md.includes("## Webcams (3)"));
  assert.ok(md.includes("- Summit (11,000 ft): snapshot passed last check, provider still, capture time unknown, watch at https://www.peakcam.io/resorts/breckenridge"));
  assert.ok(md.includes("- Peak 8 Base: failed last check, captured 2026-12-20T11:30:00.000Z, watch at"));
  assert.ok(md.includes("- Village: not yet checked, no still image, watch at"));

  assert.ok(md.includes("- Page: https://www.peakcam.io/resorts/breckenridge\n- API: https://www.peakcam.io/api/v1/resorts/breckenridge\n- Cams API: https://www.peakcam.io/api/v1/resorts/breckenridge/cams\n- Timelapses API: https://www.peakcam.io/api/v1/resorts/breckenridge/timelapses\n- Powder feed (Atom): https://www.peakcam.io/resorts/breckenridge/powder.xml\n- Resort website: https://www.breckenridge.com"));
  assert.ok(md.includes("Canonical: https://www.peakcam.io/resorts/breckenridge"));
  assert.ok(md.includes(`Data: ${PUBLIC_API_ATTRIBUTION}. Cite the canonical URL`));
  assert.ok(md.endsWith(`License: ${PUBLIC_API_LICENSE_URL}\n`));
});

test("a cam's raw elevation column prints as feet in the overview and the webcams alternate (audit #15)", () => {
  // Production holds bare digit strings; both lines used to print "(11068)".
  const cams = [cam({ elevation: "11068" }), cam({ id: "cam-2", name: "Lodge", elevation: "summit" })];
  for (const md of [resortMarkdown(resort({ cams })), webcamsMarkdown(resort({ cams }), { timelines: {} })]) {
    assert.match(md, /^- Summit \(11,068 ft\): snapshot passed last check, /m);
    assert.match(md, /^- Lodge: snapshot passed last check, /m);
    assert.doesNotMatch(md, /11068|\(summit\)/);
  }
});

test("a resort with no report and no cams still renders a complete, honest page", () => {
  const md = resortMarkdown(resort({ snow: null, cams: [] }), { now: new Date(AT) });
  assert.ok(md.includes("As of 5:00 AM MT on Dec 20, 2026, PeakCam has no snow report for Breckenridge yet."));
  assert.ok(!md.includes("| Measure |"));
  assert.ok(md.includes("## Webcams (0)\n\nNo active webcams."));
});

test("markdownPageHeaders is the public API set plus canonical Link and noindex", () => {
  const h = markdownPageHeaders("https://www.peakcam.io/resorts/breckenridge");
  assert.equal(h["Content-Type"], "text/markdown; charset=utf-8");
  assert.equal(h["X-Robots-Tag"], "noindex");
  assert.equal(h["Cache-Control"], "public, s-maxage=900, stale-while-revalidate=3600");
  assert.equal(h["Access-Control-Allow-Origin"], "*");
  assert.match(h.Link, /rel="author"/);
  assert.match(h.Link, /rel="license"/);
  assert.ok(h.Link.endsWith('<https://www.peakcam.io/resorts/breckenridge>; rel="canonical"'));
  for (const [k, v] of Object.entries(h)) assert.ok(/^[\x20-\x7e]*$/.test(v), `${k} must be printable ASCII (Latin-1 header rule)`);
});

// ── Index page ───────────────────────────────────────────────

test("topMeasured24h ranks SNOTEL resorts with new snow, excluding model rows and zeros", () => {
  assert.deepEqual(
    topMeasured24h(list()).map((r) => r.slug),
    ["alta", "breckenridge", "vail"], // Whistler (model) and Loveland (0 in) excluded; Breck beats Vail on 48 h
  );
  assert.equal(topMeasured24h(list(), 2).length, 2);
});

test("indexMarkdown has the dated line, the measured top list, state hubs and entry points", () => {
  const md = indexMarkdown(list());
  assert.match(md, /^# PeakCam: ski resort snow reports and live webcams\n\n> Snow reports and live webcams for 7 ski resorts/);
  assert.ok(md.includes("As of 5:00 AM MT on Dec 20, 2026, 3 of 4 station-measured resorts report new snow in the last 24 hours; the most is 14 in at Alta, Utah (SNOTEL)."));
  assert.ok(md.includes("| 1 | [Alta](https://www.peakcam.io/resorts/alta), Utah | 14 in | 20 in | 60 in | https://www.peakcam.io/resorts/alta/index.md |"));
  assert.ok(!md.includes("Whistler"), "model-estimated rows stay out of the measured table");
  assert.ok(md.includes("- [Colorado](https://www.peakcam.io/ski-cams/colorado): 3 resorts"));
  assert.ok(md.includes("- [Chile](https://www.peakcam.io/ski-cams/chile): 1 resort"));
  assert.ok(md.includes("- Markdown: https://www.peakcam.io/resorts/{slug}/index.md"));
  assert.ok(md.includes("- Powder feed (Atom): https://www.peakcam.io/resorts/{slug}/powder.xml"));
  assert.ok(md.includes("- OpenAPI 3.1: https://www.peakcam.io/api/v1/openapi.json"));
  assert.ok(md.includes("- API catalog (RFC 9727): https://www.peakcam.io/.well-known/api-catalog"));
  assert.ok(md.includes("Canonical: https://www.peakcam.io/"));
  assert.ok(md.endsWith(`License: ${PUBLIC_API_LICENSE_URL}\n`));
});

test("indexMarkdown with no measured new snow says so instead of printing an empty table", () => {
  const l = list();
  for (const r of l.resorts) if (r.snow) r.snow.newSnow24h = 0;
  const md = indexMarkdown(l);
  assert.ok(md.includes("none of the 4 station-measured resorts reports new snow"));
  assert.ok(md.includes("No measured new snow in the last 24 hours."));
  assert.ok(!md.includes("| # | Resort |"));
});

test("indexMarkdown honours baseUrl for site links (previews)", () => {
  const md = indexMarkdown(list(), { baseUrl: "https://preview.example" });
  assert.ok(md.includes("- API base: https://preview.example/api/v1"));
  assert.ok(md.includes("https://preview.example/ski-cams/colorado"));
});

// ── Subpage alternates (parity plan P2) ──────────────────────

import { snowReportMarkdown, webcamsMarkdown } from "./markdown-page";

test("resortMarkdown adds the Status and freshness section when the P6 contract is passed", () => {
  const view = resortConditionsView(
    {
      id: "id-alta", name: "Alta", slug: "alta", state: "UT", country: "US", region: "Wasatch", lat: 40.59, lng: -111.64, website_url: null, cam_page_url: null, cond_rating: "great",
      snotel_station_id: "766:UT:SNTL", x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: "2026-01-01T00:00:00Z", cams: [], lifts_total: 11, runs_total: 119,
      snow_report: { id: "sr", resort_id: "id-alta", base_depth: 60, new_snow_24h: 12, new_snow_48h: 20, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null, conditions: "Powder Day||Deep.", source: "snotel", updated_at: "2026-12-20T12:00:00Z", swe_in: 14, pct_of_normal: 118, trend_7d: "rising", outlook: "more_snow", auto_cond_rating: "great", snowing_now: false },
    },
    {
      now: new Date("2026-12-20T18:00:00Z"),
      opening: { id: "o", resort_id: "id-alta", season: "2026-27", projected_open: "2026-11-20", confirmed_open: null, closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z" },
      operator: { resort_id: "id-alta", id: "os", source: "liftie", source_id: "alta", observed_at: "2026-12-20T17:00:00Z", fetched_at: "2026-12-20T17:05:00Z", lifts_open: 7, lifts_hold: 1, lifts_scheduled: 0, lifts_closed: 3, lifts_total: 11, trails_open: null, trails_total: null, base_depth_in: null, surface: null, opening_date: null, source_url: null, verified: false },
      observationStations: [],
    },
  );
  const md = resortMarkdown(resort(), { now: new Date(AT), conditions: view });
  assert.match(md, /## Status and freshness\n\n\*\*OPEN\*\* — As of 10:00 a\.m\. MT Dec 20, Alta is open: 7 of 11 lifts open \(operator feed, 1 h old\)/);
  assert.match(md, /\| Lifts open \| 7 \| operator \| 2026-12-20T17:00:00\.000Z \| live \(1 h\) \|/);
  assert.match(md, /\| Base depth \(measured\) \| 60 in \| snotel \| 2026-12-20T12:00:00\.000Z \| recent \(6 h\) \|/);
  assert.match(md, /\| Runs total \| 119 \| profile \| static \| recent \|/);
  assert.ok(md.includes("| Field | Value | Source | Observed or last checked (UTC) | Freshness |"));
  assert.match(md, /Recommendable today: yes\. operator feed \(1 h old\): 7 of 11 lifts open; base 60 in \(snotel, recent, checked 6 h ago\)/);
  assert.match(md, /Recommendable today: yes\. operator feed \(1 h old\): 7 of 11 lifts open; base 60 in/);
  assert.match(md, /schema https:\/\/www\.peakcam\.io\/\.well-known\/schemas\/resort-conditions-v1\.json/);
  // audit #10: the footer names all three things that can make a status OPEN (a stored feed opening since #172).
  assert.match(md, /Status is OPEN only on a fresh operator lift feed, a resort-confirmed opening date, a lift-feed opening recorded earlier this season, or a published closing date still ahead where no opening date is on file\. Local day 2026-12-20 \(America\/Denver\)\./);
  assert.doesNotMatch(resortMarkdown(resort(), { now: new Date(AT) }), /Status and freshness/);
  // The section sits between the season line and the instruments block.
  assert.ok(md.indexOf("Season:") < md.indexOf("## Status and freshness"));
  assert.ok(md.indexOf("## Status and freshness") < md.indexOf("## Webcams"));
});

test("resortMarkdown labels a stored description with its source and links the subpages", () => {
  const md = resortMarkdown(resort(), { now: new Date(AT), description: { text: "Alta-style powder.", source: "operator" } });
  assert.match(md, /^Description \(operator\): Alta-style powder\.$/m);
  assert.match(md, /^- Snow report: https:\/\/www\.peakcam\.io\/resorts\/breckenridge\/snow-report \(markdown: https:\/\/www\.peakcam\.io\/resorts\/breckenridge\/snow-report\/index\.md\)$/m);
  assert.match(md, /^- Webcams: https:\/\/www\.peakcam\.io\/resorts\/breckenridge\/webcams \(markdown: .*\/webcams\/index\.md\)$/m);
  assert.doesNotMatch(resortMarkdown(resort(), { now: new Date(AT) }), /Description \(/);
});

test("snowReportMarkdown: today's table, dated history, forecast with its caveat, report count, station link", () => {
  const md = snowReportMarkdown(resort(), {
    now: new Date(AT),
    history: [
      { date: "2026-12-20", station_id: "531:CO:SNTL", snow_depth_in: 42, swe_in: 9.5, precip_accum_in: 12.1, temp_max_f: 28, temp_min_f: 10, qc_flag: "valid" },
      { date: "2026-12-19", station_id: "531:CO:SNTL", snow_depth_in: 36, swe_in: 8.9, precip_accum_in: 11.4, temp_max_f: null, temp_min_f: 4, qc_flag: "suspect" },
    ],
    forecast: [
      { dow: "Today", condition: "heavy-snow", high: 24, low: 12, snowInches: 6, shortForecast: "Heavy Snow", windSpeed: 10, windDirection: "W", windGust: null, precipProbability: 90, feelsLike: 14 },
    ],
    userReportCount48h: 2,
  });
  assert.match(md, /^# Breckenridge snow report: measured conditions$/m);
  assert.match(md, /^Canonical: https:\/\/www\.peakcam\.io\/resorts\/breckenridge\/snow-report$/m);
  assert.match(md, /^\| Base depth \| 42 in \| SNOTEL, Hoosier Pass, 11,400 ft \| n\/a \| 2026-12-20T12:00:00\.000Z \|$/m);
  assert.match(md, /^\| 2026-12-19 \| 36 in \| 8\.9 in \| 11\.4 in \| n\/a \/ 4°F \| suspect \|$/m);
  assert.match(md, /Rows are daily readings from NRCS station 531:CO:SNTL/);
  assert.match(md, /^\| Today \| Heavy Snow \| 24°F \/ 12°F \| 6 in \| 90% \|$/m);
  assert.match(md, /keyword estimates from the forecast text/);
  assert.match(md, /^2 user-submitted conditions reports in the last 48 hours/m);
  assert.match(md, /methodology#snotel \(station 531:CO:SNTL, Hoosier Pass\)/);
  // A model-only resort is not headed "measured": by the caller's flag, or by the report's own source.
  const quiet = { now: new Date(AT), history: [], forecast: null, userReportCount48h: 0 };
  const modelSnow = { ...resort().snow!, source: "open_meteo" as const, baseDepth: m(42, "in", "open_meteo"), newSnow24h: m(6, "in", "open_meteo") };
  assert.match(snowReportMarkdown(resort({ snow: modelSnow }), quiet), /^# Breckenridge snow report: model-estimated conditions$/m);
  assert.match(snowReportMarkdown(resort({ snow: null }), { ...quiet, measured: false }), /^# Breckenridge snow report: model-estimated conditions$/m);
  assert.match(snowReportMarkdown(resort(), { ...quiet, measured: true }), /^# Breckenridge snow report: measured conditions$/m);
  // review r1-6: a resort with no station has no station to read about and no station history to wait for.
  const modelOnly = snowReportMarkdown(resort({ snow: modelSnow }), { ...quiet, measured: false });
  assert.match(modelOnly, /^- How model estimates work: https:\/\/www\.peakcam\.io\/methodology#limits$/m);
  assert.match(modelOnly, /^No daily model estimates stored for this resort yet\.$/m);
  assert.doesNotMatch(modelOnly, /How the station is read|methodology#snotel|station history/);
  assert.match(snowReportMarkdown(resort(), quiet), /^- How the station is read: https:\/\/www\.peakcam\.io\/methodology#snotel \(station 531:CO:SNTL, Hoosier Pass\)$/m);
  // No history, no forecast, no report: honest lines, no table.
  const empty = snowReportMarkdown(resort({ snow: null }), { now: new Date(AT), history: [], forecast: null, userReportCount48h: 0 });
  assert.match(empty, /No snow report yet this season\./);
  assert.match(empty, /^# Breckenridge snow report$/m);
  assert.match(empty, /No daily history stored for this resort yet\./);
  assert.match(empty, /Forecast unavailable at render time\./);
  assert.match(empty, /No user-submitted conditions reports in the last 48 hours\./);

  const nonUs = snowReportMarkdown(resort({ location: { ...resort().location, country: "CA" } }), {
    now: new Date(AT),
    history: [],
    forecast: [
      { dow: "Today", condition: "snow", high: 20, low: 10, snowInches: 4, shortForecast: "Snow | Gusts", windSpeed: 12, windDirection: "W", windGust: null, precipProbability: 80, feelsLike: 12 },
    ],
    userReportCount48h: 0,
  });
  assert.match(nonUs, /\| Today \| Snow \\\| Gusts \|/);
  assert.match(nonUs, /Weather data by Open-Meteo\.com \(CC BY 4\.0/);
});

test("webcamsMarkdown: counts by health, one line per cam, frames on tape only where they exist", () => {
  const md = webcamsMarkdown(resort(), {
    now: new Date(AT),
    timelines: {
      "cam-1": {
        camId: "cam-1",
        hours: 24,
        frames: [{ id: 1, camId: "cam-1", url: "https://x.supabase.co/storage/v1/object/public/cam-stills/archive/cam-1/a.jpg", capturedAt: "2026-12-20T06:00:00.000Z", snow24hAtCapture: 6, keeper: true }],
        lastStorm: { id: 1, camId: "cam-1", url: "https://x.supabase.co/storage/v1/object/public/cam-stills/archive/cam-1/a.jpg", capturedAt: "2026-12-20T06:00:00.000Z", snow24hAtCapture: 6, keeper: true },
      },
    },
  });
  assert.match(md, /^# Breckenridge webcams: 3 cams$/m);
  assert.match(md, /^3 webcams at Breckenridge\. 1 passed its last check, 1 failed and 1 is awaiting a check\. Latest check was 4:00 AM MT on Dec 20, 2026\.$/m);
  assert.match(md, /^- Summit \(11,000 ft\): snapshot passed last check, provider still, capture time unknown, watch at https:\/\/www\.peakcam\.io\/resorts\/breckenridge$/m);
  assert.match(md, /^  - Last 24 h on tape \(1 frame\):$/m);
  assert.match(md, /^    - 2026-12-20T06:00:00\.000Z, 6 in new in 24 h at capture: https:\/\/x\.supabase\.co/m);
  assert.match(md, /^  - Last storm on tape: 2026-12-20T06:00:00\.000Z \(6 in in 24 h\)/m);
  assert.match(md, /^Canonical: https:\/\/www\.peakcam\.io\/resorts\/breckenridge\/webcams$/m);
  // Only cam-1 has frames; the others get just their line.
  assert.equal((md.match(/Last 24 h on tape/g) ?? []).length, 1);
  const none = webcamsMarkdown(resort({ cams: [] }), { now: new Date(AT), timelines: {} });
  assert.match(none, /^# Breckenridge webcams: 0 cams$/m);
  assert.match(none, /PeakCam lists no active webcams for Breckenridge\./);
});

test("webcamsMarkdown: the heading counts listed cams and never calls the count live (audit #7)", () => {
  // Every cam failed its last probe (Big White on 2026-12-08): the heading
  // used to read "2 live cams" one line above "0 live, 2 offline".
  const md = webcamsMarkdown(
    resort({ cams: [cam({ live: false }), cam({ id: "cam-2", name: "Peak 8 Base", live: false })] }),
    { now: new Date(AT), timelines: {} },
  );
  const heading = md.split("\n")[0];
  assert.equal(heading, "# Breckenridge webcams: 2 cams");
  assert.doesNotMatch(heading, /live/i);
  assert.match(md, /^2 webcams at Breckenridge\. 2 failed their last check\. Latest check was 4:00 AM MT on Dec 20, 2026\.$/m);
  const one = webcamsMarkdown(resort({ cams: [cam({ live: false })] }), { now: new Date(AT), timelines: {} });
  assert.equal(one.split("\n")[0], "# Breckenridge webcams: 1 cam");
});

test("webcamsMarkdown and resortMarkdown distinguish snapshots, links, live players, and failed checks", () => {
  const bigWhiteCams = Array.from({ length: 12 }, (_, i) => cam({ id: `bw-${i}`, name: `Cam ${i + 1}`, elevation: null, embedType: "image", live: true }));
  const bwMd = webcamsMarkdown(resort({ name: "Big White", cams: bigWhiteCams }), { now: new Date(AT), timelines: {} });
  assert.match(bwMd, /^12 webcams at Big White\. 12 passed their last check\. Latest check was 4:00 AM MT on Dec 20, 2026\.$/m);
  assert.equal((bwMd.match(/snapshot passed last check/g) ?? []).length, 12);
  assert.doesNotMatch(bwMd.replace("A camera can go online or offline between checks.", ""), /\boffline\b/i);
  assert.doesNotMatch(bwMd, /^- Cam \d+: live,/m);

  const mixed = [
    cam({ id: "img-ok", name: "Snap OK", elevation: null, embedType: "image", live: true }),
    cam({ id: "img-bad", name: "Snap Fail", elevation: null, embedType: "image", live: false }),
    cam({ id: "lnk-ok", name: "Link OK", elevation: null, embedType: "link", live: true, stillUrl: null }),
    cam({ id: "lnk-bad", name: "Link Fail", elevation: null, embedType: "link", live: false, stillUrl: null }),
    cam({ id: "yt-ok", name: "Stream OK", elevation: null, embedType: "youtube", live: true, stillUrl: null }),
    cam({ id: "yt-bad", name: "Stream Fail", elevation: null, embedType: "youtube", live: false, stillUrl: null }),
    cam({ id: "unk", name: "Unchecked", elevation: null, embedType: "iframe", live: null, lastCheckedAt: null, stillUrl: null }),
  ];
  const timelapses = [
    {
      camId: "img-ok",
      current: {
        id: "tl-1",
        window: "24h",
        url: "https://x.supabase.co/storage/v1/object/public/cam-timelapses/img-ok.mp4",
        posterUrl: null,
        frames: 96,
        startsAt: "2026-12-19T12:00:00.000Z",
        endsAt: "2026-12-20T12:00:00.000Z",
        bytes: 500_000,
        renderedAt: "2026-12-20T12:05:00.000Z",
        stormDate: null,
      },
      storms: [],
    },
  ];
  const now = new Date("2026-12-20T13:00:00Z");
  const expired = new Date("2026-12-21T12:00:00Z");
  for (const md of [
    resortMarkdown(resort({ cams: mixed }), { now: expired, timelapses }),
    webcamsMarkdown(resort({ cams: mixed }), { now: expired, timelines: {}, timelapses }),
  ]) assert.doesNotMatch(md, /img-ok\.mp4|Recent time-lapse/);
  for (const md of [
    resortMarkdown(resort({ cams: mixed }), { now, timelapses }),
    webcamsMarkdown(resort({ cams: mixed }), { now, timelines: {}, timelapses }),
  ]) {
    assert.match(md, /Recent time-lapse .*img-ok\.mp4/);
    assert.match(md, /^- Snap OK: snapshot passed last check, /m);
    assert.match(md, /^- Snap Fail: snapshot failed last check, /m);
    assert.match(md, /^- Link OK: link working, /m);
    assert.match(md, /^- Link Fail: link failed last check, /m);
    assert.match(md, /^- Stream OK: live, /m);
    assert.match(md, /^- Stream Fail: failed last check, /m);
    assert.match(md, /^- Unchecked: not yet checked, /m);
    const footnote = md.match(/^Each status reflects the last check\..*$/m)?.[0];
    assert.ok(footnote, "expected concise status footnote");
    assert.match(footnote, /^Each status reflects the last check\. A camera can go online or offline between checks\./);
    assert.match(footnote, /provider snapshots are served as published/i);
    assert.match(footnote, /age is unknown/i);
    assert.match(footnote, /Timelapse clips/);
    assert.doesNotMatch(md, /^- .*: .*offline/im);
  }
  const webcamsNote = webcamsMarkdown(resort({ cams: mixed }), { timelines: {} }).match(/^Each status reflects the last check\..*$/m)?.[0];
  assert.ok(webcamsNote && webcamsNote.includes("Frames on tape"));
});

test("resortMarkdown and snowReportMarkdown render officialDepth separately with honest timestamps and n/a telemetry", () => {
  const official = {
    minIn: 12,
    maxIn: 24,
    observedAt: "2026-12-20T15:30:00.000Z",
    label: "Resort | Report\nFeed",
    url: "https://example.com/snow",
  };
  const r = resort({
    name: "Killington",
    snow: {
      ...resort().snow!,
      source: "open_meteo",
      baseDepth: m(null, "in", "open_meteo"),
      newSnow24h: m(0, "in", "open_meteo"),
      newSnow48h: m(0, "in", "open_meteo"),
      swe: m(null, "in", "open_meteo"),
      pctOfNormal: m(null, "percent", "open_meteo"),
      officialDepth: official,
    },
  });
  const md = resortMarkdown(r, { now: new Date(AT) });
  assert.ok(md.includes("| Base depth | n/a | weather-model estimate | n/a | 2026-12-20T12:00:00.000Z |"));
  assert.ok(md.includes("| Official base report | 12–24″ | Resort \\| Report Feed (https://example.com/snow) | 2026-12-20 | n/a |"));
  assert.match(md, /Official base report: 12–24″ \(Resort \| Report Feed, 8:30 AM MT on Dec 20, 2026; https:\/\/example\.com\/snow\)\./);
  assert.doesNotMatch(resortMarkdown(resort(), { now: new Date(AT) }), /Official base report/);

  const sub = snowReportMarkdown(r, { now: new Date(AT), history: [], forecast: null, userReportCount48h: 0 });
  assert.ok(sub.includes("| Official base report | 12–24″ | Resort \\| Report Feed (https://example.com/snow) | 2026-12-20 | n/a |"));
});
