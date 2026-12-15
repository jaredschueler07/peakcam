// ─────────────────────────────────────────────────────────────
// Feed-detected season openings.
//
// WHY. The conditions contract (lib/conditions-contract.ts deriveStatus)
// lets the operator feed decide only the resort's current local day. Outside
// the hours the feed decides (before first chair, when a feed lists the day's
// lifts as "scheduled" or flags them "open" at 06:05; between 08:00 and the
// first lift actually turning; a closed midweek day) the opening dates decide,
// and a resort whose projected date has passed without a hand-entered
// `confirmed_open` reads UNKNOWN. On 2026-11-26 Big Sky, Crested Butte and
// Park City read UNKNOWN from 06:05 MT until about 09:05, and Alta from 08:05
// to 09:35, the morning after each ran lifts all day on its Nov 25 opening.
//
// WHAT. scripts/operator-sync.ts calls detectFeedOpening after each run and,
// when it finds a sustained, plausible lift day, stores that day in
// `resort_openings.feed_open` (migration 037). lib/openings.ts openingStatus
// then treats the season as started from that day, exactly like a passed
// `confirmed_open`, so the morning "scheduled" readings open the resort and a
// 0-open core-hours reading reads CLOSED_TODAY instead of UNKNOWN.
//
// EMAIL. While the stored day is still the resort's local today, operator-sync
// asks app/api/alerts/feed-openings to send the usual opening-day email.
// lib/alerts/feed-opening-email.ts holds that path's guards (same local day
// only, before the lifts close, once per resort per season); everything
// below decides whether a day is stored at all, so a glitch never reaches it.
//
// GUARDS (the Beaver Creek glitch of 2026-11-23, which PR #168 already keeps
// out of the status, must not become a stored opening either):
//   1. Sustained: at least MIN_OPEN_READINGS readings on the same local day,
//      each taken at or after FIRST_CHAIR_HOUR, show a lift open, and the
//      first and last of them are at least MIN_OPEN_SPAN_MINUTES apart (two
//      consecutive 30-minute syncs).
//   2. Before the date on file (a confirmed date still ahead, or a projection
//      still ahead), an early opening must look like one: every open reading
//      below PRE_SEASON_IMPLAUSIBLE_OPEN_SHARE of the lifts, at least
//      EARLY_MIN_LIFTS_OPEN lifts at some point (one lift turning ahead of
//      the date is as likely a town gondola or a staff lift as an opening:
//      Telluride's feed showed 1 of 17 all morning on 2026-11-26, nine days
//      before its projection), and the stricter EARLY_MIN_OPEN_READINGS /
//      EARLY_MIN_OPEN_SPAN_MINUTES. Beaver Creek showed 24–25 of 25 for 60
//      minutes: refused on both counts.
//   3. Only a Northern row of the current season, never when a confirmed or
//      feed opening on or before that day is already on file, and only for a
//      day no more than one day back (the sync reads the last 30 h).
// Pure: no I/O, the clock is passed in. lib/feed-opening.test.ts covers it.
// ─────────────────────────────────────────────────────────────

import { FIRST_CHAIR_HOUR, localHour, type OperatorReading } from "./operator-day";
import { localDay } from "./resort-timezone";
import { CURRENT_SEASON, type ResortOpening } from "./openings";
import { publicLiftCounts } from "./lift-access";

/** Readings with a lift open, at or after first chair, on one local day. */
export const MIN_OPEN_READINGS = 2;
/** First to last of those readings, in minutes: two consecutive 30-minute syncs. */
export const MIN_OPEN_SPAN_MINUTES = 30;
/** Before the date on file the evidence must hold for longer. */
export const EARLY_MIN_OPEN_READINGS = 4;
export const EARLY_MIN_OPEN_SPAN_MINUTES = 90;
/** …and more than a single lift. */
export const EARLY_MIN_LIFTS_OPEN = 2;
/**
 * The same share lib/conditions-contract.ts uses: a feed that flips most of a
 * resort's lifts to open before opening day is staged or glitching. Kept as
 * its own constant here so this module stays free of the contract's imports;
 * lib/feed-opening.test.ts pins the two equal.
 */
export const EARLY_OPEN_MAX_SHARE = 0.8;

export type FeedOpeningOpening = Pick<ResortOpening, "season" | "projected_open" | "confirmed_open" | "closing_date"> & {
  feed_open?: string | null;
};

export interface FeedOpening {
  /** YYYY-MM-DD at the resort: the day the feed showed lifts running. */
  day: string;
  /** Open readings that day at or after first chair. */
  readings: number;
  firstAt: string;
  lastAt: string;
  /** Highest open count among them, and the resort's lift total when the feed gave one. */
  maxOpen: number;
  liftsTotal: number | null;
  /** True when the day is before the opening date on file (an early opening). */
  early: boolean;
}

export interface FeedOpeningInput {
  readings: readonly OperatorReading[];
  /** The resort's row in resort_openings; null when it has none. */
  opening: FeedOpeningOpening | null;
  timeZone: string;
  now: Date;
  /** Resorts south of the equator carry closing dates, not openings. */
  hemisphere: "north" | "south";
}

export type FeedOpeningVerdict =
  | { ok: true; opening: FeedOpening }
  | { ok: false; reason: string };

const n = (v: number | null | undefined): number => (v == null || !Number.isFinite(v) ? 0 : v);

function previousDay(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/** The opening date on file that the feed day is measured against, if any. */
function dateOnFile(opening: FeedOpeningOpening): string | null {
  return opening.confirmed_open ?? opening.projected_open ?? null;
}

/**
 * The earliest local day in `readings` (today or yesterday at the resort)
 * on which the feed showed a sustained, plausible lift day that the openings
 * row does not already account for; else why not.
 */
export function detectFeedOpening(input: FeedOpeningInput): FeedOpeningVerdict {
  const { readings, opening, timeZone, now, hemisphere } = input;
  if (hemisphere !== "north") return { ok: false, reason: "southern-hemisphere resort" };
  if (!opening) return { ok: false, reason: "no resort_openings row to record it on" };
  if (opening.season !== CURRENT_SEASON) return { ok: false, reason: `openings row is for ${opening.season}, not ${CURRENT_SEASON}` };
  if (opening.closing_date && !opening.confirmed_open && !opening.projected_open) {
    return { ok: false, reason: "row carries only a closing date" };
  }

  const today = localDay(now, timeZone);
  const yesterday = previousDay(today);
  const byDay = new Map<string, { at: Date; r: OperatorReading }[]>();
  for (const r of readings) {
    const at = new Date(r.observedAt);
    if (!Number.isFinite(at.getTime()) || at.getTime() > now.getTime() + 5 * 60_000) continue;
    if (n(r.liftsOpen) <= 0 || localHour(at, timeZone) < FIRST_CHAIR_HOUR) continue;
    const day = localDay(at, timeZone);
    if (day !== today && day !== yesterday) continue;
    const list = byDay.get(day) ?? [];
    list.push({ at, r });
    byDay.set(day, list);
  }
  if (!byDay.size) return { ok: false, reason: "no reading at or after first chair showed a lift open" };

  const reasons: string[] = [];
  for (const day of [...byDay.keys()].sort()) {
    const already = [opening.confirmed_open, opening.feed_open ?? null].filter((d): d is string => !!d && d <= day);
    if (already.length) return { ok: false, reason: `season already started on ${already.sort()[0]}` };

    const list = byDay.get(day)!.sort((a, b) => a.at.getTime() - b.at.getTime());
    const onFile = dateOnFile(opening);
    const early = onFile != null && day < onFile;
    const minReadings = early ? EARLY_MIN_OPEN_READINGS : MIN_OPEN_READINGS;
    const minSpan = early ? EARLY_MIN_OPEN_SPAN_MINUTES : MIN_OPEN_SPAN_MINUTES;
    const spanMinutes = (list[list.length - 1].at.getTime() - list[0].at.getTime()) / 60_000;
    const totals = list.map(({ r }) => n(r.liftsTotal)).filter((t) => t > 0);
    const liftsTotal = totals.length ? Math.max(...totals) : null;
    const maxOpen = Math.max(...list.map(({ r }) => (n(r.liftsTotal) > 0 ? Math.min(n(r.liftsOpen), n(r.liftsTotal)) : n(r.liftsOpen))));

    if (list.length < minReadings || spanMinutes < minSpan) {
      reasons.push(`${day}: ${list.length} open reading(s) over ${Math.round(spanMinutes)} min, needs ${minReadings} over ${minSpan} min${early ? " before the date on file" : ""}`);
      continue;
    }
    if (early) {
      const implausible = list.some(({ r }) => n(r.liftsTotal) > 0 && n(r.liftsOpen) / n(r.liftsTotal) >= EARLY_OPEN_MAX_SHARE);
      if (implausible || liftsTotal == null || maxOpen < EARLY_MIN_LIFTS_OPEN) {
        reasons.push(
          liftsTotal == null
            ? `${day}: before the date on file ${onFile} and the feed gives no lift total to judge an early opening by`
            : implausible
            ? `${day}: ${maxOpen} of ${liftsTotal} lifts open before the date on file ${onFile}; a near-full count before opening day is a feed glitch, not an opening`
            : `${day}: only ${maxOpen} of ${liftsTotal} lifts open before the date on file ${onFile}; one lift ahead of the date is not taken as an opening`,
        );
        continue;
      }
    }
    return {
      ok: true,
      opening: { day, readings: list.length, firstAt: list[0].at.toISOString(), lastAt: list[list.length - 1].at.toISOString(), maxOpen, liftsTotal, early },
    };
  }
  return { ok: false, reason: reasons.join("; ") };
}

/** The `feed_open_evidence` text stored with the day: what the feed showed, in the resort's own clock. */
export function feedOpeningEvidence(found: FeedOpening, timeZone: string, sourceUrl: string | null): string {
  const clock = (iso: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const lifts = found.liftsTotal != null ? `${found.maxOpen} of ${found.liftsTotal}` : `${found.maxOpen}`;
  return (
    `Operator lift feed showed lifts open on ${found.day}: up to ${lifts} in ${found.readings} readings from ${clock(found.firstAt)} to ${clock(found.lastAt)} resort time` +
    `${found.early ? " (before the opening date on file)" : ""}. Detected by operator-sync.` +
    `${sourceUrl ? ` Source: ${sourceUrl}` : ""}`
  );
}

// ─────────────────────────────────────────────────────────────
// Verified public openings (migration 038).
//
// WHY. A stored `feed_open` (above) was enough to show a resort open and to
// mail its opening-day subscribers. Three kinds of lift day fooled it:
//   - a free town gondola running every day before the season (Telluride,
//     Dec 5: "1 of 17", the Town to MV gondola, six days before opening);
//   - a passholder or early-access day ahead of the public date (Mt. Bachelor
//     ran four lifts Dec 12–13 for passholders; public skiing began Dec 14);
//   - a feed whose page stopped changing (the same counts all day and night).
// And a confirmed date alone opened a resort that had postponed (Whitewater
// and Revelstoke kept Dec 4–5 on file and opened Dec 11).
//
// WHAT. detectVerifiedOpening finds the first resort-local day the feed shows
// PUBLIC skiing, which scripts/operator-sync.ts stores as `verified_open`.
// lib/openings.ts then opens the season from that day and nothing else, and
// lib/alerts/feed-opening-email.ts mails only on it.
//
// RULES for a day D (the resort's today or yesterday):
//   1. Public lifts only: transport and restricted lifts (lib/lift-access.ts)
//      never count, and at least one open lift must be more than a carpet.
//   2. A public date is on file (confirmed_open = C):
//        D < C  → never verified. Lifts turning before the announced public
//                 day are passholder, early-access, race-training or staff
//                 days; the verdict names the day for a person to check.
//        D ≥ C  → MIN_OPEN_READINGS over MIN_OPEN_SPAN_MINUTES.
//   3. No public date on file (a projection or nothing): the early-opening
//      guards, always: EARLY_MIN_OPEN_READINGS over
//      EARLY_MIN_OPEN_SPAN_MINUTES and at least EARLY_MIN_LIFTS_OPEN public
//      lifts. A day before the projection is never verified by the feed: it
//      goes to review (Beaver Creek ran 4 of 25 lifts on Nov 24 2026, four
//      days before its Nov 28 opening), and a near-full count there
//      (EARLY_OPEN_MAX_SHARE) is dropped as a glitch. A passholder day on or
//      after the projection still cannot be told from the public opening by
//      the feed alone, so every such verdict carries `noPublicDate`.
//   4. The feed must have moved that day: some reading that local day shows
//      fewer public lifts open than the peak (lifts closing in the evening or
//      opening in the morning). A page that read the same all day and night
//      is stale, not an opening.
//   5. A feed reading without lift names (no per-lift map) cannot rule out a
//      town gondola: it counts only under rule 3's stricter guards.
//   6. Northern rows of the current season only; never when a verified day
//      on or before D is already on file.
// Pure: no I/O, the clock is passed in. lib/feed-opening.test.ts covers it.
// ─────────────────────────────────────────────────────────────

/**
 * Migration 038: the verified days that may be mailed. Only a first day the
 * feed or a person saw on the day ('operator_feed', 'day_of_check'); never the
 * migration's 'backfill' and never an 'open_by' day, so nothing is mailed
 * retroactively. Here, not in lib/alerts, so scripts/operator-sync.ts can
 * import it with relative paths.
 */
export const MAILABLE_VERIFIED_SOURCES = ["operator_feed", "day_of_check"] as const;
/** PostgREST filter that keeps only mailable verified days. */
export const MAILABLE_VERIFIED_FILTER = `&verified_open_basis=eq.first_day&verified_open_source=in.(${MAILABLE_VERIFIED_SOURCES.join(",")})`;
/** A verified row that may be mailed, whatever a query returned. */
export function isMailableVerifiedRow(row: { verified_open_basis?: string | null; verified_open_source?: string | null } | null | undefined): boolean {
  return row?.verified_open_basis === "first_day" && (MAILABLE_VERIFIED_SOURCES as readonly string[]).includes(row.verified_open_source ?? "");
}

/** A feed reading with what lib/lift-access.ts made of its per-lift map. */
export interface VerifyReading extends OperatorReading {
  /** Public ski lifts open; null when the reading carried no lift names. */
  publicOpen?: number | null;
  /** Of those, lifts that are not carpets or conveyors. */
  skiingOpen?: number | null;
  /** Public ski lifts listed. */
  publicTotal?: number | null;
}

export type VerifiedOpeningOpening = FeedOpeningOpening & { verified_open?: string | null };

export interface VerifiedOpening {
  /** YYYY-MM-DD at the resort: the first day of public skiing the feed showed. */
  day: string;
  readings: number;
  firstAt: string;
  lastAt: string;
  /** Highest public lift count open that day, and the public lifts listed. */
  maxOpen: number;
  liftsTotal: number | null;
  /** True when the row had no announced public date: the feed alone could not rule out a passholder day. */
  noPublicDate: boolean;
  /** True when the readings carried lift names (town gondolas and school-only lifts were left out). */
  named: boolean;
}

export type VerifiedOpeningVerdict =
  | { ok: true; opening: VerifiedOpening }
  | { ok: false; reason: string; review?: { day: string; why: string } };

interface PublicView {
  at: Date;
  open: number;
  skiing: number;
  total: number | null;
  named: boolean;
}

function publicView(r: VerifyReading, at: Date): PublicView {
  const named = r.publicOpen != null;
  if (named) return { at, open: n(r.publicOpen), skiing: n(r.skiingOpen), total: r.publicTotal ?? null, named };
  const total = n(r.liftsTotal) > 0 ? n(r.liftsTotal) : null;
  const open = total != null ? Math.min(n(r.liftsOpen), total) : n(r.liftsOpen);
  return { at, open, skiing: open, total, named };
}

/**
 * The first local day in `readings` (today or yesterday at the resort) on
 * which the feed showed verified public skiing; else why not, with the day
 * when a person should look (lifts ran before the public date, or the feed
 * looked stale).
 */
export function detectVerifiedOpening(input: Omit<FeedOpeningInput, "readings" | "opening"> & {
  readings: readonly VerifyReading[];
  opening: VerifiedOpeningOpening | null;
}): VerifiedOpeningVerdict {
  const { readings, opening, timeZone, now, hemisphere } = input;
  if (hemisphere !== "north") return { ok: false, reason: "southern-hemisphere resort" };
  if (!opening) return { ok: false, reason: "no resort_openings row to record it on" };
  if (opening.season !== CURRENT_SEASON) return { ok: false, reason: `openings row is for ${opening.season}, not ${CURRENT_SEASON}` };
  if (opening.closing_date && !opening.confirmed_open && !opening.projected_open) {
    return { ok: false, reason: "row carries only a closing date" };
  }

  const today = localDay(now, timeZone);
  const yesterday = previousDay(today);
  const allByDay = new Map<string, PublicView[]>();
  for (const r of readings) {
    const at = new Date(r.observedAt);
    if (!Number.isFinite(at.getTime()) || at.getTime() > now.getTime() + 5 * 60_000) continue;
    const day = localDay(at, timeZone);
    if (day !== today && day !== yesterday) continue;
    const list = allByDay.get(day) ?? [];
    list.push(publicView(r, at));
    allByDay.set(day, list);
  }

  const reasons: string[] = [];
  let review: { day: string; why: string } | undefined;
  for (const day of [...allByDay.keys()].sort()) {
    if (opening.verified_open && opening.verified_open <= day) return { ok: false, reason: `public skiing already verified on ${opening.verified_open}` };
    const all = allByDay.get(day)!.sort((a, b) => a.at.getTime() - b.at.getTime());
    const list = all.filter((v) => v.open > 0 && v.skiing > 0 && localHour(v.at, timeZone) >= FIRST_CHAIR_HOUR);
    if (!list.length) {
      const anyOpen = all.some((v) => v.open > 0 && localHour(v.at, timeZone) >= FIRST_CHAIR_HOUR);
      reasons.push(anyOpen ? `${day}: only carpets or conveyors open` : `${day}: no public ski lift open at or after first chair`);
      continue;
    }

    const confirmed = opening.confirmed_open;
    const projected = opening.projected_open;
    const named = list.every((v) => v.named);
    const peak = Math.max(...list.map((v) => v.open));
    const totals = list.map((v) => v.total ?? 0).filter((t) => t > 0);
    const liftsTotal = totals.length ? Math.max(...totals) : null;
    const spanMinutes = (list[list.length - 1].at.getTime() - list[0].at.getTime()) / 60_000;

    if (confirmed && day < confirmed) {
      const why = `${peak} public lift(s) ran on ${day}, before the announced public date ${confirmed}: a passholder, early-access or staff day unless the resort moved its date`;
      reasons.push(`${day}: ${why}`);
      if (list.length >= MIN_OPEN_READINGS && spanMinutes >= MIN_OPEN_SPAN_MINUTES) review ??= { day, why };
      continue;
    }

    const strict = !confirmed || !named;
    const minReadings = strict ? EARLY_MIN_OPEN_READINGS : MIN_OPEN_READINGS;
    const minSpan = strict ? EARLY_MIN_OPEN_SPAN_MINUTES : MIN_OPEN_SPAN_MINUTES;
    if (list.length < minReadings || spanMinutes < minSpan) {
      reasons.push(`${day}: ${list.length} public-lift reading(s) over ${Math.round(spanMinutes)} min, needs ${minReadings} over ${minSpan} min`);
      continue;
    }
    if (strict && peak < EARLY_MIN_LIFTS_OPEN) {
      reasons.push(`${day}: only ${peak} public lift open${!confirmed ? " and no public date on file" : " and the feed gives no lift names"}; one lift is not taken as an opening`);
      continue;
    }
    if (!confirmed && projected && day < projected) {
      // Beaver Creek, Nov 24 2026: 4 of 25 lifts for three hours, four days before
      // its Nov 28 opening day. Nothing in the feed tells an unannounced early
      // opening from a test, race or staff day, so a person decides.
      const glitch = liftsTotal != null && list.some((v) => v.total != null && v.total > 0 && v.open / v.total >= EARLY_OPEN_MAX_SHARE);
      const why = glitch
        ? `${peak} of ${liftsTotal} public lifts read open on ${day}, before the projection ${projected}; a near-full count before opening day is a feed glitch`
        : `${peak} public lift(s) ran on ${day}, before the projection ${projected} and with no public date on file: an early opening, or a test, race or staff day`;
      reasons.push(`${day}: ${why}`);
      if (!glitch) review ??= { day, why };
      continue;
    }
    // Stale page: the public count never dropped below the peak all local day.
    if (!all.some((v) => v.open < peak)) {
      const why = `the feed read ${peak} public lift(s) open in every reading on ${day}, day and night: a page that stopped updating, not an opening`;
      reasons.push(`${day}: ${why}`);
      review ??= { day, why };
      continue;
    }
    return {
      ok: true,
      opening: {
        day,
        readings: list.length,
        firstAt: list[0].at.toISOString(),
        lastAt: list[list.length - 1].at.toISOString(),
        maxOpen: peak,
        liftsTotal,
        noPublicDate: !confirmed,
        named,
      },
    };
  }
  if (!allByDay.size) return { ok: false, reason: "no readings today or yesterday" };
  return review ? { ok: false, reason: reasons.join("; "), review } : { ok: false, reason: reasons.join("; ") };
}

/** A stored operator_status reading → what the verified-opening rules read: public lift counts from its per-lift map (payload->lifts) when it has one. */
export function toVerifyReading(r: {
  observed_at: string;
  lifts_open: number | null;
  lifts_scheduled: number | null;
  lifts_total: number | null;
  lifts?: Record<string, unknown> | null;
}): VerifyReading {
  const counts = publicLiftCounts(r.lifts ?? null);
  return {
    observedAt: r.observed_at,
    liftsOpen: r.lifts_open,
    liftsScheduled: r.lifts_scheduled,
    liftsTotal: r.lifts_total,
    publicOpen: counts ? counts.open : null,
    skiingOpen: counts ? counts.skiingOpen : null,
    publicTotal: counts ? counts.total : null,
  };
}

/** The `verified_open_evidence` text stored with the day: what the feed showed, in the resort's own clock. */
export function verifiedOpeningEvidence(found: VerifiedOpening, timeZone: string, sourceUrl: string | null): string {
  const clock = (iso: string) =>
    new Intl.DateTimeFormat("en-US", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
  const lifts = found.liftsTotal != null ? `${found.maxOpen} of ${found.liftsTotal}` : `${found.maxOpen}`;
  return (
    `Operator lift feed showed public lifts open on ${found.day}: up to ${lifts} in ${found.readings} readings from ${clock(found.firstAt)} to ${clock(found.lastAt)} resort time` +
    `${found.named ? "" : " (the feed gave no lift names)"}` +
    `${found.noPublicDate ? " (no announced public date on file: check it was not a passholder day)" : ""}. Verified by operator-sync.` +
    `${sourceUrl ? ` Source: ${sourceUrl}` : ""}`
  );
}
