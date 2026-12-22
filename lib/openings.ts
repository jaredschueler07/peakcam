// ─────────────────────────────────────────────────────────────
// Resort opening dates — types and pure helpers.
//
// Backed by the `resort_openings` table (migration 020, seeded from
// data/resort-openings.csv). Everything here is a pure function of its
// inputs: the page passes the render day in (see toPacificDay for which
// calendar day that is), dates are compared as YYYY-MM-DD strings
// (lexicographic order == chronological order for that shape), and
// formatting never consults the machine's locale or timezone — the page is
// ISR-rendered on a UTC server and must not disagree with itself between
// revalidations. lib/openings.test.ts covers every rule.
// ─────────────────────────────────────────────────────────────

import type { Resort } from "./types";
import { stateHub } from "./hubs";

/** The `season` value the seed writes for Northern-hemisphere rows. */
export const CURRENT_SEASON = "2026-27";
/** How the season reads in copy (en dash, not hyphen). */
export const SEASON_LABEL = "2026–27";

export interface ResortOpening {
  id: string;
  resort_id: string;
  season: string;
  /** Third-party projection (OnTheSnow) or the resort's stated target. YYYY-MM-DD. */
  projected_open: string | null;
  /** The resort announced this date. The trigger cron mails opening-day subscribers on it. */
  confirmed_open: string | null;
  /** End of the current season — Southern-hemisphere rows carry this instead of an opening. */
  closing_date: string | null;
  /**
   * The local day the operator lift feed showed lifts running, written by
   * scripts/operator-sync.ts (lib/feed-opening.ts, migration 037). Starts the
   * season for the status like a passed `confirmed_open`. When stored on
   * that same local day, app/api/alerts/feed-openings mails the opening-day
   * subscribers (lib/alerts/feed-opening-email.ts); a day found afterwards
   * mails nobody. Absent until migration 037 is applied.
   */
  feed_open?: string | null;
  /** What the feed showed on that day, for a person to check (migration 037). */
  feed_open_evidence?: string | null;
  /**
   * The resort-local day public skiing was verified (migration 038): a lift
   * feed showing public lifts running on or after the resort's announced
   * public opening (scripts/operator-sync.ts, lib/feed-opening.ts), or a
   * person's day-of check. Once the column exists, this is the only thing
   * that starts the season for the status: a passed `confirmed_open` alone
   * reads "confirmed" with `dateUnverified`, never "open". `undefined` (the
   * column is not there yet) keeps the pre-038 rules, so a deploy ahead of
   * the migration changes nothing.
   */
  verified_open?: string | null;
  /** What verified it: the feed's readings or the person's source, for a person to check (migration 038). */
  verified_open_evidence?: string | null;
  /**
   * Migration 038: 'first_day' when `verified_open` is the first day of public
   * skiing, 'open_by' when public skiing is shown by that day but the first
   * day is not known. An open-by day starts the season for the status but is
   * never shown or mailed as the opening day.
   */
  verified_open_basis?: "first_day" | "open_by" | null;
  /** Migration 038: 'operator_feed', 'day_of_check' or 'backfill'. Only the first two are mailed. */
  verified_open_source?: "operator_feed" | "day_of_check" | "backfill" | null;
  source_url: string | null;
  notes: string | null;
  updated_at: string;
}

export type OpeningStatus = "open" | "confirmed" | "projected" | "tba" | "closed";

/** The slice of a resort the table needs — `ResortWithData` satisfies it. */
export type OpeningResort = Pick<Resort, "id" | "name" | "slug" | "state" | "lat">;

export interface OpeningRow<R extends OpeningResort = OpeningResort> {
  resort: R;
  opening: ResortOpening | null;
  status: OpeningStatus;
  /**
   * Set (true) on a "projected" row whose date is behind the page's day: no
   * announcement from the resort and no lift-feed opening yet. The status
   * stays "projected"; the page labels the row "Unconfirmed" and lists it
   * after the projections still ahead.
   */
  projectionPassed?: boolean;
  /**
   * Set (true) on a "confirmed" row whose announced date is today or behind
   * the page's day while public skiing has not been verified (migration 038:
   * no `verified_open` yet). The page labels it "Not verified" and lists it
   * after the confirmed dates still ahead; it never reads "Open".
   */
  dateUnverified?: boolean;
}

export interface OpeningGroups<R extends OpeningResort = OpeningResort> {
  /** Northern resorts whose season has started (a confirmed date or a lift-feed opening has passed). A resort here can still be closed today. */
  open: OpeningRow<R>[];
  /** Announced by the resort, soonest first, then announced dates that have come without verified public skiing. */
  confirmed: OpeningRow<R>[];
  /** Projection only, soonest first. */
  projected: OpeningRow<R>[];
  /** No sourced date yet, alphabetical. */
  tba: OpeningRow<R>[];
  /** Every Southern-hemisphere resort: the Andes season is ending while the North waits. */
  closing: OpeningRow<R>[];
}

export interface OpeningSummary<R extends OpeningResort = OpeningResort> {
  /** Open resorts plus confirmed dates still ahead. Not a count of confirmed dates: an open resort may have opened on the lift feed with none. */
  confirmed: number;
  /** Every row in the projected group, the ones past their date included. */
  projected: number;
  /** How many of those projections have already passed without confirmation. */
  projectedPassed: number;
  /** Confirmed rows whose announced date has come without verified public skiing (never counted as open). */
  confirmedUnverified: number;
  tba: number;
  open: number;
  /** The soonest confirmed future opening, else the soonest projection still ahead of today; null when neither exists. */
  nextToOpen: OpeningRow<R> | null;
}

// ── Dates ────────────────────────────────────────────────────

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const MONTHS_LONG = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];
const DAYS_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const DAYS_LONG = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** True for a real calendar day written YYYY-MM-DD (rejects 2026-02-30). */
export function isIsoDay(value: unknown): value is string {
  if (typeof value !== "string" || !ISO_DAY_RE.test(value)) return false;
  const [y, m, d] = value.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/**
 * The calendar day a `Date` falls on in UTC, as YYYY-MM-DD — the "today" the
 * trigger cron uses (`new Date().toISOString().slice(0, 10)`) to decide which
 * resorts open today. A string is validated and passed through.
 *
 * The page does NOT read its day from this: it revalidates at any hour, and
 * from 00:00 UTC the UTC date is already tomorrow while it is still 4–7 pm
 * the evening before at every Northern resort in the catalogue — a
 * "Confirmed Nov 13" row would read "Open now" up to 16 hours before the
 * first chair. It uses toPacificDay instead; the two agree at the cron's
 * 13:00 UTC, so the page and the email never disagree about opening day.
 */
export function toIsoDay(value: Date | string): string {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw new RangeError("toIsoDay: invalid Date");
    return value.toISOString().slice(0, 10);
  }
  if (!isIsoDay(value)) throw new RangeError(`toIsoDay: "${value}" is not a YYYY-MM-DD day`);
  return value;
}

/**
 * The wall clock /opening-dates reads its calendar day in. Every Northern
 * resort in the catalogue sits between UTC-5 (Vermont) and UTC-8 (Tahoe,
 * Mammoth, the Cascades), so the US Pacific day is the last of them to turn
 * over: a resort can never read "Open" before opening day has begun where
 * its lifts are, only up to three hours after. The Andes rows (UTC-3/-4) flip
 * to "closed" a few hours after their own midnight rather than at 9 pm on
 * the closing day itself.
 */
export const OPENINGS_TIME_ZONE = "America/Los_Angeles";

// en-CA is the locale whose numeric date is YYYY-MM-DD; the parts are still
// reassembled by type so the output never depends on the separator.
const PACIFIC_DAY_FORMAT = new Intl.DateTimeFormat("en-CA", {
  timeZone: OPENINGS_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * The calendar day a `Date` falls on in OPENINGS_TIME_ZONE, as YYYY-MM-DD —
 * the `today` the page hands to sortForTable/openingSummary. At the trigger
 * cron's 13:00 UTC this equals toIsoDay of the same instant (05:00 or 06:00
 * Pacific), which is what keeps the opening-day email and the "Open now"
 * group on the same date.
 */
export function toPacificDay(value: Date): string {
  if (Number.isNaN(value.getTime())) throw new RangeError("toPacificDay: invalid Date");
  const parts = PACIFIC_DAY_FORMAT.formatToParts(value);
  const part = (type: Intl.DateTimeFormatPart["type"]) => parts.find((p) => p.type === type)?.value ?? "";
  const day = `${part("year")}-${part("month")}-${part("day")}`;
  if (!isIsoDay(day)) throw new RangeError(`toPacificDay: Intl produced "${day}", not a YYYY-MM-DD day`);
  return day;
}

/** Whole days from `today` to `iso`; negative when `iso` is in the past. */
export function daysUntil(iso: string, today: Date | string): number {
  const to = Date.parse(`${toIsoDay(iso)}T00:00:00Z`);
  const from = Date.parse(`${toIsoDay(today)}T00:00:00Z`);
  return Math.round((to - from) / 86_400_000);
}

export type OpeningDateStyle = "short" | "weekday" | "long";

/**
 * "Nov 13" / "Fri, Nov 13" / "Friday, November 13, 2026". A pure function of
 * the ISO string — no `toLocaleDateString`, no timezone — so the ISR'd HTML
 * is identical on every machine. Anything that is not a YYYY-MM-DD day
 * renders as "" rather than "Invalid Date".
 */
export function formatOpeningDate(iso: string | null | undefined, style: OpeningDateStyle = "short"): string {
  if (!isIsoDay(iso)) return "";
  const [y, m, d] = iso.split("-").map(Number);
  const weekday = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  switch (style) {
    case "long":
      return `${DAYS_LONG[weekday]}, ${MONTHS_LONG[m - 1]} ${d}, ${y}`;
    case "weekday":
      return `${DAYS_SHORT[weekday]}, ${MONTHS_SHORT[m - 1]} ${d}`;
    default:
      return `${MONTHS_SHORT[m - 1]} ${d}`;
  }
}

// ── Status ───────────────────────────────────────────────────

/**
 * True once migration 038 is applied: the row carries `verified_open` (null
 * or a day). Rows from a database without the column read `undefined`, and
 * every helper below then keeps the pre-038 rules.
 */
export function hasVerification(row: { verified_open?: string | null } | null | undefined): boolean {
  return row != null && row.verified_open !== undefined;
}

/**
 * Migration 038: the verified day only bounds the opening ("open since at
 * least"), the first day of public skiing is not known (Nakiska, seen open
 * Nov 21 2026). The season has started, but no reader names that day as the
 * opening day and it is never mailed.
 */
export function isOpenBy(row: { verified_open?: string | null; verified_open_basis?: string | null } | null | undefined): boolean {
  return row?.verified_open != null && row.verified_open_basis === "open_by";
}

/**
 * The day the season started or starts.
 *
 * After migration 038: the verified public opening (`verified_open`) and
 * nothing else. An announced date that has passed is not an opening until
 * public skiing is seen (a resort that postponed keeps its old date on file
 * for days: Whitewater and Revelstoke kept Dec 4–5 while opening Dec 11), and
 * a stored `feed_open` is lift-feed evidence, not a verification (Telluride's
 * Dec 5 was its free town gondola; Mt. Bachelor's Dec 12 a passholder day).
 *
 * Before 038 (no column): the earlier of the confirmed date and the feed day,
 * as it always was.
 */
export function seasonStartDay(
  row: Pick<ResortOpening, "confirmed_open"> & { feed_open?: string | null; verified_open?: string | null },
): string | null {
  if (hasVerification(row)) return row.verified_open ?? null;
  const days = [row.confirmed_open, row.feed_open ?? null].filter((d): d is string => !!d);
  return days.length ? days.sort()[0] : null;
}

/**
 * What a row means on a given day. A verified opening (or, before migration
 * 038, a confirmed or feed day) that has passed is "open" until a closing
 * date behind it. A confirmed date with no verified opening stays "confirmed"
 * whether it is ahead or has passed (see `isDateUnverified`). A closing date
 * only matters when there is no confirmed opening in play (the Andes rows).
 * A projection never becomes "open" on its own.
 */
export function openingStatus(row: ResortOpening | null | undefined, today: Date | string): OpeningStatus {
  if (!row) return "tba";
  const day = toIsoDay(today);

  const start = seasonStartDay(row);
  if (start && day >= start) {
    if (row.closing_date && day > row.closing_date && row.closing_date >= start) return "closed";
    return "open";
  }
  if (start) {
    // A season start still ahead: a clock behind a stored day falls back to
    // what the row says without it (pre-038, a feed day only ever moves the
    // start earlier).
    return row.confirmed_open ? "confirmed" : row.projected_open ? "projected" : "tba";
  }
  // After 038, an announced date with no verified opening reads "confirmed",
  // ahead or passed; it never opens on its own.
  if (row.confirmed_open) return "confirmed";
  if (row.closing_date) {
    return day > row.closing_date ? "closed" : "open";
  }
  if (row.projected_open) return "projected";
  return "tba";
}

/**
 * True when the resort's announced opening day is today or behind `today`
 * and public skiing has not been verified: migration 038 is applied, there
 * is no `verified_open` on or before today, and the row is not past a
 * closing date. Such a resort is never shown open and never mailed; it
 * waits for the lift feed or a person's day-of check.
 */
export function isDateUnverified(row: ResortOpening | null | undefined, today: Date | string): boolean {
  if (!row || !hasVerification(row) || !row.confirmed_open) return false;
  const day = toIsoDay(today);
  return row.confirmed_open <= day && openingStatus(row, day) === "confirmed";
}

/**
 * The day an upcoming opening can still be announced for, or null: the
 * confirmed date, else the projection, while it is today or ahead and the
 * season has not already started. A verified opening (pre-038: a stored
 * `feed_open`) on or before `today` means lifts already ran: a projection is
 * then moot, and a confirmed date later than it is no longer the opening.
 * Readers that list "next openings" (the home sentence, the resort sentence,
 * the Event JSON-LD) use this instead of reading the two date columns
 * themselves, which named an already-open resort as an upcoming opening
 * (audit #10).
 */
export function upcomingOpeningDay(
  row: Pick<ResortOpening, "confirmed_open" | "projected_open"> & { feed_open?: string | null; verified_open?: string | null },
  today: Date | string,
): string | null {
  const day = toIsoDay(today);
  const date = row.confirmed_open ?? row.projected_open ?? null;
  if (!date || date < day) return null;
  const started = hasVerification(row) ? (row.verified_open ?? null) : (row.feed_open ?? null);
  if (started && started <= day && (!row.confirmed_open || started < row.confirmed_open || hasVerification(row))) return null;
  return date;
}

/**
 * True on the day public skiing at this resort was verified, the only day an
 * opening-day email may go (app/api/alerts/feed-openings,
 * lib/alerts/feed-opening-email.ts). Before migration 038 it keeps the old
 * meaning: the confirmed date is today, which the trigger cron mailed.
 */
export function isOpeningToday(
  row: Pick<ResortOpening, "confirmed_open"> & { verified_open?: string | null; verified_open_basis?: string | null },
  today: Date | string,
): boolean {
  const day = toIsoDay(today);
  if (hasVerification(row)) return row.verified_open != null && row.verified_open === day && !isOpenBy(row);
  return row.confirmed_open !== null && row.confirmed_open === day;
}

// ── Table order ──────────────────────────────────────────────

function byName<R extends OpeningResort>(a: OpeningRow<R>, b: OpeningRow<R>): number {
  return a.resort.name.localeCompare(b.resort.name, "en");
}

/** Ascending by an ISO day, nulls last, ties broken by name. */
function byDate<R extends OpeningResort>(pick: (row: OpeningRow<R>) => string | null) {
  return (a: OpeningRow<R>, b: OpeningRow<R>): number => {
    const da = pick(a);
    const db = pick(b);
    if (da && db && da !== db) return da < db ? -1 : 1;
    if (da && !db) return -1;
    if (!da && db) return 1;
    return byName(a, b);
  };
}

/**
 * Every active resort, joined to its opening row and bucketed for the page:
 * open → confirmed (soonest first) → projected (soonest first, then the
 * projections that have passed unconfirmed) → TBA
 * (alphabetical), with the Southern hemisphere in its own "closing" bucket
 * ordered by closing date (undated Andes resorts last). A resort with no row
 * is a TBA row, so the table always lists the whole catalogue.
 */
export function sortForTable<R extends OpeningResort>(
  rows: readonly ResortOpening[],
  resorts: readonly R[],
  today: Date | string,
): OpeningGroups<R> {
  const day = toIsoDay(today);
  const byResort = new Map(rows.map((row) => [row.resort_id, row]));
  const groups: OpeningGroups<R> = { open: [], confirmed: [], projected: [], tba: [], closing: [] };

  for (const resort of resorts) {
    const opening = byResort.get(resort.id) ?? null;
    const entry: OpeningRow<R> = { resort, opening, status: openingStatus(opening, day) };
    if (entry.status === "projected" && opening?.projected_open != null && opening.projected_open < day) entry.projectionPassed = true;
    if (entry.status === "confirmed" && isDateUnverified(opening, day)) entry.dateUnverified = true;
    if (resort.lat < 0) {
      groups.closing.push(entry);
      continue;
    }
    switch (entry.status) {
      case "open":
        groups.open.push(entry);
        break;
      case "confirmed":
        groups.confirmed.push(entry);
        break;
      case "projected":
        groups.projected.push(entry);
        break;
      default:
        // "tba", and a Northern row whose only date is a past closing date —
        // neither says anything about when the lifts turn next.
        groups.tba.push(entry);
    }
  }

  groups.open.sort(byDate((r) => (r.opening ? seasonStartDay(r.opening) : null)));
  // Dates still ahead first (soonest first), then announced dates that came without verified public skiing.
  const byConfirmed = byDate<R>((r) => r.opening?.confirmed_open ?? null);
  groups.confirmed.sort((a, b) => Number(a.dateUnverified === true) - Number(b.dateUnverified === true) || byConfirmed(a, b));
  // Projections still ahead first (soonest first), then the ones that have passed unconfirmed.
  const byProjected = byDate<R>((r) => r.opening?.projected_open ?? null);
  groups.projected.sort((a, b) => Number(a.projectionPassed === true) - Number(b.projectionPassed === true) || byProjected(a, b));
  groups.tba.sort(byName);
  groups.closing.sort(byDate((r) => r.opening?.closing_date ?? null));
  return groups;
}

/**
 * The numbers the page's summary chips show. `today` is the day `sortForTable`
 * bucketed with: the confirmed group only ever holds future dates, but the
 * projected group keeps every unconfirmed projection — a resort past its
 * projection with no announcement is still only "projected" — so the headline
 * "next to open" must skip projections that have already come and gone.
 */
export function openingSummary<R extends OpeningResort>(groups: OpeningGroups<R>, today: Date | string): OpeningSummary<R> {
  const day = toIsoDay(today);
  const nextProjected =
    groups.projected.find((r) => r.opening?.projected_open != null && r.opening.projected_open >= day) ?? null;
  return {
    confirmed: groups.confirmed.length + groups.open.length,
    projected: groups.projected.length,
    projectedPassed: groups.projected.filter((r) => r.opening?.projected_open != null && r.opening.projected_open < day).length,
    confirmedUnverified: groups.confirmed.filter((r) => r.dateUnverified === true).length,
    tba: groups.tba.length,
    open: groups.open.length,
    nextToOpen: groups.confirmed.find((r) => r.dateUnverified !== true) ?? nextProjected,
  };
}

// ── By state ─────────────────────────────────────────────────

export interface OpeningStateGroup<R extends OpeningResort = OpeningResort> {
  /** Normalised `resorts.state` value ("CO"). */
  key: string;
  /** "Colorado". */
  label: string;
  /**
   * Anchor id on /opening-dates — the same slug as the state's /ski-cams hub,
   * so `/opening-dates#colorado` and `/ski-cams/colorado` always agree.
   */
  slug: string;
  /** The state's slice of the page groups, in the same buckets. */
  groups: OpeningGroups<R>;
  /** open → confirmed → projected (soonest first) → TBA (alphabetical). */
  rows: OpeningRow<R>[];
  summary: OpeningSummary<R>;
}

/**
 * The Northern-hemisphere table re-cut by state, for the per-state sections
 * on /opening-dates: "colorado ski resort opening dates" is a question about
 * one state, and the national table answered it only by scrolling. The
 * `closing` (Andes) bucket is left out — those resorts keep their own section.
 * States sort alphabetically by label; row order inside a state mirrors the
 * national table, so the two never disagree about who opens first.
 */
export function groupOpeningsByState<R extends OpeningResort>(
  groups: OpeningGroups<R>,
  today: Date | string,
): OpeningStateGroup<R>[] {
  const byKey = new Map<string, OpeningStateGroup<R>>();
  const buckets: Array<keyof Omit<OpeningGroups<R>, "closing">> = ["open", "confirmed", "projected", "tba"];
  for (const bucket of buckets) {
    for (const row of groups[bucket]) {
      const code = (row.resort.state ?? "").trim();
      if (!code) continue;
      const hub = stateHub(code);
      let entry = byKey.get(hub.key);
      if (!entry) {
        entry = {
          key: hub.key,
          label: hub.label,
          slug: hub.slug,
          groups: { open: [], confirmed: [], projected: [], tba: [], closing: [] },
          rows: [],
          // Filled below once every bucket is in.
          summary: { confirmed: 0, projected: 0, projectedPassed: 0, confirmedUnverified: 0, tba: 0, open: 0, nextToOpen: null },
        };
        byKey.set(hub.key, entry);
      }
      entry.groups[bucket].push(row);
    }
  }
  const states = [...byKey.values()];
  for (const state of states) {
    state.rows = [...state.groups.open, ...state.groups.confirmed, ...state.groups.projected, ...state.groups.tba];
    state.summary = openingSummary(state.groups, today);
  }
  return states.sort((a, b) => a.label.localeCompare(b.label, "en"));
}
