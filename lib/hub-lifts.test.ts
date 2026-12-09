import { test } from "node:test";
import assert from "node:assert/strict";
import type { OperatorStatusRow } from "./types";
import { buildHubLiftsIndex, hasOpenLifts, hubDisplayRating, hubLiftsFromRow, liftsCellLabel, liftsCellText, liftsFootnote, liftsMobileText, opensToday } from "./hub-lifts";
import { deriveStatus, operatorReportFromRow } from "./conditions-contract";
import type { ResortOpening } from "./openings";

const NOW = new Date("2026-11-20T18:00:00Z");

function row(over: Partial<OperatorStatusRow> = {}): OperatorStatusRow {
  return {
    resort_id: "r1", id: "o1", source: "liftie", source_id: "breck",
    observed_at: "2026-11-20T17:00:00Z", fetched_at: "2026-11-20T17:05:00Z",
    lifts_open: 8, lifts_hold: 0, lifts_scheduled: 0, lifts_closed: 27, lifts_total: 35,
    trails_open: null, trails_total: null, base_depth_in: null, surface: null, opening_date: null, source_url: null, verified: false,
    ...over,
  };
}

test("a current feed with counts gives the lift count, dated by the feed", () => {
  assert.deepEqual(hubLiftsFromRow(row(), NOW), { state: "operated", open: 8, total: 35, scheduled: null, observedAt: "2026-11-20T17:00:00.000Z", current: true, carried: false });
  // Earlier the same local day (over 3 h old) still counts: the contract's freshness rule, not a second threshold.
  assert.equal(hubLiftsFromRow(row({ observed_at: "2026-11-20T15:30:00Z" }), NOW)?.open, 8);
  // …but a reading from before first chair (07:30 Mountain) that says "open" is the day's plan, not lifts turning.
  const early = hubLiftsFromRow(row({ observed_at: "2026-11-20T14:30:00Z" }), new Date("2026-11-20T14:40:00Z"), "America/Denver")!;
  assert.deepEqual([early.state, early.open, early.scheduled], ["scheduled", 0, 8]);
  assert.equal(hasOpenLifts(early), false);
  assert.equal(opensToday(early), true);
  assert.equal(liftsMobileText(early), "8 lifts set to run today");
  assert.doesNotMatch(liftsCellLabel(early, "Breckenridge"), /lifts open/);
});

test("a stale feed, a missing row and a row without counts show nothing", () => {
  assert.equal(hubLiftsFromRow(row({ observed_at: "2026-11-19T11:00:00Z" }), NOW), null); // 31 h
  assert.equal(hubLiftsFromRow(null, NOW), null);
  assert.equal(hubLiftsFromRow(row({ lifts_open: null }), NOW), null);
  assert.equal(hubLiftsFromRow(row({ lifts_total: 0 }), NOW), null);
  assert.equal(hubLiftsFromRow(row({ observed_at: "not a date" }), NOW), null);
});

test("zero open lifts is a dash, not a number, and carries no Open chip", () => {
  const closed = hubLiftsFromRow(row({ lifts_open: 0, lifts_closed: 35 }), NOW);
  assert.equal(closed, null); // 10:00 Mountain, 0 open and none scheduled: the feed says closed, the table says nothing
  assert.equal(hasOpenLifts(closed), false);
  assert.equal(liftsCellText(closed), null);
  assert.equal(liftsCellText(null), null);
  assert.equal(liftsCellText(hubLiftsFromRow(row(), NOW)), "8 of 35");
});

test("the index keeps only resorts with a current count and tolerates a missing index", () => {
  const index = buildHubLiftsIndex({ r1: row(), r2: row({ resort_id: "r2", observed_at: "2026-11-18T00:00:00Z" }) }, NOW);
  assert.deepEqual(Object.keys(index), ["r1"]);
  assert.deepEqual(buildHubLiftsIndex(null, NOW), {});
});

test("the note is dated by the newest feed reading shown and never says confirmed open", () => {
  const a = hubLiftsFromRow(row(), NOW)!;
  const b = hubLiftsFromRow(row({ observed_at: "2026-11-20T17:30:00Z", lifts_open: 4, lifts_total: 21 }), NOW)!;
  const zero = hubLiftsFromRow(row({ lifts_open: 0, observed_at: "2026-11-20T17:55:00Z" }), NOW);
  const note = liftsFootnote([a, null, b, zero])!;
  assert.match(note, /the newest of them at 10:30 a\.m\. MT Nov 20/);
  assert.match(note, /open per that feed/);
  assert.doesNotMatch(note, /confirmed open/);
  assert.equal(liftsFootnote([zero, null, undefined]), null);
  assert.equal(liftsCellLabel(a, "Breckenridge"), "Breckenridge: 8 of 35 lifts open per the operator's feed, read at 10:00 a.m. MT Nov 20");
});

test("a report without a base depth shows no rating", () => {
  assert.equal(hubDisplayRating("poor", null), null);
  assert.equal(hubDisplayRating("poor", undefined), null);
  assert.equal(hubDisplayRating("poor", 0), "poor");
  assert.equal(hubDisplayRating("great", 40), "great");
  assert.equal(hubDisplayRating(null, 12), null);
});

// ── Day rules (lib/operator-day.ts) through the hub helpers ──

const reading = (observed_at: string, lifts_open: number, lifts_scheduled: number, lifts_total: number) => ({ observed_at, lifts_open, lifts_scheduled, lifts_total });
// Vail, 2026-11-20 (Mountain = UTC−7): 2 open through 15:05, then 0 open / 4 scheduled at 15:35.
const VAIL_RECENT = [reading("2026-11-20T22:35:00Z", 0, 4, 34), reading("2026-11-20T22:05:00Z", 2, 0, 34), reading("2026-11-20T16:56:00Z", 2, 0, 34)];
const vailRow = () => row({ observed_at: "2026-11-20T22:35:00Z", lifts_open: 0, lifts_scheduled: 4, lifts_closed: 30, lifts_total: 34, recent: VAIL_RECENT });

test("evening after the last chair: the chip and the day's last open count stay", () => {
  const evening = new Date("2026-11-21T00:00:00Z"); // 17:00 Mountain
  const lifts = hubLiftsFromRow(vailRow(), evening, "America/Denver")!;
  assert.deepEqual(lifts, { state: "operated", open: 2, total: 34, scheduled: null, observedAt: "2026-11-20T22:05:00.000Z", current: false, carried: false });
  assert.equal(hasOpenLifts(lifts), true);
  assert.equal(liftsCellText(lifts), "2 of 34");
  assert.match(liftsCellLabel(lifts, "Vail"), /read at 3:05 p\.m\. MT Nov 20; the feed has shown none open since/);
});

test("before the first chair with lifts scheduled: 'Opens today', not 'Open'", () => {
  const morning = new Date("2026-11-20T13:30:00Z"); // 06:30 Mountain
  const lifts = hubLiftsFromRow(row({ observed_at: "2026-11-20T13:05:00Z", lifts_open: 0, lifts_scheduled: 5, lifts_total: 27 }), morning, "America/Denver")!;
  assert.equal(lifts.state, "scheduled");
  assert.equal(hasOpenLifts(lifts), false);
  assert.equal(opensToday(lifts), true);
  assert.equal(liftsCellText(lifts), "5 set to run");
  assert.equal(liftsMobileText(lifts), "5 lifts set to run today");
  assert.match(liftsCellLabel(lifts, "Heavenly"), /5 lifts set to run today per the operator's feed, none confirmed turning yet/);
  assert.match(liftsFootnote([lifts])!, /"Opens today" means the feed lists lifts set to run today and none is confirmed turning yet/);
});

test("before the first chair on a feed with no scheduled state: nothing, and never 'closed'", () => {
  const morning = new Date("2026-11-20T13:30:00Z");
  assert.equal(hubLiftsFromRow(row({ observed_at: "2026-11-20T13:05:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_total: 21 }), morning, "America/Denver"), null);
});

test("between local midnight and the first reading the previous day's count is carried, dated by its own reading", () => {
  const night = new Date("2026-11-21T12:30:00Z"); // 05:30 Mountain, no reading yet on the 21st
  const lifts = hubLiftsFromRow(vailRow(), night, "America/Denver")!;
  assert.equal(lifts.carried, true);
  assert.equal(lifts.open, 2);
  assert.equal(hasOpenLifts(lifts), true);
  assert.match(liftsCellLabel(lifts, "Vail"), /read at 3:05 p\.m\. MT Nov 20, the last open reading before today's first chair/);
  assert.match(liftsFootnote([lifts])!, /the newest of them at 3:05 p\.m\. MT Nov 20/);
  // A 0/0 reading before first chair says nothing about today, so yesterday still carries…
  const withToday = row({ observed_at: "2026-11-21T13:05:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_total: 34, recent: [reading("2026-11-21T13:05:00Z", 0, 0, 34), ...VAIL_RECENT] });
  assert.equal(hubLiftsFromRow(withToday, new Date("2026-11-21T13:30:00Z"), "America/Denver")?.carried, true);
  // …until a reading after first chair decides the day.
  const afterChair = row({ observed_at: "2026-11-21T16:05:00Z", lifts_open: 0, lifts_scheduled: 0, lifts_total: 34, recent: [reading("2026-11-21T16:05:00Z", 0, 0, 34), reading("2026-11-21T13:05:00Z", 0, 0, 34), ...VAIL_RECENT] });
  assert.equal(hubLiftsFromRow(afterChair, new Date("2026-11-21T16:30:00Z"), "America/Denver"), null);
});

test("the index uses each resort's own zone", () => {
  // 13:00Z on the 21st: 05:00 Pacific. A Pacific resort that ran on the 20th and has no reading yet today is carried.
  const pacific = row({ resort_id: "p1", observed_at: "2026-11-20T22:35:00Z", lifts_open: 6, lifts_total: 19 });
  const index = buildHubLiftsIndex({ p1: pacific }, new Date("2026-11-21T13:00:00Z"), [{ id: "p1", state: "CA", country: "US", lng: -120 }]);
  assert.equal(index.p1?.carried, true);
  assert.equal(index.p1?.open, 6);
});

test("a feed that only lists lifts as scheduled is shown only for a resort whose confirmed opening has passed", () => {
  // Sun Valley, 2026-11-23: 17 of 17 "scheduled" every day before its opening.
  const standing = row({ resort_id: "sv", observed_at: "2026-11-20T16:35:00Z", lifts_open: 0, lifts_scheduled: 17, lifts_closed: 0, lifts_total: 17 });
  assert.equal(hubLiftsFromRow(standing, NOW, "America/Denver", false), null);
  assert.equal(hubLiftsFromRow(standing, NOW, "America/Denver", true)?.state, "scheduled");
  // A lift actually open is believed with or without a date on file.
  assert.equal(hubLiftsFromRow(row(), NOW, "America/Denver", false)?.state, "operated");

  const resorts = [{ id: "sv", state: "ID", country: "US", lat: 43.6877, lng: -114.351 }];
  assert.deepEqual(buildHubLiftsIndex({ sv: standing }, NOW, resorts, new Set()), {});
  assert.equal(buildHubLiftsIndex({ sv: standing }, NOW, resorts, new Set(["sv"])).sv.state, "scheduled");
  // No season set passed: the earlier behaviour.
  assert.equal(buildHubLiftsIndex({ sv: standing }, NOW, resorts).sv.state, "scheduled");
});

// audit #10: the "near-full lift count before opening day is not believed" rule lived only in deriveStatus, so a
// hub row could show an Open chip (Beaver Creek, 25 of 25 two days before its opening) while the resort page read
// pre-season. The hub helper now asks the same guard when it is given the opening row.
test("a near-full lift count before opening day shows no chip when the opening row is passed; a plausible early opening still does", () => {
  const opening = (over: Partial<ResortOpening>): ResortOpening => ({ id: "o", resort_id: "bc", season: "2026-27", projected_open: null, confirmed_open: null, closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z", ...over });
  // Beaver Creek, 2026-11-23 (Mountain = UTC−7): 24 then 25 of 25 "open" at 14:05 and 15:05, opening 2026-11-25.
  const glitch = row({ resort_id: "bc", observed_at: "2026-11-23T22:05:00Z", lifts_open: 25, lifts_scheduled: 0, lifts_closed: 0, lifts_total: 25, recent: [reading("2026-11-23T22:05:00Z", 25, 0, 25), reading("2026-11-23T21:05:00Z", 24, 0, 25)] });
  const at = new Date("2026-11-23T22:10:00Z");
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", false, opening({ projected_open: "2026-11-25" })), null);
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", false, opening({ confirmed_open: "2026-11-25" })), null);
  // Without the row the helper behaves as before (existing callers that pass only the boolean).
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", false)?.open, 25);
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", false, null)?.open, 25);
  // Once the season has started, a full count is just a good day.
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", true, opening({ confirmed_open: "2026-11-14" }))?.open, 25);
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", true, opening({ projected_open: "2026-11-25", feed_open: "2026-11-20" }))?.open, 25);
  // A projection that has already passed is not "ahead": the feed is believed.
  assert.equal(hubLiftsFromRow(glitch, at, "America/Denver", false, opening({ projected_open: "2026-11-20" }))?.open, 25);
  // A plausible early opening (Vail's 5 of 34) before the date still shows.
  const early = row({ resort_id: "vail", observed_at: "2026-11-23T17:05:00Z", lifts_open: 5, lifts_scheduled: 0, lifts_closed: 29, lifts_total: 34 });
  assert.deepEqual(hubLiftsFromRow(early, at, "America/Denver", false, opening({ resort_id: "vail", confirmed_open: "2026-11-25" }))?.open, 5);

  // The index applies it per resort from the openings map, and is unchanged without one.
  const resorts = [{ id: "bc", state: "CO", country: "US", lng: -106.5 }, { id: "vail", state: "CO", country: "US", lng: -106.4 }];
  const openings = new Map([["bc", opening({ projected_open: "2026-11-25" })], ["vail", opening({ resort_id: "vail", confirmed_open: "2026-11-25" })]]);
  assert.deepEqual(Object.keys(buildHubLiftsIndex({ bc: glitch, vail: early }, at, resorts, new Set(), openings)), ["vail"]);
  assert.deepEqual(Object.keys(buildHubLiftsIndex({ bc: glitch, vail: early }, at, resorts, new Set())).sort(), ["bc", "vail"]);
});

test("the hub guard and the resort page agree: whenever deriveStatus refuses a pre-season count, the hub shows no chip", () => {
  const opening: ResortOpening = { id: "o", resort_id: "bc", season: "2026-27", projected_open: "2026-11-25", confirmed_open: null, closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z" };
  const at = new Date("2026-11-23T22:10:00Z");
  for (const [open, total] of [[25, 25], [20, 25], [19, 25], [3, 25]] as const) {
    const r = row({ resort_id: "bc", observed_at: "2026-11-23T22:05:00Z", lifts_open: open, lifts_scheduled: 0, lifts_closed: total - open, lifts_total: total });
    const status = deriveStatus({ opening, hemisphere: "north", localDate: "2026-11-23", operator: operatorReportFromRow(r), now: at, timeZone: "America/Denver" });
    const chip = hubLiftsFromRow(r, at, "America/Denver", false, opening);
    assert.equal(hasOpenLifts(chip), status.status === "OPEN", `${open} of ${total}: hub chip ${chip ? "shown" : "hidden"}, page ${status.status}`);
  }
});
