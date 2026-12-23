// ─────────────────────────────────────────────────────────────
// The IANA time zone a resort's calendar day runs on.
//
// `resorts` carries no time-zone column, so the zone is derived from the
// state / province / country code the row does carry, with longitude as the
// tie-breaker inside the two split states in the catalogue (Idaho's
// panhandle is Pacific, the rest Mountain). Pure: lib/conditions-contract.ts
// uses it to decide what "today" means at the resort when it derives the
// operating status, and the tests pin the mapping.
// ─────────────────────────────────────────────────────────────

export interface TimeZoneResort {
  state: string;
  country: string;
  lng: number;
  /** Needed to split Idaho and BC; optional so older callers still compile. */
  lat?: number | null;
  /** Optional explicit resort slug for BC permanent-MDT matches when lat is absent. */
  slug?: string | null;
}

const BY_STATE: Record<string, string> = {
  // US Alaska
  AK: "America/Anchorage",
  // US Mountain
  CO: "America/Denver",
  UT: "America/Denver",
  WY: "America/Denver",
  MT: "America/Denver",
  NM: "America/Denver",
  // Arizona keeps standard time all year.
  AZ: "America/Phoenix",
  // US Pacific
  CA: "America/Los_Angeles",
  NV: "America/Los_Angeles",
  OR: "America/Los_Angeles",
  WA: "America/Los_Angeles",
  // US Central
  WI: "America/Chicago",
  MN: "America/Chicago",
  MO: "America/Chicago",
  // US Eastern
  VT: "America/New_York",
  NH: "America/New_York",
  ME: "America/New_York",
  NY: "America/New_York",
  MA: "America/New_York",
  PA: "America/New_York",
  NJ: "America/New_York",
  OH: "America/New_York",
  VA: "America/New_York",
  MD: "America/New_York",
  WV: "America/New_York",
  MI: "America/New_York",
  NC: "America/New_York",
  IN: "America/Indiana/Indianapolis",
  // Canada
  AB: "America/Edmonton",
  ON: "America/Toronto",
  QC: "America/Toronto",
  NB: "America/Halifax",
  NS: "America/Halifax",
  NL: "America/St_Johns",
  // The Andes rows store the country name in `state`.
  Chile: "America/Santiago",
  Argentina: "America/Argentina/Buenos_Aires",
};

const BY_COUNTRY: Record<string, string> = {
  CL: "America/Santiago",
  AR: "America/Argentina/Buenos_Aires",
};

/**
 * Idaho north of this latitude (the panhandle, north of the Salmon River:
 * Schweitzer, Silver Mountain, Lookout Pass) is on Pacific time; the rest,
 * including Brundage, Tamarack and Bogus Basin in the west, is on Mountain time.
 */
const IDAHO_PACIFIC_NORTH_OF_LAT = 45.5;
/** Without a latitude: the old longitude split, which is wrong for south-west Idaho. */
const IDAHO_PACIFIC_WEST_OF_LNG = -115.5;

/** South Dakota west of -100.5 longitude (Terry Peak / Black Hills) is Mountain; the rest is Central. */
const SD_MOUNTAIN_WEST_OF_LNG = -100.5;

/**
 * BC communities that adopted permanent Mountain Daylight Time (UTC-6,
 * matching America/Edmonton in updated tzdata); the rest of BC stays on
 * America/Vancouver:
 * - RDEK (Fernie, Kimberley, Panorama, Aug 14): https://engage.rdek.bc.ca/timechange
 * - Town of Golden / Kicking Horse (Sep 22, overriding earlier vote): https://www.golden.ca/town-hall/news-notices/council-reconsiders-supports-permanent-mountain-daylight-time-utc-6-golden
 */
const BC_MOUNTAIN_SLUGS = new Set(["fernie", "kicking-horse", "kimberley", "panorama"]);

const BC_MOUNTAIN_BOXES: readonly { minLat: number; maxLat: number; minLng: number; maxLng: number }[] = [
  // East Kootenay / RDEK: Fernie, Kimberley, Panorama (excludes Creston and West Kootenay / Whitewater).
  { minLat: 49.2, maxLat: 50.8, minLng: -116.45, maxLng: -114.4 },
  // Golden / Kicking Horse (excludes Revelstoke, Rogers Pass, and lower-latitude resorts at this longitude).
  { minLat: 51.1, maxLat: 51.5, minLng: -117.25, maxLng: -116.7 },
];

function isBcMountainResort(resort: TimeZoneResort): boolean {
  const slug = resort.slug?.trim();
  if (slug && BC_MOUNTAIN_SLUGS.has(slug)) return true;
  const { lat, lng } = resort;
  if (lat == null || !Number.isFinite(lat) || !Number.isFinite(lng)) return false;
  return BC_MOUNTAIN_BOXES.some((b) => lat >= b.minLat && lat <= b.maxLat && lng >= b.minLng && lng <= b.maxLng);
}

/** A longitude-only fallback for a code the table does not know. */
function byLongitude(lng: number): string {
  if (lng < -114) return "America/Los_Angeles";
  if (lng < -100) return "America/Denver";
  if (lng < -85) return "America/Chicago";
  return "America/New_York";
}

export function resortTimeZone(resort: TimeZoneResort): string {
  const state = (resort.state ?? "").trim();
  if (state === "ID") {
    const pacific = resort.lat != null && Number.isFinite(resort.lat) ? resort.lat > IDAHO_PACIFIC_NORTH_OF_LAT : resort.lng < IDAHO_PACIFIC_WEST_OF_LNG;
    return pacific ? "America/Los_Angeles" : "America/Denver";
  }
  if (state === "SD") return resort.lng < SD_MOUNTAIN_WEST_OF_LNG ? "America/Denver" : "America/Chicago";
  if (state === "BC") return isBcMountainResort(resort) ? "America/Edmonton" : "America/Vancouver";
  if (BY_STATE[state]) return BY_STATE[state];
  if (BY_COUNTRY[resort.country]) return BY_COUNTRY[resort.country];
  return byLongitude(resort.lng);
}

const VANCOUVER_FIXED_FROM_MS = Date.UTC(2026, 2, 8, 10); // 2026-03-08T10:00:00Z
const EDMONTON_FIXED_FROM_MS = Date.UTC(2026, 2, 8, 9); // 2026-03-08T09:00:00Z

/**
 * Browsers and jobs with older time zone data still turn clocks back in November.
 * IANA Etc/GMT names use a reversed sign, so Etc/GMT+7 means UTC−7.
 * Permanent offsets: BC https://news.gov.bc.ca/releases/2026AG0013-000209
 * and AB https://www.alberta.ca/albertas-new-time-system-abt.
 * Public IANA names from resortTimeZone stay untouched.
 */
export function resortClockZone(instant: Date, timeZone: string): string {
  const ms = instant.getTime();
  if (timeZone === "America/Vancouver" && ms >= VANCOUVER_FIXED_FROM_MS) return "Etc/GMT+7";
  if (timeZone === "America/Edmonton" && ms >= EDMONTON_FIXED_FROM_MS) return "Etc/GMT+6";
  return timeZone;
}

const DAY_FORMATS = new Map<string, Intl.DateTimeFormat>();

/** The YYYY-MM-DD calendar day of `instant` in `timeZone`. */
export function localDay(instant: Date, timeZone: string): string {
  const zone = resortClockZone(instant, timeZone);
  let fmt = DAY_FORMATS.get(zone);
  if (!fmt) {
    // en-CA prints YYYY-MM-DD; the parts are reassembled by type anyway so the
    // output never depends on the locale's separator.
    fmt = new Intl.DateTimeFormat("en-CA", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
    DAY_FORMATS.set(zone, fmt);
  }
  const parts = fmt.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPart["type"]) => parts.find((p) => p.type === type)?.value ?? "";
  return `${part("year")}-${part("month")}-${part("day")}`;
}

/** The resort's calendar day for `instant`: what "today" means where the lifts are. */
export function resortLocalDay(resort: TimeZoneResort, instant: Date): string {
  return localDay(instant, resortTimeZone(resort));
}
