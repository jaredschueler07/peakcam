// ─────────────────────────────────────────────────────────────
// Last-touch campaign attribution for conversion events.
//
// PostHog keeps the *first* UTM a person ever arrived with ($initial_utm_*,
// set once). A visitor who found PeakCam organically last month and now clicks
// a paid ad keeps the organic first touch, so a paid test read from person
// properties under-credits the ad. This module remembers the most recent
// campaign landing in first-party localStorage and stamps it on the conversion
// events (alert signup, account completion), so a paid test can be read
// last-touch without joining sessions.
//
// Dependency-free on purpose (no React, Next, PostHog or "@/" imports) so
// lib/utm-attribution.test.ts runs under plain `node --test`.
//
// Consent: PeakCam's only analytics opt-out is Do Not Track (the PostHog
// provider skips init under it). Under DNT this module stores nothing, clears
// any touch stored before the visitor opted out, and adds no properties.
//
// Privacy: only the five utm_* values, the landing path (query dropped) and
// whether a click id was present. Click id *values* (fbclid, gclid) are never
// stored. Values are length-capped and limited to a safe character set, so a
// hand-edited link cannot smuggle an email address or free text in.
// ─────────────────────────────────────────────────────────────

export const LAST_TOUCH_KEY = "peakcam_last_touch_v1";
/** A campaign click older than this no longer gets credit. */
export const LAST_TOUCH_TTL_MS = 30 * 24 * 60 * 60 * 1000;

const UTM_KEYS = ["utm_source", "utm_medium", "utm_campaign", "utm_content", "utm_term"] as const;
type UtmKey = (typeof UTM_KEYS)[number];
const CLICK_ID_KEYS = ["fbclid", "gclid", "gbraid", "wbraid"] as const;

const MAX_VALUE_LENGTH = 80;
// Letters, digits and the separators campaign names actually use. "@" is
// excluded so an email address can never be stored as a utm value.
const SAFE_VALUE = /^[A-Za-z0-9 _.,:+|{}()\-]+$/;

export interface LastTouch {
  utm_source?: string;
  utm_medium?: string;
  utm_campaign?: string;
  utm_content?: string;
  utm_term?: string;
  landing_path: string;
  click_id: "fbclid" | "gclid" | "gbraid" | "wbraid" | null;
  /** epoch ms of the landing */
  at: number;
}

const SAFE_PATH = /^\/[A-Za-z0-9\/_\-.]*$/;
const MAX_PATH_LENGTH = 200;

/** The landing path if it looks like one of the site's own routes, else "/". */
function cleanPath(raw: unknown): string {
  if (typeof raw !== "string") return "/";
  const path = raw.slice(0, MAX_PATH_LENGTH);
  return SAFE_PATH.test(path) ? path : "/";
}

function cleanClickId(raw: unknown): LastTouch["click_id"] {
  return (CLICK_ID_KEYS as readonly unknown[]).includes(raw) ? (raw as LastTouch["click_id"]) : null;
}

function cleanValue(raw: string | null): string | undefined {
  if (raw === null) return undefined;
  const value = raw.trim().slice(0, MAX_VALUE_LENGTH);
  return value && SAFE_VALUE.test(value) ? value : undefined;
}

/**
 * The campaign touch carried by `href`, or null when it carries none. A URL
 * counts as a campaign touch when it has a usable utm_source or a click id.
 */
export function parseCampaignTouch(href: string, now: number): LastTouch | null {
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

  const touch: LastTouch = { landing_path: cleanPath(url.pathname), click_id: null, at: now };
  for (const key of UTM_KEYS) {
    const value = cleanValue(params.get(key) ?? null);
    if (value) touch[key as UtmKey] = value;
  }
  for (const key of CLICK_ID_KEYS) {
    if ((params.get(key) ?? "").trim()) {
      touch.click_id = key;
      break;
    }
  }
  if (!touch.utm_source && !touch.click_id) return null;
  return touch;
}

interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem?(key: string): void;
}

type DntSource = { doNotTrack?: string | null } | undefined;

/**
 * True when the visitor has opted out of analytics with Do Not Track — the
 * same check PostHogProvider uses before init. Sources are injectable for
 * tests; by default they are the browser's navigator and window.
 */
export function analyticsOptedOut(
  nav: DntSource = typeof navigator !== "undefined" ? (navigator as DntSource) : undefined,
  win: DntSource = typeof window !== "undefined" ? (window as unknown as DntSource) : undefined,
): boolean {
  return nav?.doNotTrack === "1" || win?.doNotTrack === "1";
}

function clearStored(storage: StorageLike) {
  try {
    storage.removeItem?.(LAST_TOUCH_KEY);
  } catch {
    // Best-effort.
  }
}

function defaultStorage(): StorageLike | null {
  try {
    return typeof window !== "undefined" ? window.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Remember the campaign touch in `href`, replacing any earlier one. A page
 * view without campaign parameters leaves the stored touch alone, so the
 * credit survives the visitor clicking through the site (and the
 * /auth/callback round trip) until a conversion fires. Never throws.
 */
export function rememberCampaignTouch(
  href: string,
  now = Date.now(),
  storage = defaultStorage(),
  optedOut = analyticsOptedOut(),
): LastTouch | null {
  if (optedOut) {
    if (storage) clearStored(storage);
    return null;
  }
  const touch = parseCampaignTouch(href, now);
  if (!touch || !storage) return touch;
  try {
    storage.setItem(LAST_TOUCH_KEY, JSON.stringify(touch));
  } catch {
    // Storage full or blocked: attribution is best-effort.
  }
  return touch;
}

/** The stored touch if it is well-formed and younger than the TTL. */
export function readLastTouch(now = Date.now(), storage = defaultStorage()): LastTouch | null {
  if (!storage) return null;
  let raw: string | null;
  try {
    raw = storage.getItem(LAST_TOUCH_KEY);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LastTouch>;
    if (typeof parsed.at !== "number" || typeof parsed.landing_path !== "string") return null;
    const age = now - parsed.at;
    if (age < 0 || age > LAST_TOUCH_TTL_MS) return null;
    const touch: LastTouch = { landing_path: cleanPath(parsed.landing_path), click_id: cleanClickId(parsed.click_id), at: parsed.at };
    for (const key of UTM_KEYS) {
      const value = cleanValue(typeof parsed[key] === "string" ? (parsed[key] as string) : null);
      if (value) touch[key] = value;
    }
    return touch.utm_source || touch.click_id ? touch : null;
  } catch {
    return null;
  }
}

/**
 * Event properties for a conversion: `last_touch_*` keys (never the bare
 * utm_* names, which PostHog reserves for its own first-touch handling), or
 * an empty object when there is no live touch.
 */
export function lastTouchProperties(
  now = Date.now(),
  storage = defaultStorage(),
  optedOut = analyticsOptedOut(),
): Record<string, string | number> {
  if (optedOut) return {};
  const touch = readLastTouch(now, storage);
  if (!touch) return {};
  const out: Record<string, string | number> = {
    last_touch_landing_path: touch.landing_path,
    last_touch_age_hours: Math.floor((now - touch.at) / 3_600_000),
  };
  for (const key of UTM_KEYS) {
    const value = touch[key];
    if (value) out[`last_touch_${key}`] = value;
  }
  if (touch.click_id) out.last_touch_click_id = touch.click_id;
  return out;
}
