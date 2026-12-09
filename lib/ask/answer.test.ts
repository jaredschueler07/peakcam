import { test } from "node:test";
import assert from "node:assert/strict";
import type { SeasonPublic } from "@/lib/public-api/schema";
import { seasonSentence } from "./answer";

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
