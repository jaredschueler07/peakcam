import { test } from "node:test";
import assert from "node:assert/strict";
import type { Cam, ResortWithData, SnowReport } from "./types";
import type { ResortOpening } from "./openings";
import { buildResortFaqPage, faqPageLd, waterYearDayLabel, MAX_FAQ_ITEMS } from "./resort-faq";

// Fixture: a SNOTEL-fed Utah resort with every profile column filled, in
// season, so the full question set can be asserted; the "missing data" tests
// strip fields from it.

const NOW = new Date("2026-12-20T15:00:00Z"); // 8:00 a.m. MST, in season
const AT = "2026-12-20T12:00:00.000Z";

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: "cam-1",
    resort_id: "r1",
    name: "Collins",
    elevation: "9,000 ft",
    embed_type: "youtube",
    embed_url: null,
    youtube_id: "abc",
    is_active: true,
    consecutive_failures: 0,
    auto_disabled: false,
    last_checked_at: AT,
    created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function snow(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "s1",
    resort_id: "r1",
    base_depth: 42,
    new_snow_24h: 6,
    new_snow_48h: 11,
    trails_open: null,
    trails_total: null,
    lifts_open: null,
    lifts_total: null,
    conditions: "powder,fresh||Expect clear skies today.",
    source: "snotel",
    updated_at: AT,
    swe_in: 9.5,
    pct_of_normal: 118,
    trend_7d: "rising",
    outlook: "more_snow",
    auto_cond_rating: "great",
    snowing_now: false,
    ...over,
  };
}

function resort(over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: "r1",
    name: "Alta Ski Area",
    slug: "alta",
    state: "UT",
    country: "US",
    region: "Wasatch Range",
    lat: 40.5884,
    lng: -111.6386,
    website_url: "https://www.alta.com",
    cam_page_url: null,
    cond_rating: "great",
    snotel_station_id: "366:UT:SNTL",
    x_url: null,
    facebook_url: null,
    instagram_url: null,
    is_active: true,
    created_at: "2025-01-01T00:00:00Z",
    runs_total: 119,
    lifts_total: 5,
    skiable_acres: 2614,
    vertical_ft: 2538,
    annual_snowfall_in: 543,
    longest_run_mi: 3.5,
    passes: ["ikon", "mountain-collective"],
    wikidata_id: "Q2840279",
    snow_report: snow(),
    cams: [cam()],
    ...over,
  };
}

const OPENING: ResortOpening = {
  id: "o1",
  resort_id: "r1",
  season: "2026-27",
  projected_open: null,
  confirmed_open: "2026-11-20",
  closing_date: null,
  source_url: "https://www.alta.com",
  notes: null,
  updated_at: AT,
};

const EXTRAS = {
  elevation: { baseFt: 8530, summitFt: 11068 },
  opening: OPENING,
  normals: { peakMedianDepthIn: 98, peakDayOfWaterYear: 180 },
  station: { name: "Alta", elevationFt: 8730 },
};

const LEAK = /\{|\}|\bnull\b|\bundefined\b|\bNaN\b|\[object/;

test("a fully described resort gets every identity question plus the operational ones, no template leaks", () => {
  const faq = buildResortFaqPage(resort(), NOW, EXTRAS);
  const questions = faq.map((f) => f.question);
  assert.deepEqual(questions.slice(0, 7), [
    "Where is Alta Ski Area?",
    "How high is Alta Ski Area?",
    "How big is Alta Ski Area?",
    "When does Alta Ski Area open for the 2026–27 season?",
    "How much snow does Alta Ski Area get in a typical season?",
    "Which ski pass covers Alta Ski Area?",
    "What is the base depth at Alta Ski Area today?",
  ]);
  assert.ok(faq.length >= 5 && faq.length <= MAX_FAQ_ITEMS, `got ${faq.length}`);
  for (const item of faq) {
    assert.ok(item.question.length > 0 && item.answer.length > 0);
    assert.doesNotMatch(item.question, LEAK, item.question);
    assert.doesNotMatch(item.answer, LEAK, item.answer);
  }
  const by = Object.fromEntries(faq.map((f) => [f.question, f.answer]));
  assert.equal(by["Where is Alta Ski Area?"], "Alta Ski Area is a ski resort in the Wasatch Range, Utah. Coordinates: 40.59° N, 111.64° W.");
  assert.equal(by["How high is Alta Ski Area?"], "Alta Ski Area runs from a base at 8,530 ft to a summit at 11,068 ft, a vertical drop of 2,538 ft.");
  assert.equal(
    by["How big is Alta Ski Area?"],
    "Alta Ski Area has 2,614 acres of skiable terrain, 119 named runs and 5 lifts, as published by the resort. The longest run is 3.5 mi.",
  );
  assert.equal(
    by["When does Alta Ski Area open for the 2026–27 season?"],
    "Alta Ski Area opened for the 2026–27 season on Friday, November 20, 2026, a date the resort announced.",
  );
  assert.match(by["How much snow does Alta Ski Area get in a typical season?"], /average of 543 in of snowfall a season \(resort-published figure\)/);
  assert.match(by["How much snow does Alta Ski Area get in a typical season?"], /Alta NRCS station \(8,730 ft\), the 1991–2020 median snow depth peaks at 98 inches around Mar 29/);
  assert.match(by["Which ski pass covers Alta Ski Area?"], /^Alta Ski Area is on the Ikon Pass and Mountain Collective passes/);
  assert.equal(
    by["What is the base depth at Alta Ski Area today?"],
    "As of 5:00 a.m. MT Dec 20, the latest daily reading from the SNOTEL sensor at the Alta station (8,730 ft) shows 42 inches of snow depth for Alta Ski Area. 6 inches of new snow fell in the last 24 hours. Snow water equivalent is 118% of the station's 1991–2020 median for today's date.",
  );
  // The operational questions from lib/resort-copy.ts follow, minus the
  // superseded "right now" one.
  assert.ok(questions.includes("Does Alta Ski Area have live webcams?"));
  assert.ok(questions.includes("Where does Alta Ski Area's snow data come from?"));
  // The rating user reports can move is the conditions rating, by its name everywhere else on the page.
  assert.match(by["Where does Alta Ski Area's snow data come from?"], /they can move the conditions rating by one tier — they never change the depth number\./);
  for (const item of faq) assert.doesNotMatch(item.answer, /\bcondition rating\b/, item.question);
  assert.ok(!questions.some((q) => /have right now\?$/.test(q)));
});

// audit #4: "As of" is PeakCam's last check of the station. The reading is the
// station's once-a-day value; the answer names its day when the report carries one.
test("the base-depth answer names the station reading's own day when it is known and never says the sensor measured at the sync time", () => {
  const Q = "What is the base depth at Alta Ski Area today?";
  const known = Object.fromEntries(buildResortFaqPage(resort({ snow_report: snow({ observed_date: "2026-12-19" }) }), NOW, EXTRAS).map((f) => [f.question, f.answer]));
  assert.equal(
    known[Q],
    "As of 5:00 a.m. MT Dec 20, the latest daily reading from the SNOTEL sensor at the Alta station (8,730 ft) shows 42 inches of snow depth for Alta Ski Area. The reading is for Dec 19. 6 inches of new snow fell in the last 24 hours. Snow water equivalent is 118% of the station's 1991–2020 median for today's date.",
  );
  const unknown = Object.fromEntries(buildResortFaqPage(resort(), NOW, EXTRAS).map((f) => [f.question, f.answer]));
  assert.doesNotMatch(unknown[Q], /The reading is for/);
  const noStationName = Object.fromEntries(buildResortFaqPage(resort({ snow_report: snow({ observed_date: "2026-12-19" }) }), NOW, { ...EXTRAS, station: null }).map((f) => [f.question, f.answer]));
  assert.match(noStationName[Q], /^As of 5:00 a\.m\. MT Dec 20, the latest daily reading from the SNOTEL sensor shows 42 inches of snow depth for Alta Ski Area\. The reading is for Dec 19\./);
  for (const answer of [known[Q], unknown[Q], noStationName[Q]]) assert.doesNotMatch(answer, /measures/);
  // A model row has no reading day to name, even with a stray one on the report.
  const model = Object.fromEntries(buildResortFaqPage(resort({ snotel_station_id: null, snow_report: snow({ source: "open_meteo", pct_of_normal: null, swe_in: null, observed_date: "2026-12-19" }) }), NOW, { ...EXTRAS, station: null, normals: null }).map((f) => [f.question, f.answer]));
  assert.doesNotMatch(model[Q], /The reading is for|daily reading/);
});

test("missing data drops a question instead of emitting a placeholder", () => {
  const bare = resort({
    runs_total: null,
    lifts_total: null,
    skiable_acres: null,
    vertical_ft: null,
    annual_snowfall_in: null,
    longest_run_mi: null,
    passes: [],
    snow_report: snow({ base_depth: null }),
  });
  const faq = buildResortFaqPage(bare, NOW, { elevation: { baseFt: null, summitFt: null }, opening: null, normals: null, station: null });
  const questions = faq.map((f) => f.question);
  assert.deepEqual(
    questions.filter((q) => /^(How high|How big|When does|How much snow does .* typical|Which ski pass|What is the base depth)/.test(q)),
    [],
  );
  assert.ok(questions.includes("Where is Alta Ski Area?"));
  for (const item of faq) assert.doesNotMatch(item.answer, LEAK, item.answer);
  // Still a usable block: location, webcams, conditions, provenance.
  assert.ok(faq.length >= 3, `got ${faq.length}`);
});

test("partial profiles answer with what exists: summit only, projected opening, model-estimated base", () => {
  const partial = resort({
    runs_total: null,
    lifts_total: 12,
    skiable_acres: null,
    vertical_ft: null,
    annual_snowfall_in: null,
    longest_run_mi: null,
    snotel_station_id: null,
    passes: ["indy"],
    snow_report: snow({ source: "open_meteo", pct_of_normal: null, swe_in: null }),
  });
  const faq = buildResortFaqPage(partial, NOW, {
    elevation: { baseFt: null, summitFt: 11068 },
    opening: { ...OPENING, confirmed_open: null, projected_open: "2026-12-28" },
    normals: null,
    station: null,
  });
  const by = Object.fromEntries(faq.map((f) => [f.question, f.answer]));
  assert.equal(by["How high is Alta Ski Area?"], "Alta Ski Area's summit is at 11,068 ft.");
  assert.equal(by["How big is Alta Ski Area?"], "Alta Ski Area has 12 lifts, as published by the resort.");
  assert.match(by["When does Alta Ski Area open for the 2026–27 season?"], /^Alta Ski Area is projected to open for the 2026–27 season around Monday, December 28, 2026\. That is a projection/);
  assert.match(by["Which ski pass covers Alta Ski Area?"], /^Alta Ski Area is on the Indy Pass, per the pass's published resort lists/);
  assert.equal(
    by["What is the base depth at Alta Ski Area today?"],
    // A weather model does not measure snow that "fell"; only the station answer says so.
    "As of 5:00 a.m. MT Dec 20, the latest weather-model estimate for Alta Ski Area puts snow depth at 42 inches. The same report has 6 inches of new snow in the last 24 hours.",
  );
  assert.doesNotMatch(by["What is the base depth at Alta Ski Area today?"], /fell|measure|sensor/i);
  assert.ok(!("How much snow does Alta Ski Area get in a typical season?" in by));
});

// audit #10: a season the lift feed opened (resort_openings.feed_open) reads OPEN on the chip; the FAQ, which is
// also the FAQPage JSON-LD, said "was projected to open ... PeakCam does not report it as open" on the same page.
test("a season the lift feed opened is answered as opened, never as a projection PeakCam does not report as open", () => {
  const ask = (opening: ResortOpening) => Object.fromEntries(buildResortFaqPage(resort(), NOW, { opening }).map((f) => [f.question, f.answer]))["When does Alta Ski Area open for the 2026–27 season?"];

  // Aspen Mountain's production shape on 2026-12-08: projected Nov 26, nothing confirmed, feed_open Nov 26.
  const feedOpened = ask({ ...OPENING, confirmed_open: null, projected_open: "2026-11-26", feed_open: "2026-11-26" });
  assert.equal(
    feedOpened,
    "Alta Ski Area opened for the 2026–27 season on Thursday, November 26, 2026, the first day its lift-status feed showed lifts running; the resort's own announcement is not on file with PeakCam.",
  );
  assert.doesNotMatch(feedOpened, /projected|does not report it as open/);

  // A row with nothing but the feed day used to have no answer at all.
  assert.match(ask({ ...OPENING, confirmed_open: null, projected_open: null, feed_open: "2026-12-05" }), /^Alta Ski Area opened for the 2026–27 season on Saturday, December 5, 2026, the first day its lift-status feed showed lifts running;/);

  // The feed ran lifts before the date the resort had announced: both are said.
  assert.equal(
    ask({ ...OPENING, confirmed_open: "2026-11-27", projected_open: null, feed_open: "2026-11-25" }),
    "Alta Ski Area opened for the 2026–27 season on Wednesday, November 25, 2026, the first day its lift-status feed showed lifts running; the resort had announced Friday, November 27, 2026.",
  );

  // A confirmed date on or before the feed day keeps the announced-date answer, and so does a row without a feed day.
  assert.match(ask({ ...OPENING, confirmed_open: "2026-11-20", feed_open: "2026-11-20" }), /^Alta Ski Area opened for the 2026–27 season on Friday, November 20, 2026, a date the resort announced\./);
  assert.match(ask({ ...OPENING, confirmed_open: "2026-11-20" }), /a date the resort announced\./);
  assert.match(ask({ ...OPENING, confirmed_open: null, projected_open: "2026-11-26" }), /was projected to open for the 2026–27 season around Thursday, November 26, 2026; the resort has not published a confirmed date, so PeakCam does not report it as open\./);
});

// review r4-2: the FAQ decided "has it opened" on US Pacific's day while the status chip on the same page uses
// the resort's own. East of Pacific the two disagree for up to three hours after local midnight; in Alaska
// they disagree for the last hour of the local day.
test("the opening answer is decided on the resort's own calendar day, the day its status chip uses", () => {
  const answer = (r: ResortWithData, opening: ResortOpening, now: Date) =>
    Object.fromEntries(buildResortFaqPage(r, now, { opening }).map((f) => [f.question, f.answer]))[`When does ${r.name} open for the 2026–27 season?`];

  // Killington at 01:00 EST on Dec 10 (22:00 PST on Dec 9): a projection for Dec 9 has passed there.
  const killington = resort({ name: "Killington", slug: "killington", state: "VT", region: "Green Mountains", lat: 43.6, lng: -72.8 });
  const lateEvening = new Date("2026-12-10T06:00:00Z");
  assert.equal(
    answer(killington, { ...OPENING, confirmed_open: null, projected_open: "2026-12-09" }, lateEvening),
    "Killington was projected to open for the 2026–27 season around Wednesday, December 9, 2026; the resort has not published a confirmed date, so PeakCam does not report it as open.",
  );
  // The same instant, confirmed for Dec 10: it is opening day in Vermont.
  assert.match(answer(killington, { ...OPENING, confirmed_open: "2026-12-10" }, lateEvening), /^Killington opened for the 2026–27 season on Thursday, December 10, 2026, a date the resort announced\./);
  // And a lift-feed opening recorded for Dec 10 counts from that local day, not from Pacific's.
  assert.match(answer(killington, { ...OPENING, confirmed_open: null, projected_open: "2026-12-12", feed_open: "2026-12-10" }, lateEvening), /^Killington opened for the 2026–27 season on Thursday, December 10, 2026, the first day its lift-status feed showed lifts running;/);

  // Alyeska at 23:30 AKST on Nov 27 (00:30 PST on Nov 28), confirmed for Nov 28: not yet, there.
  const alyeska = resort({ name: "Alyeska", slug: "alyeska", state: "AK", region: "Chugach", lat: 60.97, lng: -149.1 });
  assert.equal(
    answer(alyeska, { ...OPENING, confirmed_open: "2026-11-28" }, new Date("2026-11-28T08:30:00Z")),
    "Alyeska has announced it will open for the 2026–27 season on Saturday, November 28, 2026.",
  );

  // A Pacific-zone resort, and Alta at the fixture's daytime instant, read exactly as before.
  const mammoth = resort({ name: "Mammoth", slug: "mammoth", state: "CA", region: "Eastern Sierra", lat: 37.63, lng: -119.03 });
  assert.match(answer(mammoth, { ...OPENING, confirmed_open: null, projected_open: "2026-12-09" }, lateEvening), /^Mammoth is projected to open for the 2026–27 season around Wednesday, December 9, 2026\./);
});

test("a Southern-hemisphere row with only a closing date asks about the season, not an opening", () => {
  const andes = resort({ name: "Portillo", slug: "ski-portillo", state: "Chile", country: "CL", region: "Central Andes", lat: -32.8, lng: -70.1, snotel_station_id: null, snow_report: null, passes: [] });
  const faq = buildResortFaqPage(andes, new Date("2026-10-18T12:00:00Z"), {
    elevation: { baseFt: 9350, summitFt: 10860 },
    opening: { ...OPENING, season: "2026", confirmed_open: null, closing_date: "2026-09-27" },
  });
  const by = Object.fromEntries(faq.map((f) => [f.question, f.answer]));
  assert.equal(by["When is the 2026 season at Portillo?"], "Portillo's 2026 season closed on Sunday, September 27, 2026. The next season's dates are listed once the resort announces them.");
  assert.equal(by["Where is Portillo?"], "Portillo is a ski resort in the Central Andes, Chile. Coordinates: 32.80° S, 70.10° W.");
  assert.ok(!("What is the base depth at Portillo today?" in by));
});

test("faqPageLd mirrors the list exactly and is null for an empty list", () => {
  const faq = buildResortFaqPage(resort(), NOW, EXTRAS);
  const ld = faqPageLd(faq) as { "@type": string; mainEntity: Array<{ name: string; acceptedAnswer: { text: string } }> };
  assert.equal(ld["@type"], "FAQPage");
  assert.equal(ld.mainEntity.length, faq.length);
  assert.equal(ld.mainEntity[0].name, faq[0].question);
  assert.equal(ld.mainEntity[0].acceptedAnswer.text, faq[0].answer);
  assert.equal(faqPageLd([]), null);
});

test("waterYearDayLabel counts from Oct 1", () => {
  assert.equal(waterYearDayLabel(1), "Oct 1");
  assert.equal(waterYearDayLabel(93), "Jan 1");
  assert.equal(waterYearDayLabel(180), "Mar 29");
});

// ── Task 1b: model zero, station/model vs resort base, provenance ──

test("raw model 0 drops the base-depth FAQ regardless of station id or season, while station 0 is kept", () => {
  const Q = "What is the base depth at Alta Ski Area today?";
  for (const snotel_station_id of [null, "366:UT:SNTL"]) {
    const modelZero = resort({
      snotel_station_id,
      snow_report: snow({ source: "open_meteo", base_depth: 0, new_snow_24h: 0, pct_of_normal: null, swe_in: null }),
    });
    for (const now of [NOW, new Date("2026-07-15T12:00:00Z")]) {
      const faq = buildResortFaqPage(modelZero, now, EXTRAS);
      assert.equal(faq.find((f) => f.question === Q), undefined, `station=${snotel_station_id} now=${now.toISOString()}`);
      assert.equal(faq.find((f) => /have right now\?$/.test(f.question)), undefined);
    }
  }

  const stationZero = resort({
    snow_report: snow({ source: "snotel", base_depth: 0, new_snow_24h: 0, pct_of_normal: null, swe_in: null, observed_date: "2026-12-19" }),
  });
  const by = Object.fromEntries(buildResortFaqPage(stationZero, NOW, EXTRAS).map((f) => [f.question, f.answer]));
  assert.equal(
    by[Q],
    "As of 5:00 a.m. MT Dec 20, the latest daily reading from the SNOTEL sensor at the Alta station (8,730 ft) shows 0 inches of snow depth for Alta Ski Area. The reading is for Dec 19.",
  );
  assert.doesNotMatch(by[Q], /measures|not the resort's reported base/);
});

test("orphan snotel row without a station id never claims sensor, fell, or a reading date; pipeline uses concise source attribution", () => {
  const Q = "What is the base depth at Alta Ski Area today?";
  const orphan = resort({
    snotel_station_id: null,
    snow_report: snow({ source: "snotel", base_depth: 30, new_snow_24h: 3, pct_of_normal: null, swe_in: null, observed_date: "2026-12-19" }),
  });
  const orphanAnswer = Object.fromEntries(buildResortFaqPage(orphan, NOW, { ...EXTRAS, station: null }).map((f) => [f.question, f.answer]))[Q];
  assert.doesNotMatch(orphanAnswer, /SNOTEL sensor|fell|Dec 19|measures/i);
  assert.match(orphanAnswer, /snow depth at 30 inches \(SNOTEL, no assigned station\)/);

  const blend = resort({
    snotel_station_id: null,
    snow_report: snow({ source: "pipeline", base_depth: 30, new_snow_24h: 3, pct_of_normal: null, swe_in: null }),
  });
  const blendAnswer = Object.fromEntries(buildResortFaqPage(blend, NOW, { ...EXTRAS, station: null }).map((f) => [f.question, f.answer]))[Q];
  assert.match(blendAnswer, /PeakCam blend for Alta Ski Area puts snow depth at 30 inches\./);
  assert.doesNotMatch(blendAnswer, /not a resort-reported base/);
});

test("an open-by verified day is answered as open by that day, never as the first day", () => {
  const ask = (opening: ResortOpening) => Object.fromEntries(buildResortFaqPage(resort(), NOW, { opening }).map((f) => [f.question, f.answer]))["When does Alta Ski Area open for the 2026–27 season?"];
  const answer = ask({ ...OPENING, confirmed_open: "2026-11-07", verified_open: "2026-11-21", verified_open_basis: "open_by", verified_open_source: "backfill" } as ResortOpening);
  assert.equal(answer, "Alta Ski Area is open for the 2026–27 season: public skiing was verified by Saturday, November 21, 2026. The first day of the season is not confirmed.");
});
