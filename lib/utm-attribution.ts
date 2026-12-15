// ─────────────────────────────────────────────────────────────
// Last paid touch for conversion events.
//
// PostHog keeps the *first* UTM a person ever arrived with ($initial_utm_*).
// A visitor who found PeakCam organically and later clicks an ad keeps the
// organic first touch, so a paid test read from person properties
// under-credits the ad. This module remembers the most recent *paid* campaign
// landing in first-party localStorage for 7 days (the PeakCam measurement
// plan's paid attribution window) and stamps it on the two conversion events
// (alert signup, account completion).
//
// Paid only: an organic, newsletter or email visit never replaces a live paid
// touch, and is never stored on its own. A landing is paid when utm_medium is
// one of PAID_MEDIUMS, or when it has no utm_medium but carries a Google ads
// click id (gclid / gbraid / wbraid, which Google adds only to ad clicks).
// fbclid alone is not paid: Facebook adds it to organic shares too.
//
// Dependency-free on purpose (no React, Next, PostHog or "@/" imports) so
// lib/utm-attribution.test.ts runs under plain `node --test`.
//
// Consent: nothing is stored or stamped when the visitor has opted out —
// Do Not Track (the signal PostHogProvider already honours), Global Privacy
// Control, or a PostHog opt-out passed in by the caller. Opting out also
// clears a touch stored earlier.
//
// Privacy: only four allowlisted campaign fields (utm_source, utm_medium,
// utm_campaign, utm_content), a landing *route* from a fixed allowlist, and
// which ad network's click id was present. Never utm_term, never a click id
// value, never a raw path: token-bearing paths such as /alerts/feed/<token>
// and any other free-form segment become "other". Values are length-capped
// and limited to a safe character set, so an email address can't be stored.
// ─────────────────────────────────────────────────────────────

export const LAST_PAID_TOUCH_KEY = "peakcam_last_paid_touch_v1";
/** A paid click older than this no longer gets credit (measurement plan). */
export const LAST_PAID_TOUCH_TTL_MS = 7 * 24 * 60 * 60 * 1000;

const CAMPAIGN_FIELDS = ["utm_source", "utm_medium", "utm_campaign", "utm_content"] as const;
type CampaignField = (typeof CAMPAIGN_FIELDS)[number];

/** utm_medium values that mark a paid click (compared lower-cased). */
export const PAID_MEDIUMS: ReadonlySet<string> = new Set([
  "paid",
  "cpc",
  "ppc",
  "cpm",
  "cpv",
  "display",
  "paid_social",
  "paidsocial",
  "paid-social",
  "paid_search",
  "paidsearch",
  "paid-search",
]);

export type ClickType = "google" | "meta";
const CLICK_TYPES: readonly ClickType[] = ["google", "meta"];
/** Click id parameter → ad network. Only the network is ever kept. */
const CLICK_IDS: ReadonlyArray<[string, ClickType]> = [
  ["gclid", "google"],
  ["gbraid", "google"],
  ["wbraid", "google"],
  ["fbclid", "meta"],
];

/** Landing pages kept as-is. Everything else collapses to a template or "other". */
const LANDING_EXACT: ReadonlySet<string> = new Set([
  "/",
  "/alerts",
  "/ski-cams",
  "/snow-report",
  "/map",
  "/compare",
  "/passes",
  "/opening-dates",
]);
/** Sections whose single child segment (a region or resort slug) is replaced by "*". */
const LANDING_SECTIONS: ReadonlySet<string> = new Set(["ski-cams", "snow-report", "resorts"]);
export const OTHER_LANDING = "other";

const MAX_VALUE_LENGTH = 80;
// Letters, digits and the separators campaign names actually use. "@" is
// excluded so an email address can never be stored as a campaign value.
const SAFE_VALUE = /^[A-Za-z0-9 _.,:+|{}()\-]+$/;

export interface PaidTouch {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  /** Allowlisted route, a section template such as "/ski-cams/*", or "other". */
  landing: string;
  click_type: ClickType | null;
  /** epoch ms of the landing */
  at: number;
}

function cleanValue(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().slice(0, MAX_VALUE_LENGTH);
  return value && SAFE_VALUE.test(value) ? value : undefined;
}

/** The landing route for `pathname`, never a free-form path. */
export function landingRoute(pathname: string): string {
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  if (LANDING_EXACT.has(path)) return path;
  const segments = path.split("/").filter(Boolean);
  if (segments.length === 2 && LANDING_SECTIONS.has(segments[0])) return `/${segments[0]}/*`;
  return OTHER_LANDING;
}

function cleanLanding(raw: unknown): string {
  if (typeof raw !== "string") return OTHER_LANDING;
  if (LANDING_EXACT.has(raw)) return raw;
  const m = /^\/([a-z-]+)\/\*$/.exec(raw);
  return m && LANDING_SECTIONS.has(m[1]) ? raw : OTHER_LANDING;
}

function cleanClickType(raw: unknown): ClickType | null {
  return (CLICK_TYPES as readonly unknown[]).includes(raw) ? (raw as ClickType) : null;
}

/**
 * True when a landing counts as a paid click. `medium` is the sanitised
 * utm_medium, "" when one was present but unusable, undefined when absent.
 */
export function isPaidTouch(medium: string | undefined, clickType: ClickType | null): boolean {
  if (medium !== undefined) return PAID_MEDIUMS.has(medium.toLowerCase());
  return clickType === "google";
}

/**
 * The paid touch carried by `href`, or null when the URL is not a paid
 * campaign landing (direct, organic, newsletter, email, fbclid-only shares).
 */
export function parsePaidTouch(href: string, now: number): PaidTouch | null {
  let url: URL;
  try {
    url = new URL(href, "https://www.peakcam.io");
  } catch {
    return null;
  }
  // Parameter names are matched case-insensitively (UTM_Source from some tools).
  const params = new Map<string, string>();
  url.searchParams.forEach((value, key) => {
    const k = key.toLowerCase();
    if (!params.has(k)) params.set(k, value);
  });

  const touch: PaidTouch = { landing: landingRoute(url.pathname), click_type: null, at: now };
  for (const field of CAMPAIGN_FIELDS) {
    const value = cleanValue(params.get(field));
    if (value) touch[field as CampaignField] = value;
  }
  for (const [key, type] of CLICK_IDS) {
    // Google wins when both are present: the list is in priority order.
    if (!touch.click_type && (params.get(key) ?? "").trim()) touch.click_type = type;
  }
  const rawMedium = params.get("utm_medium");
  const medium = touch.utm_medium ?? (rawMedium !== undefined && rawMedium.trim() ? "" : undefined);
  return isPaidTouch(medium, touch.click_type) ? touch : null;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

type PrivacySignals = { doNotTrack?: string | null; globalPrivacyControl?: boolean } | undefined;

/**
 * True when the browser asks not to be tracked: Do Not Track (navigator or
 * window, the same check PostHogProvider uses before init) or Global Privacy
 * Control. Sources are injectable for tests.
 */
export function analyticsOptedOut(
  nav: PrivacySignals = typeof navigator !== "undefined" ? (navigator as PrivacySignals) : undefined,
  win: PrivacySignals = typeof window !== "undefined" ? (window as unknown as PrivacySignals) : undefined,
): boolean {
  return nav?.doNotTrack === "1" || win?.doNotTrack === "1" || nav?.globalPrivacyControl === true;
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

function clearStored(storage: StorageLike) {
  try {
    storage.removeItem?.(LAST_PAID_TOUCH_KEY);
  } catch {
    // Best-effort.
  }
}

/** Remove any stored paid touch (used when consent is withdrawn). Never throws. */
export function clearPaidTouch(storage = defaultStorage()): void {
  if (storage) clearStored(storage);
}

/** The stored paid touch if it is well-formed and inside the 7-day window. */
export function readLastPaidTouch(now = Date.now(), storage = defaultStorage()): PaidTouch | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(LAST_PAID_TOUCH_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (typeof parsed.at !== "number") return null;
    const age = now - parsed.at;
    if (age < 0 || age > LAST_PAID_TOUCH_TTL_MS) return null;
    // Rebuilt from allowlisted fields only, so a tampered entry can't carry
    // utm_term, a raw path or a click id value into an event.
    const touch: PaidTouch = { landing: cleanLanding(parsed.landing), click_type: cleanClickType(parsed.click_type), at: parsed.at };
    for (const field of CAMPAIGN_FIELDS) {
      const value = cleanValue(parsed[field]);
      if (value) touch[field] = value;
    }
    return isPaidTouch(touch.utm_medium, touch.click_type) ? touch : null;
  } catch {
    return null;
  }
}

/**
 * Remember the paid touch in `href`, replacing an earlier paid one (the
 * newest paid click wins). Anything that is not a paid landing — direct,
 * organic, newsletter, in-site navigation, the /auth/callback round trip —
 * leaves the stored touch alone. Under an opt-out, stores nothing and clears
 * what is there. Never throws.
 */
export function rememberPaidTouch(
  href: string,
  now = Date.now(),
  storage = defaultStorage(),
  optedOut = analyticsOptedOut(),
): PaidTouch | null {
  if (optedOut) {
    if (storage) clearStored(storage);
    return null;
  }
  const touch = parsePaidTouch(href, now);
  if (!touch || !storage) return touch;
  try {
    storage.setItem(LAST_PAID_TOUCH_KEY, JSON.stringify(touch));
  } catch {
    // Storage full or blocked: attribution is best-effort.
  }
  return touch;
}

/**
 * Event properties for a conversion: `last_paid_touch_*` keys (never the bare
 * utm_* names, which PostHog reserves for its own first-touch handling), or
 * an empty object when there is no live paid touch or the visitor opted out.
 */
export function lastPaidTouchProperties(
  now = Date.now(),
  storage = defaultStorage(),
  optedOut = analyticsOptedOut(),
): Record<string, string | number> {
  if (optedOut) return {};
  const touch = readLastPaidTouch(now, storage);
  if (!touch) return {};
  const out: Record<string, string | number> = {
    last_paid_touch_landing: touch.landing,
    last_paid_touch_age_hours: Math.floor((now - touch.at) / 3_600_000),
  };
  for (const field of CAMPAIGN_FIELDS) {
    const value = touch[field];
    if (value) out[`last_paid_touch_${field}`] = value;
  }
  if (touch.click_type) out.last_paid_touch_click_type = touch.click_type;
  return out;
}
