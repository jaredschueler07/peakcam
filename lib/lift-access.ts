// ─────────────────────────────────────────────────────────────
// Which lifts in an operator feed show that the public is skiing.
//
// WHY. A lift feed lists everything a resort runs, not only ski lifts. Before
// public opening day the lifts turning are often ones that say nothing about
// skiing: Telluride's free town gondola ran every day from 2026-11-26 and read
// "1 of 17 open" for two weeks before the Dec 11 opening; Big White's free
// village gondola and its tube park lift sit in the same list; several feeds
// carry "(Ski School Only)" and "Admin Carpet" rows. Counting those as lifts
// open made a resort look open (scripts/operator-sync.ts stored Telluride's
// `feed_open` on Dec 5 from the town gondola alone).
//
// WHAT. classifyLift sorts one lift name into:
//   - "transport": a free or town people-mover (no lift ticket needed);
//   - "restricted": a lift the public cannot ride to ski (ski school only,
//     staff / admin, tubing, sightseeing-only);
//   - "beginner": a carpet or conveyor; public skiing, but a carpet alone
//     running is not an open mountain;
//   - "skiing": every other lift.
// Names are matched by pattern, not by a resort list, so a new feed is read
// the same way; lib/lift-access.test.ts pins every name seen in production on
// 2026-12-15. An unknown name counts as "skiing": the guards in
// lib/feed-opening.ts (two or more lifts, sustained readings, a public date
// already announced) carry the rest.
// Pure: lib/operators/liftie.ts uses it to keep stored lift counts to public
// lifts, and lib/feed-opening.ts to judge a verified opening.
// ─────────────────────────────────────────────────────────────

export type LiftAccess = "skiing" | "beginner" | "transport" | "restricted";

/** Free / town people-movers: they run before and after the ski season and need no lift ticket. */
const TRANSPORT_RES: readonly RegExp[] = [
  // "Free Gondola – Town to MV" (Telluride), "Lara’s Gondola (free access)" (Big White).
  // Not a bare "free": Vail's "Born Free Express #8" is a ski lift.
  /\bfree\s+(gondola|access|shuttle|lift|ride|tram)\b/i,
  /\(\s*free\b/i,
  /\bbreckconnect\b/i, // Breckenridge's town-to-base gondola
  /^\s*cabriolet\s*$/i, // Winter Park's parking-to-base people-mover
  /\bpeople ?mover\b/i,
  /\btown\b.*\b(gondola|tram)\b|\b(gondola|tram)\b.*\btown\b/i, // not Park City's "Town Lift", a ski lift
];

/** Lifts the public cannot ride to ski. */
const RESTRICTED_RES: readonly RegExp[] = [
  /\b(ski|ride|ski\s*\/\s*ride|snowsports?|snow sports?)\s+school\s+only\b/i, // "Wonder Carpet (Ski School Only)"
  // A ski-school lift named for the school, "only" or not ("Mid-Station Ski School", Keystone): its status page
  // doesn't say the public may ride it, so it never counts as public skiing. A named carpet or conveyor
  // ("Ski School Carpet") stays a beginner lift, which never verifies an opening either. Not "Schoolhouse Lift".
  /\b(ski|ride|snowsports?|snow sports?)(\s*(\/|&|and)\s*ride)?\s+school\b(?!.*\b(carpet|conveyor)s?\b)/i,
  /\blessons?\s+only\b/i,
  /\buphill\b/i, // "Uphill Access Routes" (Bogus Basin): skinning routes, not a lift
  /^\s*terrain parks?\s*$/i, // Bogus Basin's park status line, not a lift ("Soli Parks Tow" stays a lift)
  /\bbike park\b/i, // "South Quad - Bike Park": summer
  /^[^\p{L}\p{N}]*$/u, // a name with no letters or digits ("*", China Peak)
  /\b(staff|employee|admin)\b/i, // "Admin Carpet 1"
  // Tubing, not Mt. Bachelor's "Lava Tube" chair.
  /\btubing\b|\btube\s+(park|lift)\b/i, // "Tubing Carpet", "Tube Park Lift", "Bubly Tube Park", "Tube Lift"
  /\bsightseeing\b|\bscenic\b|\bfoot passengers?\b|\bgondola ride\b/i, // "Cloudsplitter Gondola Ride | Winter"
  /\(\s*summer\s*\)/i, // "Pine Marten (Summer)"
  /\bmountain coaster\b|\bgiant swing\b|\bzip ?line\b/i,
];

/** Carpets and conveyors: public skiing, but not an open mountain on their own. */
const BEGINNER_RES: readonly RegExp[] = [/\bcarpet\b/i, /\bconveyor\b/i, /\bbeginner area\b/i, /\bmagic carpet\b/i, /\bsunkid\b/i, /\brope tow\b/i];

export function classifyLift(name: string): LiftAccess {
  if (RESTRICTED_RES.some((re) => re.test(name))) return "restricted";
  if (TRANSPORT_RES.some((re) => re.test(name))) return "transport";
  if (BEGINNER_RES.some((re) => re.test(name))) return "beginner";
  return "skiing";
}

/** True for lifts a member of the public rides to ski (skiing and beginner lifts). */
export function isPublicSkiLift(name: string): boolean {
  const access = classifyLift(name);
  return access === "skiing" || access === "beginner";
}

export interface PublicLiftCounts {
  /** Public ski lifts (skiing + beginner) reported open. */
  open: number;
  /** Of those, lifts that are not carpets or conveyors. */
  skiingOpen: number;
  /** Public ski lifts listed, whatever their state. */
  total: number;
  /** Lifts left out as transport or restricted, by name. */
  excluded: string[];
}

/**
 * Counts from a feed's per-lift map (`{ name: state }`), public ski lifts
 * only. Null when the map is missing or empty: the caller then has only the
 * feed's own totals and must say so.
 */
export function publicLiftCounts(lifts: Record<string, unknown> | null | undefined): PublicLiftCounts | null {
  if (!lifts || typeof lifts !== "object") return null;
  const entries = Object.entries(lifts).filter(([, state]) => typeof state === "string");
  if (!entries.length) return null;
  const counts: PublicLiftCounts = { open: 0, skiingOpen: 0, total: 0, excluded: [] };
  for (const [name, state] of entries) {
    const access = classifyLift(name);
    if (access === "transport" || access === "restricted") {
      counts.excluded.push(name);
      continue;
    }
    counts.total++;
    if (state === "open") {
      counts.open++;
      if (access === "skiing") counts.skiingOpen++;
    }
  }
  return counts;
}
