import { test } from "node:test";
import assert from "node:assert";
import {
  analyticsOptedOut,
  LAST_TOUCH_KEY,
  LAST_TOUCH_TTL_MS,
  lastTouchProperties,
  parseCampaignTouch,
  readLastTouch,
  rememberCampaignTouch,
} from "./utm-attribution";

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
const META_V1 =
  "https://www.peakcam.io/ski-cams/colorado?utm_source=facebook&utm_medium=paid&utm_campaign=co-test-w51&utm_content=v1-livecams&fbclid=IwAR0abc";

test("parses the pilot's Meta link into a touch without the click id value", () => {
  const touch = parseCampaignTouch(META_V1, T0);
  assert.deepStrictEqual(touch, {
    landing_path: "/ski-cams/colorado",
    click_id: "fbclid",
    at: T0,
    utm_source: "facebook",
    utm_medium: "paid",
    utm_campaign: "co-test-w51",
    utm_content: "v1-livecams",
  });
  assert.ok(!JSON.stringify(touch).includes("IwAR0abc"));
});

test("a URL with no campaign parameters is not a touch", () => {
  assert.strictEqual(parseCampaignTouch("https://www.peakcam.io/alerts?resort=vail", T0), null);
  assert.strictEqual(parseCampaignTouch("/snow-report/colorado", T0), null);
});

test("unsafe or oversized values are dropped, emails never stored", () => {
  const touch = parseCampaignTouch("/alerts?utm_source=facebook&utm_content=me%40example.com&utm_term=" + "x".repeat(200), T0);
  assert.strictEqual(touch?.utm_content, undefined);
  assert.strictEqual(touch?.utm_term, "x".repeat(80));
});

test("parameter names match case-insensitively", () => {
  assert.strictEqual(parseCampaignTouch("/alerts?UTM_Source=google&gclid=1", T0)?.utm_source, "google");
});

test("the touch persists across later non-campaign page views", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage);
  rememberCampaignTouch("https://www.peakcam.io/alerts", T0 + 60_000, storage);
  rememberCampaignTouch("https://www.peakcam.io/auth/callback?code=abc", T0 + 120_000, storage);
  const props = lastTouchProperties(T0 + 2 * 3_600_000, storage);
  assert.strictEqual(props.last_touch_utm_campaign, "co-test-w51");
  assert.strictEqual(props.last_touch_utm_content, "v1-livecams");
  assert.strictEqual(props.last_touch_landing_path, "/ski-cams/colorado");
  assert.strictEqual(props.last_touch_age_hours, 2);
  assert.strictEqual(props.last_touch_click_id, "fbclid");
});

test("a newer campaign landing replaces the older one (last touch wins)", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage);
  rememberCampaignTouch("/alerts?utm_source=google&utm_medium=paid&utm_campaign=co-test-w51&utm_content=v2-powderalert", T0 + 1000, storage);
  assert.strictEqual(readLastTouch(T0 + 2000, storage)?.utm_source, "google");
});

test("touches expire after the TTL", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage);
  assert.ok(readLastTouch(T0 + LAST_TOUCH_TTL_MS, storage));
  assert.strictEqual(readLastTouch(T0 + LAST_TOUCH_TTL_MS + 1, storage), null);
  assert.deepStrictEqual(lastTouchProperties(T0 + LAST_TOUCH_TTL_MS + 1, storage), {});
});

test("corrupt or tampered storage is ignored and re-sanitized", () => {
  const storage = memoryStorage();
  storage.setItem(LAST_TOUCH_KEY, "{not json");
  assert.strictEqual(readLastTouch(T0, storage), null);
  storage.setItem(LAST_TOUCH_KEY, JSON.stringify({ at: T0, landing_path: "/x", utm_source: "a@b.com", click_id: null }));
  assert.strictEqual(readLastTouch(T0, storage), null);
});

test("storage that throws never breaks tracking", () => {
  const broken = {
    getItem: () => {
      throw new Error("blocked");
    },
    setItem: () => {
      throw new Error("blocked");
    },
  };
  assert.ok(rememberCampaignTouch(META_V1, T0, broken));
  assert.strictEqual(readLastTouch(T0, broken), null);
  assert.deepStrictEqual(lastTouchProperties(T0, null), {});
});

// ── Direct visits ────────────────────────────────────────────────────────────

test("a direct visit with nothing stored adds no attribution properties", () => {
  const storage = memoryStorage();
  assert.strictEqual(rememberCampaignTouch("https://www.peakcam.io/", T0, storage, false), null);
  assert.strictEqual(storage.data.size, 0, "a direct visit writes nothing");
  assert.deepStrictEqual(lastTouchProperties(T0, storage, false), {});
});

test("a direct return visit keeps the earlier campaign credit", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage, false);
  rememberCampaignTouch("https://www.peakcam.io/", T0 + 3 * 86_400_000, storage, false);
  const props = lastTouchProperties(T0 + 3 * 86_400_000, storage, false);
  assert.strictEqual(props.last_touch_utm_content, "v1-livecams");
  assert.strictEqual(props.last_touch_age_hours, 72);
});

// ── Consent opt-out (Do Not Track) ───────────────────────────────────────────

test("Do Not Track is read from navigator or window", () => {
  assert.strictEqual(analyticsOptedOut({ doNotTrack: "1" }, undefined), true);
  assert.strictEqual(analyticsOptedOut(undefined, { doNotTrack: "1" }), true);
  assert.strictEqual(analyticsOptedOut({ doNotTrack: "0" }, { doNotTrack: null }), false);
  assert.strictEqual(analyticsOptedOut(undefined, undefined), false);
});

test("opted-out visitors get nothing stored and no properties", () => {
  const storage = memoryStorage();
  assert.strictEqual(rememberCampaignTouch(META_V1, T0, storage, true), null);
  assert.strictEqual(storage.data.size, 0);
  assert.deepStrictEqual(lastTouchProperties(T0, storage, true), {});
});

test("opting out later clears a touch stored before the opt-out", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage, false);
  assert.ok(storage.data.has(LAST_TOUCH_KEY));
  rememberCampaignTouch("https://www.peakcam.io/alerts", T0 + 1000, storage, true);
  assert.strictEqual(storage.data.has(LAST_TOUCH_KEY), false);
  assert.deepStrictEqual(lastTouchProperties(T0 + 2000, storage, false), {});
});

// ── Repeat visits ────────────────────────────────────────────────────────────

test("re-landing from the same ad refreshes the touch instead of duplicating it", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage, false);
  rememberCampaignTouch(META_V1, T0 + 20 * 86_400_000, storage, false);
  assert.strictEqual(storage.data.size, 1, "one stored touch, not a list");
  // Still credited 15 days after the second landing, 35 days after the first.
  const props = lastTouchProperties(T0 + 35 * 86_400_000, storage, false);
  assert.strictEqual(props.last_touch_utm_content, "v1-livecams");
  assert.strictEqual(props.last_touch_age_hours, 15 * 24);
});

test("many in-site page views after a landing leave exactly the landing touch", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage, false);
  const before = storage.getItem(LAST_TOUCH_KEY);
  for (let i = 1; i <= 20; i++) rememberCampaignTouch(`/resorts/vail?tab=${i}`, T0 + i * 1000, storage, false);
  assert.strictEqual(storage.getItem(LAST_TOUCH_KEY), before);
});

// ── Expiry boundary ──────────────────────────────────────────────────────────

test("expiry is exact at the TTL and a touch from the future is rejected", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(META_V1, T0, storage, false);
  assert.strictEqual(lastTouchProperties(T0 + LAST_TOUCH_TTL_MS, storage, false).last_touch_age_hours, 30 * 24);
  assert.deepStrictEqual(lastTouchProperties(T0 + LAST_TOUCH_TTL_MS + 1, storage, false), {});
  assert.deepStrictEqual(lastTouchProperties(T0 - 1, storage, false), {}, "clock skew: stored in the future");
});

test("tampered click id and landing path are sanitized on read", () => {
  const storage = memoryStorage();
  storage.setItem(
    LAST_TOUCH_KEY,
    JSON.stringify({ at: T0, landing_path: "/u/me@example.com", utm_source: "facebook", click_id: "IwAR0abc" }),
  );
  const touch = readLastTouch(T0, storage);
  assert.strictEqual(touch?.landing_path, "/");
  assert.strictEqual(touch?.click_id, null);
});

// ── Known gap: confirmation opened in a different browser ───────────────────
// See docs/attribution-cross-browser-gap.md. An account confirmation link
// opened in another browser (mail-app webview, second device) lands with an
// empty localStorage, so AUTH_SIGNUP_COMPLETED fires there unattributed. These
// tests pin today's behaviour and, above all, that the auth round trip never
// leaks credentials or an address into attribution storage. When the proposed
// fix lands, the first assertion flips and this test is updated with it.

test("known gap: a confirmation in a second browser carries no campaign touch", () => {
  const signupBrowser = memoryStorage();
  const confirmBrowser = memoryStorage();
  rememberCampaignTouch(META_V1, T0, signupBrowser, false);
  // The email link, opened elsewhere: token_hash verification, then the
  // redirect to the welcome marker. No utm_* ride along today.
  rememberCampaignTouch(
    "https://www.peakcam.io/auth/callback?token_hash=pkce_abc123&type=signup&next=%2Ffavorites",
    T0 + 600_000,
    confirmBrowser,
    false,
  );
  rememberCampaignTouch("https://www.peakcam.io/favorites?welcome=signup", T0 + 601_000, confirmBrowser, false);
  assert.deepStrictEqual(lastTouchProperties(T0 + 602_000, confirmBrowser, false), {});
  assert.strictEqual(lastTouchProperties(T0 + 602_000, signupBrowser, false).last_touch_utm_content, "v1-livecams");
});

test("auth round-trip URLs never put codes, hashes or addresses into storage", () => {
  const storage = memoryStorage();
  rememberCampaignTouch(
    "https://www.peakcam.io/auth/callback?code=secretcode&token_hash=secrethash&utm_source=facebook&utm_term=me%40example.com&next=%2Fa%40b.com",
    T0,
    storage,
    false,
  );
  const stored = storage.getItem(LAST_TOUCH_KEY) ?? "";
  for (const secret of ["secretcode", "secrethash", "@", "example.com", "%40"]) {
    assert.ok(!stored.includes(secret), `stored attribution must not contain ${secret}`);
  }
});
