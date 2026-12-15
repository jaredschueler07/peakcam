// Migration 038 (verified public openings): the rules that keep a saved date,
// a projection, a town gondola or a passholder day from opening a resort, and
// the fixtures for the resorts that showed each problem in December 2026:
// Telluride (town gondola, Dec 5), Mt. Bachelor (passholder day Dec 12 before
// its public Dec 14), Whitewater and Revelstoke (confirmed Dec 4 and Dec 5,
// postponed), Blue Mountain (confirmed Dec 10, no lift feed) and Taos
// (announced Nov 26, verified Nov 27). Offline: no database, no email.
import { test } from "node:test";
import assert from "node:assert/strict";
import { detectVerifiedOpening, toVerifyReading, type VerifyReading, type VerifiedOpeningOpening } from "./feed-opening";
import { hasVerification, isDateUnverified, isOpeningToday, openingStatus, seasonStartDay, upcomingOpeningDay, type ResortOpening } from "./openings";
import { deriveSeasonState, deriveStatus, type OperatorReport } from "./conditions-contract";
import { verifiedOpeningMailVerdict, type FeedOpeningMailResort } from "./alerts/feed-opening-email";
import { parseLiftieResort } from "./operators/liftie";

// ── Clocks ───────────────────────────────────────────────────

const DENVER = "America/Denver"; // UTC−7 in December
const PACIFIC = "America/Los_Angeles"; // UTC−8
const at = (offsetHours: number) => (day: string, clock: string) => new Date(Date.parse(`${day}T${clock}:00Z`) + offsetHours * 3_600_000);
const mt = at(7);
const pt = at(8);

/** A reading whose per-lift map was classified (lib/lift-access.ts), as operator-sync builds it. */
const named = (when: Date, lifts: Record<string, string>): VerifyReading => {
  const values = Object.values(lifts);
  return toVerifyReading({
    observed_at: when.toISOString(),
    lifts_open: values.filter((s) => s === "open").length,
    lifts_scheduled: values.filter((s) => s === "scheduled").length,
    lifts_total: values.length,
    lifts,
  });
};
/** A reading with totals only (no lift names). */
const bare = (when: Date, open: number, total: number): VerifyReading => ({
  observedAt: when.toISOString(),
  liftsOpen: open,
  liftsScheduled: 0,
  liftsTotal: total,
});

const row = (over: Partial<VerifiedOpeningOpening> = {}): VerifiedOpeningOpening => ({
  season: "2026-27",
  projected_open: null,
  confirmed_open: null,
  closing_date: null,
  feed_open: null,
  verified_open: null,
  ...over,
});
const verify = (readings: VerifyReading[], now: Date, opening: VerifiedOpeningOpening | null, timeZone = DENVER) =>
  detectVerifiedOpening({ readings, now, opening, timeZone, hemisphere: "north" });

// ── Telluride: the free town gondola is not public skiing ───

const TELLURIDE_CLOSED = {
  "Free Gondola – Town to MV": "closed",
  "Village Express": "closed",
  "Lift 4": "closed",
  "Chondola": "closed",
  "Lift 9": "closed",
};
const tellurideDay = (day: string, open: string[]) =>
  ["07:00", "09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00"].map((clock, i) =>
    named(mt(day, clock), { ...TELLURIDE_CLOSED, ...(i === 0 ? {} : Object.fromEntries(open.map((n) => [n, "open"]))) }),
  );

test("Telluride, Dec 5: the free town gondola running all day is not an opening", () => {
  const readings = tellurideDay("2026-12-05", ["Free Gondola – Town to MV"]);
  assert.equal(readings[3].publicOpen, 0, "the gondola is left out of the public count");
  assert.equal(readings[3].liftsOpen, 1, "the feed's own count still says 1");
  for (const opening of [row({ projected_open: "2026-12-05" }), row({ confirmed_open: "2026-12-11" })]) {
    const v = verify(readings, mt("2026-12-05", "16:00"), opening);
    assert.equal(v.ok, false);
    if (!v.ok) assert.match(v.reason, /no public ski lift open/);
  }
});

test("Telluride, Dec 11: Village Express and Lift 4 running on the confirmed date verify the opening", () => {
  const readings = tellurideDay("2026-12-11", ["Free Gondola – Town to MV", "Village Express", "Lift 4"]);
  const v = verify(readings, mt("2026-12-11", "15:30"), row({ confirmed_open: "2026-12-11", feed_open: "2026-12-05" }));
  assert.ok(v.ok, !v.ok ? v.reason : "");
  assert.equal(v.opening.day, "2026-12-11");
  assert.equal(v.opening.maxOpen, 2, "two public lifts; the gondola is not counted");
  assert.equal(v.opening.liftsTotal, 4);
  assert.equal(v.opening.named, true);
  assert.equal(v.opening.noPublicDate, false);
});

// ── Mt. Bachelor: a passholder day before the public date ───

const bachelorDay = (day: string) => [
  bare(pt(day, "07:30"), 0, 16),
  ...["09:00", "10:00", "11:00", "12:00", "13:00", "14:00", "15:00"].map((c) => bare(pt(day, c), 4, 16)),
  bare(pt(day, "16:30"), 0, 16),
];

test("Mt. Bachelor, Dec 12: 4 of 16 lifts two days before the public Dec 14 date is a review item, not an opening", () => {
  const v = verify(bachelorDay("2026-12-12"), pt("2026-12-12", "17:00"), row({ confirmed_open: "2026-12-14" }), PACIFIC);
  assert.equal(v.ok, false);
  if (v.ok) return;
  assert.match(v.reason, /before the announced public date 2026-12-14/);
  assert.equal(v.review?.day, "2026-12-12");
});

test("Mt. Bachelor, Dec 14: the same lift day on the public date verifies it", () => {
  const v = verify(bachelorDay("2026-12-14"), pt("2026-12-14", "17:00"), row({ confirmed_open: "2026-12-14" }), PACIFIC);
  assert.ok(v.ok, !v.ok ? v.reason : "");
  assert.equal(v.opening.day, "2026-12-14");
  assert.equal(v.opening.named, false);
});

// ── Feed shapes that must not verify ─────────────────────────

test("a feed stuck at the same count all day and night is stale and goes to review", () => {
  const readings = ["00:30", "03:30", "06:30", "09:30", "12:30", "15:30", "18:30", "21:30"].map((c) => bare(mt("2026-12-13", c), 3, 12));
  const v = verify(readings, mt("2026-12-13", "22:00"), row({ confirmed_open: "2026-12-10" }));
  assert.equal(v.ok, false);
  if (!v.ok) {
    assert.match(v.reason, /stopped updating/);
    assert.equal(v.review?.day, "2026-12-13");
  }
});

test("one unnamed lift with no public date on file is not taken as an opening", () => {
  const readings = [bare(mt("2026-12-12", "07:30"), 0, 10), ...["09:00", "10:00", "11:00", "12:00", "13:00"].map((c) => bare(mt("2026-12-12", c), 1, 10))];
  const v = verify(readings, mt("2026-12-12", "14:00"), row({ projected_open: "2026-12-11" }));
  assert.equal(v.ok, false);
  if (!v.ok) assert.match(v.reason, /one lift is not taken as an opening/);
});

test("carpets alone are not public skiing; ski-school-only and tubing lifts are not counted at all", () => {
  const lifts = { "Magic Carpet": "open", "Ski School Carpet": "open", "Tube Park Lift": "open", "Wild Mountain Carpet (Ski/Ride School Only)": "open", "Summit Express": "closed" };
  const readings = ["07:30", "09:00", "10:00", "11:00", "12:00", "13:00"].map((c, i) => named(mt("2026-12-12", c), i === 0 ? { ...lifts, "Magic Carpet": "closed", "Ski School Carpet": "closed" } : lifts));
  assert.equal(readings[2].publicOpen, 2);
  assert.equal(readings[2].skiingOpen, 0);
  const v = verify(readings, mt("2026-12-12", "14:00"), row({ confirmed_open: "2026-12-12" }));
  assert.equal(v.ok, false);
  if (!v.ok) assert.match(v.reason, /only carpets or conveyors open/);
});

// ── Beaver Creek, Nov 2026: lifts before the projection go to a person ──
// operator_status, read-only: Nov 23 a 24–25 of 25 glitch for an hour; Nov 24
// 4 of 25 from 10:35 to 13:35 MT; nothing Nov 25–27; Nov 28 four chairs from
// 09:35 MT, the opening day @beavercreek posted that day. No public date on file.

const BEAVER_LIFTS = ["Snowflake", "Bibber Bahn", "Haymeadow Express", "Centennial Express: Chair 6"];
const beaverDay = (day: string, clocks: string[], open: string[]) => {
  const all = Object.fromEntries([...BEAVER_LIFTS, ...Array.from({ length: 21 }, (_, i) => `Lift ${i + 5}`)].map((l) => [l, "closed"]));
  return [named(mt(day, "07:05"), all), ...clocks.map((c) => named(mt(day, c), { ...all, ...Object.fromEntries(open.map((l) => [l, "open"])) }))];
};
const BEAVER_ROW = row({ projected_open: "2026-11-28" });

test("Beaver Creek, Nov 24: four lifts four days before the projection go to review, not open", () => {
  const v = verify(beaverDay("2026-11-24", ["10:35", "11:05", "11:35", "12:05", "12:35", "13:05", "13:35"], BEAVER_LIFTS), mt("2026-11-24", "16:00"), BEAVER_ROW);
  assert.equal(v.ok, false);
  if (v.ok) return;
  assert.match(v.reason, /before the projection 2026-11-28/);
  assert.equal(v.review?.day, "2026-11-24");
});

test("Beaver Creek, Nov 23: a near-full count before the projection is dropped as a glitch, with no review", () => {
  const glitch = beaverDay("2026-11-23", ["14:05", "14:35", "15:05"], [...BEAVER_LIFTS, ...Array.from({ length: 20 }, (_, i) => `Lift ${i + 5}`)]);
  glitch.push(...beaverDay("2026-11-23", ["15:35"], []).slice(1));
  const v = verify(glitch, mt("2026-11-23", "16:00"), BEAVER_ROW);
  assert.equal(v.ok, false);
  if (v.ok) return;
  assert.equal(v.review, undefined);
});

test("Beaver Creek, Nov 28: four chairs on the projected day verify the opening", () => {
  const v = verify(beaverDay("2026-11-28", ["09:35", "10:05", "10:35", "11:05", "11:35", "12:05"], BEAVER_LIFTS), mt("2026-11-28", "13:00"), BEAVER_ROW);
  assert.ok(v.ok, !v.ok ? v.reason : "");
  assert.equal(v.opening.day, "2026-11-28");
  assert.equal(v.opening.noPublicDate, true);
});

test("Keystone: the Mid-Station Ski School lift alone is not public skiing", () => {
  const lifts = { "Mid-Station Ski School": "open", "River Run Gondola": "closed", "Montezuma Express Lift": "closed" };
  const readings = ["07:30", "09:00", "10:00", "11:00", "12:00", "13:00"].map((c) => named(mt("2026-10-29", c), lifts));
  assert.equal(readings[1].publicOpen, 0);
  const v = verify(readings, mt("2026-10-29", "14:00"), row({ projected_open: "2026-10-31", confirmed_open: "2026-10-30" }));
  assert.equal(v.ok, false);
});

test("a day already verified is never moved", () => {
  const readings = tellurideDay("2026-12-12", ["Village Express", "Lift 4"]);
  const v = verify(readings, mt("2026-12-12", "15:30"), row({ confirmed_open: "2026-12-11", verified_open: "2026-12-11" }));
  assert.equal(v.ok, false);
  if (!v.ok) assert.match(v.reason, /already verified on 2026-12-11/);
});

// ── The Liftie adapter leaves non-public lifts out ───────────

test("parseLiftieResort: Telluride's town gondola is excluded, and the provider's stats are not trusted once anything was", () => {
  const report = parseLiftieResort(
    {
      id: "telluride",
      lifts: {
        status: { ...TELLURIDE_CLOSED, "Free Gondola – Town to MV": "open" },
        stats: { open: 1, hold: 0, scheduled: 0, closed: 4 },
      },
    },
    new Date("2026-12-05T18:00:00Z"),
  );
  assert.ok(report);
  assert.deepEqual(Object.keys(report.excludedLifts), ["Free Gondola – Town to MV"]);
  assert.deepEqual(report.stats, { open: 0, hold: 0, scheduled: 0, closed: 4, total: 4 });
});

// ── The opening row after 038 ────────────────────────────────

function opening(over: Partial<ResortOpening> = {}): ResortOpening {
  return { id: "o", resort_id: "r", season: "2026-27", projected_open: null, confirmed_open: null, closing_date: null, source_url: null, notes: null, updated_at: "2026-10-01T00:00:00Z", ...over };
}
/** A row as the database returns it once migration 038 is applied. */
const v038 = (over: Partial<ResortOpening> = {}) => opening({ verified_open: null, ...over });

test("before 038 nothing changes: a passed confirmed date or feed day still opens the resort", () => {
  const legacy = opening({ confirmed_open: "2026-12-04" });
  assert.equal(hasVerification(legacy), false);
  assert.equal(openingStatus(legacy, "2026-12-06"), "open");
  assert.equal(isDateUnverified(legacy, "2026-12-06"), false);
  assert.equal(isOpeningToday(legacy, "2026-12-04"), true);
});

test("Whitewater (Dec 4) and Revelstoke (Dec 5): a confirmed date that passed unverified is not open and mails nobody", () => {
  for (const [confirmed, today] of [["2026-12-04", "2026-12-06"], ["2026-12-05", "2026-12-06"]] as const) {
    const row = v038({ confirmed_open: confirmed });
    assert.equal(openingStatus(row, today), "confirmed");
    assert.equal(isDateUnverified(row, today), true);
    assert.equal(isDateUnverified(row, confirmed), true, "unverified on the day itself too");
    assert.equal(isOpeningToday(row, confirmed), false, "the announced date alone is not an email");
    assert.equal(upcomingOpeningDay(row, today), null, "a passed date is not listed as upcoming");
    const s = deriveSeasonState({ opening: row, hemisphere: "north", localDate: today, operator: null, now: new Date(`${today}T19:00:00Z`) });
    assert.equal(s.operatingStatus, "UNKNOWN");
    assert.equal(s.openingUnverified, true);
    assert.equal(s.season, "unknown");
  }
});

test("Whitewater and Revelstoke, Dec 11: the verified day opens them from then on", () => {
  const row = v038({ confirmed_open: "2026-12-04", verified_open: "2026-12-11" });
  assert.equal(seasonStartDay(row), "2026-12-11");
  assert.equal(openingStatus(row, "2026-12-10"), "confirmed");
  assert.equal(openingStatus(row, "2026-12-11"), "open");
  assert.equal(isOpeningToday(row, "2026-12-11"), true);
  assert.equal(isOpeningToday(row, "2026-12-04"), false);
});

test("Blue Mountain (Dec 10, no lift feed): unverified on the date, open once a person records the day-of check", () => {
  const before = v038({ confirmed_open: "2026-12-10" });
  assert.equal(openingStatus(before, "2026-12-09"), "confirmed");
  assert.equal(upcomingOpeningDay(before, "2026-12-09"), "2026-12-10");
  assert.equal(isOpeningToday(before, "2026-12-10"), false);
  assert.equal(isDateUnverified(before, "2026-12-10"), true);

  const checked = v038({ confirmed_open: "2026-12-10", verified_open: "2026-12-10", verified_open_evidence: "Day-of check: resort site and lift report" } as Partial<ResortOpening>);
  assert.equal(openingStatus(checked, "2026-12-10"), "open");
  assert.equal(isOpeningToday(checked, "2026-12-10"), true);
  const s = deriveSeasonState({ opening: checked, hemisphere: "north", localDate: "2026-12-15", operator: null, now: new Date("2026-12-15T17:00:00Z") });
  assert.equal(s.operatingStatus, "OPEN");
  assert.equal(s.basis, "verified_open");
  assert.equal(s.openedOn, "2026-12-10");
});

test("Taos (announced Nov 26, verified Nov 27): the season starts on the verified day", () => {
  const row = v038({ confirmed_open: "2026-11-26", verified_open: "2026-11-27" });
  assert.equal(seasonStartDay(row), "2026-11-27");
  assert.equal(openingStatus(row, "2026-11-26"), "confirmed");
  assert.equal(openingStatus(row, "2026-11-27"), "open");
  assert.equal(openingStatus(row, "2026-12-15"), "open");
  assert.equal(isOpeningToday(row, "2026-11-26"), false);
  assert.equal(isOpeningToday(row, "2026-11-27"), true);
});

test("Mt. Bachelor: a stored feed day before the public date does not open it after 038", () => {
  const legacy = opening({ confirmed_open: "2026-12-14", feed_open: "2026-12-12" });
  assert.equal(openingStatus(legacy, "2026-12-12"), "open", "the pre-038 rule this fix replaces");
  const row = v038({ confirmed_open: "2026-12-14", feed_open: "2026-12-12" });
  assert.equal(openingStatus(row, "2026-12-12"), "confirmed");
  assert.equal(upcomingOpeningDay(row, "2026-12-12"), "2026-12-14");
  assert.equal(openingStatus(v038({ confirmed_open: "2026-12-14", feed_open: "2026-12-12", verified_open: "2026-12-14" }), "2026-12-14"), "open");
});

test("a projection alone never opens a resort, before or after 038", () => {
  for (const row of [opening({ projected_open: "2026-12-01" }), v038({ projected_open: "2026-12-01" })]) {
    assert.equal(openingStatus(row, "2026-12-15"), "projected");
    assert.equal(isOpeningToday(row, "2026-12-01"), false);
    const s = deriveSeasonState({ opening: row, hemisphere: "north", localDate: "2026-12-15", operator: null, now: new Date("2026-12-15T17:00:00Z") });
    assert.notEqual(s.operatingStatus, "OPEN");
  }
});

// ── Status with a live feed after 038 ────────────────────────

const report = (over: Partial<OperatorReport>): OperatorReport => ({
  source: "liftie",
  sourceId: "x",
  observedAt: new Date().toISOString(),
  liftsOpen: 0,
  liftsHold: 0,
  liftsScheduled: 0,
  liftsClosed: 0,
  liftsTotal: 16,
  trailsOpen: null,
  trailsTotal: null,
  baseDepthIn: null,
  surface: null,
  openingDate: null,
  verified: false,
  ...over,
});

test("Mt. Bachelor, Dec 12: lifts running before the confirmed public date read pre-season, not open", () => {
  const now = pt("2026-12-12", "12:05");
  const readings = bachelorDay("2026-12-12").filter((r) => new Date(r.observedAt) <= now);
  const operator = report({ observedAt: readings[readings.length - 1].observedAt, liftsOpen: 4, readings });
  const s = deriveSeasonState({ opening: v038({ confirmed_open: "2026-12-14" }), hemisphere: "north", localDate: "2026-12-12", operator, now, timeZone: PACIFIC });
  assert.equal(s.operatingStatus, "PRE_SEASON");
  assert.equal(s.season, "closed");
  assert.match(s.result.reasons.join(" "), /passholder, early-access or staff day/);
  // Pre-038 the same feed opened it (the behaviour this replaces).
  const legacy = deriveStatus({ opening: opening({ confirmed_open: "2026-12-14" }), hemisphere: "north", localDate: "2026-12-12", operator, now, timeZone: PACIFIC });
  assert.equal(legacy.status, "OPEN");
});

test("after the season is verified, a live lift day reads open; a scheduled-only feed opens nothing before it", () => {
  const now = pt("2026-12-15", "11:05");
  const readings = [bare(pt("2026-12-15", "10:30"), 5, 16), bare(pt("2026-12-15", "11:00"), 6, 16)];
  const operator = report({ observedAt: readings[1].observedAt, liftsOpen: 6, readings });
  const verified = v038({ confirmed_open: "2026-12-14", verified_open: "2026-12-14" });
  assert.equal(deriveStatus({ opening: verified, hemisphere: "north", localDate: "2026-12-15", operator, now, timeZone: PACIFIC }).status, "OPEN");

  // Sun Valley style: every lift "scheduled", none turning, confirmed date passed but not verified.
  const scheduled = [{ observedAt: pt("2026-12-15", "07:30").toISOString(), liftsOpen: 0, liftsScheduled: 17, liftsTotal: 17 }];
  const sched = report({ observedAt: scheduled[0].observedAt, liftsScheduled: 17, liftsTotal: 17, readings: scheduled });
  const s = deriveSeasonState({ opening: v038({ confirmed_open: "2026-12-13" }), hemisphere: "north", localDate: "2026-12-15", operator: sched, now: pt("2026-12-15", "07:35"), timeZone: PACIFIC });
  assert.notEqual(s.operatingStatus, "OPEN");
  assert.equal(s.openingUnverified, true);
});

test("a stale feed is not used: the verified day decides, and without one the resort stays unknown", () => {
  const now = new Date("2026-12-15T18:00:00Z");
  const stale = report({ observedAt: "2026-11-28T18:00:00Z", liftsOpen: 3, liftsTotal: 21 });
  const unverified = deriveSeasonState({ opening: v038({ confirmed_open: "2026-11-27" }), hemisphere: "north", localDate: "2026-12-15", operator: stale, now });
  assert.equal(unverified.operatingStatus, "UNKNOWN");
  assert.equal(unverified.openingUnverified, true);
  const verified = deriveSeasonState({ opening: v038({ confirmed_open: "2026-11-27", verified_open: "2026-11-27" }), hemisphere: "north", localDate: "2026-12-15", operator: stale, now });
  assert.equal(verified.operatingStatus, "OPEN");
  assert.equal(verified.basis, "verified_open");
});

// ── Notification eligibility (no email is sent) ──────────────

const RESORT = (over: Partial<FeedOpeningMailResort> = {}): FeedOpeningMailResort => ({ name: "Blue Mountain", slug: "blue-mountain", state: "ON", country: "CA", lat: 44.5, lng: -80.3, ...over });

test("only the verified day is mailed: Blue Mountain on Dec 10 after the day-of check, never on the announced date alone", () => {
  const now = new Date("2026-12-10T15:00:00Z"); // 10:00 Toronto
  const DAY_OF = { verified_open_basis: "first_day", verified_open_source: "day_of_check" } as const;
  const checked = verifiedOpeningMailVerdict({ resort_id: "r", season: "2026-27", verified_open: "2026-12-10", ...DAY_OF, resorts: RESORT() }, now);
  assert.equal(checked.mail, true);
  const unchecked = verifiedOpeningMailVerdict({ resort_id: "r", season: "2026-27", verified_open: null, resorts: RESORT() }, now);
  assert.equal(unchecked.mail, false);
  const late = verifiedOpeningMailVerdict({ resort_id: "r", season: "2026-27", verified_open: "2026-12-10", ...DAY_OF, resorts: RESORT() }, new Date("2026-12-11T15:00:00Z"));
  assert.equal(late.mail, false, "a day found afterwards mails nobody");
  const south = verifiedOpeningMailVerdict({ resort_id: "r", season: "2026-27", verified_open: "2026-12-10", ...DAY_OF, resorts: RESORT({ lat: -33, lng: -70, state: null, country: "CL" }) }, now);
  assert.equal(south.mail, false);
  // The same day written by the migration 038 backfill, or as an open-by day, mails nobody even on that day.
  for (const over of [{ verified_open_source: "backfill" }, { verified_open_basis: "open_by" }, { verified_open_basis: null }] as const) {
    const v = verifiedOpeningMailVerdict({ resort_id: "r", season: "2026-27", verified_open: "2026-12-10", ...DAY_OF, ...over, resorts: RESORT() }, now);
    assert.equal(v.mail, false, JSON.stringify(over));
  }
});

// ── Open by a later day (first day unknown): Nakiska ─────────

test("an open-by day reads open from that day but is never shown as the first day, and never as an opening today", () => {
  // Nakiska: announced Nov 7; a dated public report shows lifts spinning by Nov 21; its first public day is not on record.
  const nakiska = v038({ confirmed_open: "2026-11-07", verified_open: "2026-11-21", verified_open_basis: "open_by", verified_open_source: "backfill" });
  const s = deriveSeasonState({ opening: nakiska, hemisphere: "north", localDate: "2026-12-15", operator: null, now: new Date("2026-12-15T18:00:00Z") });
  assert.equal(s.operatingStatus, "OPEN");
  assert.equal(s.basis, "verified_open");
  assert.equal(s.openedOn, null, "the first day is not known, so no first day is claimed");
  assert.equal(s.openedBy, "2026-11-21");
  assert.equal(isOpeningToday(nakiska, "2026-11-21"), false, "an open-by day is not an opening day");

  // The same day stored as an exact first day keeps openedOn.
  const exact = deriveSeasonState({ opening: { ...nakiska, verified_open_basis: "first_day" }, hemisphere: "north", localDate: "2026-12-15", operator: null, now: new Date("2026-12-15T18:00:00Z") });
  assert.equal(exact.openedOn, "2026-11-21");
  assert.equal(exact.openedBy, null);
});
