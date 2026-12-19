import { test } from "node:test";
import assert from "node:assert/strict";
import type { SeasonPublic } from "@/lib/public-api/schema";
import { redactQuestion, seasonSentence } from "./answer";

// audit #10: the fallback sentence for "is X open" (used when a tool result
// carries no conditions envelope) said "since its confirmed opening on" for
// every open season with a date, including a projection the lift feed opened.

const NOW = new Date("2026-12-08T18:00:00Z");
const RESORT = { name: "Aspen Mountain" };

function season(over: Partial<SeasonPublic> = {}): SeasonPublic {
  return { status: "open", openDate: "2026-11-26", openDateKind: "projected", closingDate: null, seasonLabel: "2026-27", hemisphere: "north", asOf: "2026-12-08", source: "resort_openings", sourceUrl: null, ...over };
}

test("an open season names what opened it: a confirmed date, the lift feed's first lift day, or today's feed", () => {
  assert.equal(
    seasonSentence(RESORT, season({ openDateKind: "confirmed", statusBasis: "confirmed_date", openedOn: "2026-11-26", operatingStatus: "OPEN" }), NOW),
    "As of Dec 8, Aspen Mountain is open for the 2026-27 season since its confirmed opening on Nov 26.",
  );
  assert.equal(
    seasonSentence(RESORT, season({ statusBasis: "feed_open", openedOn: "2026-11-26", operatingStatus: "OPEN" }), NOW),
    "As of Dec 8, Aspen Mountain is open for the 2026-27 season since Nov 26, the first day its lift feed showed lifts running.",
  );
  assert.equal(
    seasonSentence(RESORT, season({ openDate: null, openDateKind: null, seasonLabel: null, statusBasis: "operator_feed", openedOn: null, operatingStatus: "OPEN" }), NOW),
    "As of Dec 8, Aspen Mountain is open for the season per the operator's lift feed.",
  );
  // A projected date is never called a confirmed opening, with or without the new fields.
  assert.doesNotMatch(seasonSentence(RESORT, season({ statusBasis: "feed_open", openedOn: "2026-11-26" }), NOW), /confirmed/);
  assert.equal(seasonSentence(RESORT, season(), NOW), "As of Dec 8, Aspen Mountain is open for the 2026-27 season.");
  // A document from before the fields existed, with a confirmed date, reads as it did.
  assert.equal(seasonSentence(RESORT, season({ openDateKind: "confirmed" }), NOW), "As of Dec 8, Aspen Mountain is open for the 2026-27 season since its confirmed opening on Nov 26.");
});

test("a season that is not open keeps its wording: a date ahead, a projection that passed, nothing on file", () => {
  assert.equal(
    seasonSentence(RESORT, season({ status: "closed", openDate: "2026-12-18", openDateKind: "confirmed" }), NOW),
    "As of Dec 8, Aspen Mountain has not opened yet for the 2026-27 season; confirmed opening Dec 18.",
  );
  assert.equal(
    seasonSentence(RESORT, season({ status: "unknown", projectionPassed: true }), NOW),
    "As of Dec 8, Aspen Mountain has no confirmed status for the 2026-27 season; projected opening date Nov 26 has passed without confirmation (third-party estimate).",
  );
  assert.equal(seasonSentence(RESORT, season({ status: "unknown", openDate: null, openDateKind: null }), NOW), "As of Dec 8, PeakCam has no opening date on file for Aspen Mountain's 2026-27 season.");
});

// review r4-1: the sentence dated itself and compared the dates on US Pacific's day, while the season object it
// reads was evaluated on the resort's own day (`season.asOf`); it ignored `projectionPassed`, and it called a
// resort "open" on a day its lift feed says it is closed.
test("the season sentence is dated by the day the season was evaluated on, not by US Pacific", () => {
  // Killington at 01:00 EST on Dec 10 (22:00 PST on Dec 9), confirmed to open Dec 10: open, as of Dec 10.
  const lateEvening = new Date("2026-12-10T06:00:00Z");
  assert.equal(
    seasonSentence({ name: "Killington" }, season({ asOf: "2026-12-10", openDate: "2026-12-10", openDateKind: "confirmed", statusBasis: "confirmed_date", openedOn: "2026-12-10", operatingStatus: "OPEN" }), lateEvening),
    "As of Dec 10, Killington is open for the 2026-27 season since its confirmed opening on Dec 10.",
  );
  // The same instant with only a projection for Dec 9 on file: it has passed at the resort, whatever Pacific says.
  assert.equal(
    seasonSentence({ name: "Killington" }, season({ status: "unknown", asOf: "2026-12-10", openDate: "2026-12-09", projectionPassed: true, statusBasis: "projected_date", operatingStatus: "UNKNOWN" }), lateEvening),
    "As of Dec 10, Killington has no confirmed status for the 2026-27 season; projected opening date Dec 9 has passed without confirmation (third-party estimate).",
  );
  // Alyeska at 23:30 AKST on Nov 27 (00:30 PST on Nov 28), confirmed for Nov 28: still a day away there.
  assert.equal(
    seasonSentence({ name: "Alyeska" }, season({ status: "closed", asOf: "2026-11-27", openDate: "2026-11-28", openDateKind: "confirmed", statusBasis: "confirmed_date", operatingStatus: "PRE_SEASON" }), new Date("2026-11-28T08:30:00Z")),
    "As of Nov 27, Alyeska has not opened yet for the 2026-27 season; confirmed opening Nov 28.",
  );
  // A closing date is judged on that day too: Portillo's Oct 11 closing has passed at the resort on Oct 12.
  assert.equal(
    seasonSentence({ name: "Ski Portillo" }, season({ status: "closed", asOf: "2026-10-12", openDate: null, openDateKind: null, closingDate: "2026-10-11", seasonLabel: "2026", hemisphere: "south" }), new Date("2026-10-12T05:00:00Z")),
    "As of Oct 12, Ski Portillo closed its 2026 season on Oct 11.",
  );
});

test("projectionPassed decides the passed-projection wording even where the dates alone would not", () => {
  // The flag is the serializer's verdict; the sentence does not second-guess it from the clock.
  const passed = seasonSentence(RESORT, season({ status: "unknown", openDate: "2026-12-08", projectionPassed: true }), NOW);
  assert.match(passed, /projected opening date Dec 8 has passed without confirmation \(third-party estimate\)\.$/);
  // Without the flag (a document from before it existed) the dates decide, on the season's own day.
  assert.match(seasonSentence(RESORT, season({ status: "unknown", openDate: "2026-12-20" }), NOW), /; projected opening Dec 20 \(third-party estimate\)\.$/);
  assert.match(seasonSentence(RESORT, season({ status: "unknown", openDate: "2026-12-01" }), NOW), /projected opening date Dec 1 has passed without confirmation/);
});

test("a resort inside its season whose lift feed says closed today is not called open", () => {
  const closedToday = seasonSentence({ name: "China Peak" }, season({ openDate: "2026-11-21", openDateKind: "confirmed", statusBasis: "confirmed_date", openedOn: "2026-11-21", operatingStatus: "CLOSED_TODAY" }), NOW);
  assert.equal(closedToday, "As of Dec 8, China Peak is closed today per the operator's lift feed; its 2026-27 season has been under way since its confirmed opening on Nov 21.");
  assert.doesNotMatch(closedToday, /is open/);
  // A season the lift feed opened, closed today.
  assert.equal(
    seasonSentence({ name: "China Peak" }, season({ statusBasis: "feed_open", openedOn: "2026-11-26", operatingStatus: "CLOSED_TODAY", closingDate: "2027-04-11" }), NOW),
    "As of Dec 8, China Peak is closed today per the operator's lift feed; its 2026-27 season has been under way since Nov 26, the first day its lift feed showed lifts running, closing Apr 11.",
  );
  // No start on file to name (a Southern season known only by its closing date).
  assert.equal(
    seasonSentence({ name: "Ski Portillo" }, season({ openDate: null, openDateKind: null, closingDate: "2026-10-11", seasonLabel: "2026", hemisphere: "south", asOf: "2026-08-20", statusBasis: "closing_date", operatingStatus: "CLOSED_TODAY" }), new Date("2026-08-20T18:00:00Z")),
    "As of Aug 20, Ski Portillo is closed today per the operator's lift feed; its 2026 season is under way, closing Oct 11.",
  );
  // Every other operating status leaves the open sentence exactly as it was.
  for (const operatingStatus of ["OPEN", "UNKNOWN", undefined] as const) {
    assert.equal(
      seasonSentence(RESORT, season({ openDateKind: "confirmed", statusBasis: "confirmed_date", openedOn: "2026-11-26", operatingStatus }), NOW),
      "As of Dec 8, Aspen Mountain is open for the 2026-27 season since its confirmed opening on Nov 26.",
    );
  }
});

test("normalize before redaction and deduplication", () => {
  assert.equal(redactQuestion("  mail\t\nme   j＠example.com  or １２３４５６７ "), "mail me [email] or [number]");
});
