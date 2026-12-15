import { test } from "node:test";
import assert from "node:assert";
import {
  analyticsOptedOut,
  LAST_PAID_TOUCH_KEY,
  LAST_PAID_TOUCH_TTL_MS,
  landingRoute,
  lastPaidTouchProperties,
  parsePaidTouch,
  readLastPaidTouch,
  rememberPaidTouch,
} from "./utm-attribution";

// Synthetic URLs and in-memory storage only. `false` as the last argument
// pins "not opted out" so the host's own privacy settings can't leak in.

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

const T0 = Date.parse("2026-12-21T15:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const META_V1 =
  "https://www.peakcam.io/ski-cams/colorado?utm_source=facebook&utm_medium=paid&utm_campaign=co-test-w51&utm_content=v1-livecams&utm_term=powder&fbclid=IwAR0synthetic";
const GOOGLE_V2 =
  "https://www.peakcam.io/alerts?utm_source=google&utm_medium=cpc&utm_campaign=co-test-w51&utm_content=v2-powderalert&gclid=Cj0synthetic";
const NEWSLETTER = "https://www.peakcam.io/snow-report/colorado?utm_source=newsletter&utm_medium=email&utm_campaign=storm-dec";
const ORGANIC_SOCIAL = "https://www.peakcam.io/?utm_source=facebook&utm_medium=social&utm_campaign=page-post";

// ── What gets stored ─────────────────────────────────────────────────────────

test("a paid Meta landing keeps only allowlisted fields, the route and the network", () => {
  const touch = parsePaidTouch(META_V1, T0);
  assert.deepStrictEqual(touch, {
    landing: "/ski-cams/*",
    click_type: "meta",
    at: T0,
    utm_source: "facebook",
    utm_medium: "paid",
    utm_campaign: "co-test-w51",
    utm_content: "v1-livecams",
  });
  const json = JSON.stringify(touch);
  for (const absent of ["utm_term", "powder", "IwAR0synthetic", "colorado"]) {
    assert.ok(!json.includes(absent), `must not store ${absent}`);
  }
});

test("utm_term is never stored or sent", () => {
  const storage = memoryStorage();
  rememberPaidTouch(GOOGLE_V2 + "&utm_term=best+ski+cams+near+me", T0, storage, false);
  assert.ok(!(storage.getItem(LAST_PAID_TOUCH_KEY) ?? "").includes("term"));
  const props = lastPaidTouchProperties(T0, storage, false);
  assert.ok(!Object.keys(props).some((k) => k.includes("term")));
});

test("click id values are never stored, only the ad network", () => {
  const storage = memoryStorage();
  rememberPaidTouch(GOOGLE_V2, T0, storage, false);
  const stored = storage.getItem(LAST_PAID_TOUCH_KEY) ?? "";
  assert.ok(!stored.includes("Cj0synthetic"));
  assert.strictEqual(lastPaidTouchProperties(T0, storage, false).last_paid_touch_click_type, "google");
});

test("landing paths are reduced to allowlisted routes; tokens and free segments become other", () => {
  assert.strictEqual(landingRoute("/"), "/");
  assert.strictEqual(landingRoute("/alerts"), "/alerts");
  assert.strictEqual(landingRoute("/alerts/"), "/alerts");
  assert.strictEqual(landingRoute("/ski-cams/colorado"), "/ski-cams/*");
  assert.strictEqual(landingRoute("/snow-report/utah"), "/snow-report/*");
  assert.strictEqual(landingRoute("/resorts/vail"), "/resorts/*");
  assert.strictEqual(landingRoute("/alerts/feed/0f3a9c1e2b7d4a58"), "other");
  assert.strictEqual(landingRoute("/alerts/manage"), "other");
  assert.strictEqual(landingRoute("/ski-cams/colorado/extra"), "other");
  assert.strictEqual(landingRoute("/u/me@example.com"), "other");
  assert.strictEqual(landingRoute("/auth/callback"), "other");
  const touch = parsePaidTouch("/alerts/feed/0f3a9c1e2b7d4a58?utm_source=google&utm_medium=cpc", T0);
  assert.strictEqual(touch?.landing, "other");
  assert.ok(!JSON.stringify(touch).includes("0f3a9c1e"));
});

test("unsafe or oversized values are dropped, emails never stored", () => {
  const touch = parsePaidTouch(`/alerts?utm_source=google&utm_medium=cpc&utm_content=me%40example.com&utm_campaign=${"x".repeat(200)}`, T0);
  assert.strictEqual(touch?.utm_content, undefined);
  assert.strictEqual(touch?.utm_campaign, "x".repeat(80));
});

test("parameter names match case-insensitively", () => {
  assert.strictEqual(parsePaidTouch("/alerts?UTM_Source=google&UTM_Medium=CPC", T0)?.utm_source, "google");
});

// ── Paid vs organic, newsletter and direct ───────────────────────────────────

test("direct visits are not a touch, write nothing and add no properties", () => {
  const storage = memoryStorage();
  assert.strictEqual(rememberPaidTouch("https://www.peakcam.io/", T0, storage, false), null);
  assert.strictEqual(storage.data.size, 0);
  assert.deepStrictEqual(lastPaidTouchProperties(T0, storage, false), {});
});

test("organic, newsletter and fbclid-only visits are never stored on their own", () => {
  const storage = memoryStorage();
  for (const href of [
    NEWSLETTER,
    ORGANIC_SOCIAL,
    "/?utm_source=google&utm_medium=organic",
    "/?utm_source=facebook",
    "/ski-cams/colorado?fbclid=IwAR0organicshare",
    "/alerts?utm_source=google&utm_medium=me%40example.com&gclid=Cj0synthetic",
  ]) {
    assert.strictEqual(rememberPaidTouch(href, T0, storage, false), null, href);
  }
  assert.strictEqual(storage.data.size, 0);
});

test("a Google click id with no utm_medium counts as paid", () => {
  assert.strictEqual(parsePaidTouch("/alerts?gclid=Cj0synthetic", T0)?.click_type, "google");
  assert.strictEqual(parsePaidTouch("/alerts?wbraid=synthetic", T0)?.click_type, "google");
});

test("organic and newsletter visits do not overwrite a live paid touch", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  rememberPaidTouch(NEWSLETTER, T0 + HOUR, storage, false);
  rememberPaidTouch(ORGANIC_SOCIAL, T0 + 2 * HOUR, storage, false);
  rememberPaidTouch("https://www.peakcam.io/", T0 + 3 * HOUR, storage, false);
  const props = lastPaidTouchProperties(T0 + 4 * HOUR, storage, false);
  assert.strictEqual(props.last_paid_touch_utm_source, "facebook");
  assert.strictEqual(props.last_paid_touch_utm_content, "v1-livecams");
  assert.strictEqual(props.last_paid_touch_age_hours, 4);
});

test("a newer paid click replaces the older one (last paid touch wins)", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  rememberPaidTouch(GOOGLE_V2, T0 + HOUR, storage, false);
  const touch = readLastPaidTouch(T0 + 2 * HOUR, storage);
  assert.strictEqual(touch?.utm_source, "google");
  assert.strictEqual(touch?.landing, "/alerts");
});

// ── Repeat visits ────────────────────────────────────────────────────────────

test("in-site page views and the auth round trip leave the paid touch unchanged", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  const before = storage.getItem(LAST_PAID_TOUCH_KEY);
  for (let i = 1; i <= 20; i++) rememberPaidTouch(`/resorts/vail?tab=${i}`, T0 + i * 1000, storage, false);
  rememberPaidTouch("/auth/callback?code=synthetic&next=%2Ffavorites", T0 + 30_000, storage, false);
  rememberPaidTouch("/favorites?welcome=signup", T0 + 31_000, storage, false);
  assert.strictEqual(storage.getItem(LAST_PAID_TOUCH_KEY), before);
});

test("re-landing from the same ad refreshes the window without duplicating", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  rememberPaidTouch(META_V1, T0 + 5 * DAY, storage, false);
  assert.strictEqual(storage.data.size, 1);
  const props = lastPaidTouchProperties(T0 + 10 * DAY, storage, false);
  assert.strictEqual(props.last_paid_touch_utm_content, "v1-livecams");
  assert.strictEqual(props.last_paid_touch_age_hours, 5 * 24);
});

// ── Expiry ───────────────────────────────────────────────────────────────────

test("the paid window is exactly 7 days", () => {
  assert.strictEqual(LAST_PAID_TOUCH_TTL_MS, 7 * DAY);
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  assert.strictEqual(lastPaidTouchProperties(T0 + 7 * DAY, storage, false).last_paid_touch_age_hours, 7 * 24);
  assert.deepStrictEqual(lastPaidTouchProperties(T0 + 7 * DAY + 1, storage, false), {});
  assert.strictEqual(readLastPaidTouch(T0 + 8 * DAY, storage), null);
});

test("a touch stored in the future (clock skew) is ignored", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  assert.deepStrictEqual(lastPaidTouchProperties(T0 - 1, storage, false), {});
});

test("after expiry, an organic visit still doesn't create a touch", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  rememberPaidTouch(NEWSLETTER, T0 + 8 * DAY, storage, false);
  assert.deepStrictEqual(lastPaidTouchProperties(T0 + 8 * DAY, storage, false), {});
});

// ── Do Not Track and opt-out ─────────────────────────────────────────────────

test("Do Not Track and Global Privacy Control count as opt-out", () => {
  assert.strictEqual(analyticsOptedOut({ doNotTrack: "1" }, undefined), true);
  assert.strictEqual(analyticsOptedOut(undefined, { doNotTrack: "1" }), true);
  assert.strictEqual(analyticsOptedOut({ globalPrivacyControl: true }, undefined), true);
  assert.strictEqual(analyticsOptedOut({ doNotTrack: "0", globalPrivacyControl: false }, { doNotTrack: null }), false);
  assert.strictEqual(analyticsOptedOut(undefined, undefined), false);
});

test("opted-out visitors get nothing stored and no properties", () => {
  const storage = memoryStorage();
  assert.strictEqual(rememberPaidTouch(META_V1, T0, storage, true), null);
  assert.strictEqual(storage.data.size, 0);
  assert.deepStrictEqual(lastPaidTouchProperties(T0, storage, true), {});
});

test("opting out later clears a paid touch stored before the opt-out", () => {
  const storage = memoryStorage();
  rememberPaidTouch(META_V1, T0, storage, false);
  assert.ok(storage.data.has(LAST_PAID_TOUCH_KEY));
  rememberPaidTouch("https://www.peakcam.io/alerts", T0 + 1000, storage, true);
  assert.strictEqual(storage.data.has(LAST_PAID_TOUCH_KEY), false);
  assert.deepStrictEqual(lastPaidTouchProperties(T0 + 2000, storage, false), {});
});

// ── Tampered or broken storage ───────────────────────────────────────────────

test("tampered storage is rebuilt from allowlisted fields only", () => {
  const storage = memoryStorage();
  storage.setItem(LAST_PAID_TOUCH_KEY, "{not json");
  assert.strictEqual(readLastPaidTouch(T0, storage), null);
  storage.setItem(
    LAST_PAID_TOUCH_KEY,
    JSON.stringify({
      at: T0,
      utm_source: "facebook",
      utm_medium: "paid",
      utm_term: "secret",
      landing: "/alerts/feed/0f3a9c1e2b7d4a58",
      click_type: "IwAR0synthetic",
      email: "me@example.com",
    }),
  );
  const props = lastPaidTouchProperties(T0, storage, false);
  assert.deepStrictEqual(props, {
    last_paid_touch_landing: "other",
    last_paid_touch_age_hours: 0,
    last_paid_touch_utm_source: "facebook",
    last_paid_touch_utm_medium: "paid",
  });
});

test("a stored non-paid touch is ignored", () => {
  const storage = memoryStorage();
  storage.setItem(LAST_PAID_TOUCH_KEY, JSON.stringify({ at: T0, utm_source: "newsletter", utm_medium: "email", landing: "/", click_type: null }));
  assert.strictEqual(readLastPaidTouch(T0, storage), null);
});

test("storage that throws never breaks tracking", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
    removeItem: () => {
      throw new Error("blocked");
    },
  };
  assert.ok(rememberPaidTouch(META_V1, T0, broken, false));
  assert.strictEqual(rememberPaidTouch(META_V1, T0, broken, true), null);
  assert.strictEqual(readLastPaidTouch(T0, broken), null);
  assert.deepStrictEqual(lastPaidTouchProperties(T0, null, false), {});
});

// ── Known gap: confirmation opened in a different browser ───────────────────
// See docs/attribution-cross-browser-gap.md. An account confirmation link
// opened in another browser (mail-app webview, second device) lands with an
// empty localStorage, so AUTH_SIGNUP_COMPLETED fires there unattributed. These
// tests pin today's behaviour and, above all, that the auth round trip never
// leaks credentials or an address into attribution storage. When the proposed
// fix lands, the first assertion flips and this test is updated with it.

test("known gap: a confirmation in a second browser carries no paid touch", () => {
  const signupBrowser = memoryStorage();
  const confirmBrowser = memoryStorage();
  rememberPaidTouch(META_V1, T0, signupBrowser, false);
  rememberPaidTouch("https://www.peakcam.io/auth/callback?token_hash=synthetic&type=signup&next=%2Ffavorites", T0 + 600_000, confirmBrowser, false);
  rememberPaidTouch("https://www.peakcam.io/favorites?welcome=signup", T0 + 601_000, confirmBrowser, false);
  assert.deepStrictEqual(lastPaidTouchProperties(T0 + 602_000, confirmBrowser, false), {});
  assert.strictEqual(lastPaidTouchProperties(T0 + 602_000, signupBrowser, false).last_paid_touch_utm_content, "v1-livecams");
});

test("auth round-trip URLs never put codes, hashes or addresses into storage", () => {
  const storage = memoryStorage();
  rememberPaidTouch(
    "https://www.peakcam.io/auth/callback?code=secretcode&token_hash=secrethash&utm_source=google&utm_medium=cpc&utm_term=me%40example.com&next=%2Fa%40b.com",
    T0,
    storage,
    false,
  );
  const stored = storage.getItem(LAST_PAID_TOUCH_KEY) ?? "";
  assert.ok(stored, "the paid touch itself is kept");
  for (const secret of ["secretcode", "secrethash", "@", "example.com", "%40", "callback"]) {
    assert.ok(!stored.includes(secret), `stored attribution must not contain ${secret}`);
  }
});
