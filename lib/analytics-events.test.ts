import { test } from "node:test";
import assert from "node:assert";
import posthog from "posthog-js";
import {
  EVENTS,
  attributionAllowed,
  notePageForAttribution,
  resetPendingAttribution,
  track,
  whenPostHogReady,
} from "./analytics-events";
import { LAST_PAID_TOUCH_KEY, rememberPaidTouch } from "./utm-attribution";

test("EVENTS has the required product event names", () => {
  assert.deepStrictEqual(EVENTS, {
    BROWSE_OPENED: "browse_opened",
    RESORT_VIEWED: "resort_viewed",
    RESORT_CARD_CLICKED: "resort_card_clicked",
    CAM_CLICKED: "cam_clicked",
    CAM_PLAYED: "cam_played",
    SEARCH_PERFORMED: "search_performed",
    FILTER_APPLIED: "filter_applied",
    ALERT_MODAL_OPENED: "alert_modal_opened",
    ALERT_SIGNUP_SUBMITTED: "alert_signup_submitted",
    ALERT_SIGNUP_SUCCEEDED: "alert_signup_succeeded",
    ALERT_CONFIRMED: "alert_confirmed",
    AUTH_SIGNUP_STARTED: "auth_signup_started",
    AUTH_SIGNUP_SUBMITTED: "auth_signup_submitted",
    AUTH_SIGNUP_COMPLETED: "auth_signup_completed",
    AUTH_CALLBACK_FAILED: "auth_callback_failed",
    AUTH_GATE_SHOWN: "auth_gate_shown",
    ACCOUNT_CTA_CLICKED: "account_cta_clicked",
    LINEUP_SELECTED: "lineup_selected",
    LINEUP_SAVED: "lineup_saved",
    LINEUP_SAVE_FAILED: "lineup_save_failed",
    FAVORITE_ADDED: "favorite_added",
    FAVORITE_REMOVED: "favorite_removed",
    CONDITION_VOTED: "condition_voted",
    DROP_IN_OPENED: "drop_in_opened",
    DROP_IN_LOAD_STARTED: "drop_in_load_started",
    DROP_IN_READY: "drop_in_ready",
    DROP_IN_STARTED: "drop_in_started",
    DROP_IN_CONTROL_ACTIVATED: "drop_in_control_activated",
    DROP_IN_POINTER_LOCK_RESULT: "drop_in_pointer_lock_result",
    DROP_IN_FAILED: "drop_in_failed",
    DROP_IN_TERRAIN_FALLBACK: "drop_in_terrain_fallback",
    DROP_IN_PERFORMANCE: "drop_in_performance",
    OPENING_ALERT_SELECTED: "opening_alert_selected",
  });
});

// ── Queue-before-init behaviour ──────────────────────────────────────────────
// `track()` and `whenPostHogReady()` key off posthog-js's `__loaded` flag, which
// init() sets synchronously. These tests drive that flag directly so the SDK
// never actually initialises (no network, no storage).

type Loaded = { __loaded?: boolean; has_opted_out_capturing?: () => boolean };
const ph = posthog as unknown as Loaded;

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Browser-ish globals + a stubbed capture, restored after `fn`. */
async function withBrowserPostHog(
  fn: (calls: Array<[string, Record<string, unknown> | undefined]>) => Promise<void>
) {
  const g = globalThis as { window?: object };
  const hadWindow = Object.prototype.hasOwnProperty.call(globalThis, "window");
  const prevWindow = g.window;
  const prevKey = process.env.NEXT_PUBLIC_POSTHOG_KEY;
  const prevLoaded = ph.__loaded;
  const originalCapture = posthog.capture;
  const originalOptedOut = ph.has_opted_out_capturing;
  const calls: Array<[string, Record<string, unknown> | undefined]> = [];

  g.window = {};
  resetPendingAttribution();
  // A consenting visitor by default; tests that need an opt-out override this.
  ph.has_opted_out_capturing = () => false;
  process.env.NEXT_PUBLIC_POSTHOG_KEY = "phc_test_key_for_unit";
  ph.__loaded = false;
  posthog.capture = ((event: string, properties?: Record<string, unknown>) => {
    calls.push([event, properties]);
  }) as typeof posthog.capture;

  try {
    await fn(calls);
  } finally {
    posthog.capture = originalCapture;
    ph.has_opted_out_capturing = originalOptedOut;
    resetPendingAttribution();
    ph.__loaded = prevLoaded;
    if (prevKey === undefined) Reflect.deleteProperty(process.env, "NEXT_PUBLIC_POSTHOG_KEY");
    else process.env.NEXT_PUBLIC_POSTHOG_KEY = prevKey;
    if (hadWindow) g.window = prevWindow;
    else Reflect.deleteProperty(g, "window");
  }
}

test("track() holds events until posthog is loaded, then drains them in order", async () => {
  await withBrowserPostHog(async (calls) => {
    track(EVENTS.RESORT_VIEWED, { resort_slug: "breckenridge" });
    track(EVENTS.CAM_CLICKED, { resort_slug: "breckenridge", cam_name: "Peak 8" });
    await sleep(50);
    assert.equal(calls.length, 0, "nothing may reach capture before init()");

    ph.__loaded = true;
    await sleep(250);
    assert.deepStrictEqual(calls, [
      ["resort_viewed", { resort_slug: "breckenridge" }],
      ["cam_clicked", { resort_slug: "breckenridge", cam_name: "Peak 8" }],
    ]);

    // Once loaded, captures are synchronous.
    track(EVENTS.SEARCH_PERFORMED, { query: "vail", result_count: 1 });
    assert.equal(calls.length, 3);
    assert.equal(calls[2][0], "search_performed");
  });
});

test("whenPostHogReady() defers the task until loaded and honours cancellation", async () => {
  await withBrowserPostHog(async () => {
    let ran = 0;
    let cancelledRan = 0;
    const cancel = whenPostHogReady(() => { cancelledRan += 1; });
    whenPostHogReady(() => { ran += 1; });
    cancel();
    await sleep(50);
    assert.equal(ran, 0);

    ph.__loaded = true;
    await sleep(250);
    assert.equal(ran, 1, "deferred task runs once the SDK is loaded");
    assert.equal(cancelledRan, 0, "cancelled task never runs");

    // Already loaded: runs synchronously.
    whenPostHogReady(() => { ran += 1; });
    assert.equal(ran, 2);
  });
});

test("track() is a no-op on the server", () => {
  const originalCapture = posthog.capture;
  let captured = 0;
  posthog.capture = (() => { captured += 1; }) as typeof posthog.capture;
  try {
    assert.equal(typeof window, "undefined");
    track(EVENTS.BROWSE_OPENED);
    assert.equal(captured, 0);
  } finally {
    posthog.capture = originalCapture;
  }
});

test("registration mirrors once while alert tracking leaves Lead to the existing first-success latch", async () => {
  // The Meta mirror is env-gated (lib/meta-pixel.ts); enable it for this test.
  const previousPixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  process.env.NEXT_PUBLIC_META_PIXEL_ID = "910818501790206";
  try {
    await withBrowserPostHog(async (posthogCalls) => {
      ph.__loaded = true;
      const pixelCalls: unknown[][] = [];
      window.fbq = (...args: unknown[]) => { pixelCalls.push(args); };
      track(EVENTS.AUTH_SIGNUP_COMPLETED);
      track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { repeat_in_browser: false });
      track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { repeat_in_browser: true });
      track(EVENTS.BROWSE_OPENED);
      assert.deepStrictEqual(pixelCalls, [["track", "CompleteRegistration", undefined]]);
      assert.equal(posthogCalls.length, 4);
    });
  } finally {
    if (previousPixelId === undefined) Reflect.deleteProperty(process.env, "NEXT_PUBLIC_META_PIXEL_ID");
    else process.env.NEXT_PUBLIC_META_PIXEL_ID = previousPixelId;
  }
});

test("the Meta mirror stays silent when the pixel is not configured", async () => {
  const previousPixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  Reflect.deleteProperty(process.env, "NEXT_PUBLIC_META_PIXEL_ID");
  try {
    await withBrowserPostHog(async (posthogCalls) => {
      ph.__loaded = true;
      const pixelCalls: unknown[][] = [];
      window.fbq = (...args: unknown[]) => { pixelCalls.push(args); };
      track(EVENTS.AUTH_SIGNUP_COMPLETED);
      assert.deepStrictEqual(pixelCalls, []);
      assert.equal(posthogCalls.length, 1);
    });
  } finally {
    if (previousPixelId !== undefined) process.env.NEXT_PUBLIC_META_PIXEL_ID = previousPixelId;
  }
});

test("only completed accounts reach the Google signup conversion, without user properties", async () => {
  const previousId = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
  const previousLabel = process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL;
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-123456";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL = "accounts_2";
  try {
    await withBrowserPostHog(async () => {
      ph.__loaded = true;
      window.fbq = () => {};
      const calls: unknown[][] = [];
      window.gtag = (...args: unknown[]) => { calls.push(args); };
      track(EVENTS.AUTH_SIGNUP_SUBMITTED);
      track(EVENTS.AUTH_SIGNUP_COMPLETED, { email_domain: "example.com" });
      track(EVENTS.ALERT_SIGNUP_SUCCEEDED);
      track(EVENTS.BROWSE_OPENED);
      assert.deepStrictEqual(calls.filter((call) => call[0] === "event"), [
        ["event", "conversion", { send_to: "AW-123456/accounts_2" }],
      ]);
    });
  } finally {
    if (previousId === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
    else process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = previousId;
    if (previousLabel === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL;
    else process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL = previousLabel;
  }
});

test("track() ignores events without scheduling pending drain when NEXT_PUBLIC_POSTHOG_KEY is unset", async () => {
  await withBrowserPostHog(async (calls) => {
    Reflect.deleteProperty(process.env, "NEXT_PUBLIC_POSTHOG_KEY");
    ph.__loaded = false;
    track(EVENTS.RESORT_VIEWED, { resort_slug: "alta" });
    ph.__loaded = true;
    await sleep(250);
    assert.equal(calls.length, 0);
  });
});

// ── Last paid touch on conversions (lib/utm-attribution.ts) ─────────────────
// Synthetic URLs and a stubbed capture only: nothing leaves the process.

const PILOT_V2 =
  "https://www.peakcam.io/alerts?utm_source=facebook&utm_medium=paid&utm_campaign=co-test-w51&utm_content=v2-powderalert&utm_term=synthetic-term&fbclid=IwAR0synthetic";
const NEWSLETTER = "https://www.peakcam.io/snow-report/colorado?utm_source=newsletter&utm_medium=email&utm_campaign=storm-dec";

function stubLocalStorage() {
  const store = new Map<string, string>();
  (globalThis as unknown as { window: Record<string, unknown> }).window.localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  };
  return store;
}

test("conversion events carry the last paid touch; other events do not", async () => {
  await withBrowserPostHog(async (calls) => {
    stubLocalStorage();
    rememberPaidTouch(PILOT_V2);
    rememberPaidTouch(NEWSLETTER);
    ph.__loaded = true;
    track(EVENTS.RESORT_VIEWED, { resort_slug: "vail" });
    track(EVENTS.ALERT_SIGNUP_SUBMITTED, { resort_count: 2 });
    track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 2, source: "alerts_page" });
    track(EVENTS.AUTH_SIGNUP_COMPLETED);
    assert.deepStrictEqual(calls[0], ["resort_viewed", { resort_slug: "vail" }]);
    assert.deepStrictEqual(calls[1], ["alert_signup_submitted", { resort_count: 2 }]);
    for (const [name, props] of calls.slice(2)) {
      assert.equal(props?.last_paid_touch_utm_source, "facebook", `${name}: newsletter must not overwrite paid`);
      assert.equal(props?.last_paid_touch_utm_campaign, "co-test-w51", name);
      assert.equal(props?.last_paid_touch_utm_content, "v2-powderalert", name);
      assert.equal(props?.last_paid_touch_landing, "/alerts", name);
      assert.equal(props?.last_paid_touch_click_type, "meta", name);
      const json = JSON.stringify(props);
      for (const absent of ["IwAR0synthetic", "synthetic-term", "utm_term", "newsletter"]) {
        assert.ok(!json.includes(absent), `${name} must not carry ${absent}`);
      }
    }
    assert.equal(calls[2][1]?.resort_count, 2, "caller properties are kept");
  });
});

test("a direct visit with no stored touch sends conversions unchanged", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    rememberPaidTouch("https://www.peakcam.io/alerts");
    rememberPaidTouch(NEWSLETTER);
    assert.equal(store.size, 0);
    ph.__loaded = true;
    track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 1 });
    assert.deepStrictEqual(calls, [["alert_signup_succeeded", { resort_count: 1 }]]);
  });
});

test("Do Not Track: no touch is stored and conversions carry no attribution", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    rememberPaidTouch(PILOT_V2);
    assert.ok(store.has(LAST_PAID_TOUCH_KEY));
    (window as unknown as { doNotTrack?: string }).doNotTrack = "1";
    rememberPaidTouch(PILOT_V2);
    assert.equal(store.has(LAST_PAID_TOUCH_KEY), false, "opt-out clears the earlier touch");
    ph.__loaded = true;
    track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 1 });
    assert.deepStrictEqual(calls, [["alert_signup_succeeded", { resort_count: 1 }]]);
  });
});

test("a PostHog opt-out keeps a stored touch off conversions and clears it", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    rememberPaidTouch(PILOT_V2);
    ph.has_opted_out_capturing = () => true;
    ph.__loaded = true;
    track(EVENTS.AUTH_SIGNUP_COMPLETED, { method: "email" });
    assert.deepStrictEqual(calls, [["auth_signup_completed", { method: "email" }]]);
    assert.equal(store.has(LAST_PAID_TOUCH_KEY), false, "opt-out clears the stored touch");
  });
});

test("attribution adds no duplicate captures and never reaches the ad pixels", async () => {
  const previousPixelId = process.env.NEXT_PUBLIC_META_PIXEL_ID;
  const previousId = process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
  const previousLabel = process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL;
  process.env.NEXT_PUBLIC_META_PIXEL_ID = "910818501790206";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-123456";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL = "accounts_2";
  try {
    await withBrowserPostHog(async (posthogCalls) => {
      stubLocalStorage();
      rememberPaidTouch(PILOT_V2);
      ph.__loaded = true;
      const pixelCalls: unknown[][] = [];
      const gtagCalls: unknown[][] = [];
      window.fbq = (...args: unknown[]) => { pixelCalls.push(args); };
      window.gtag = (...args: unknown[]) => { gtagCalls.push(args); };
      track(EVENTS.AUTH_SIGNUP_COMPLETED);
      track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 1 });
      assert.equal(posthogCalls.length, 2, "one capture per call");
      assert.deepStrictEqual(pixelCalls, [["track", "CompleteRegistration", undefined]]);
      assert.deepStrictEqual(gtagCalls.filter((c) => c[0] === "event"), [
        ["event", "conversion", { send_to: "AW-123456/accounts_2" }],
      ]);
    });
  } finally {
    if (previousPixelId === undefined) Reflect.deleteProperty(process.env, "NEXT_PUBLIC_META_PIXEL_ID");
    else process.env.NEXT_PUBLIC_META_PIXEL_ID = previousPixelId;
    if (previousId === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_ADS_ID;
    else process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = previousId;
    if (previousLabel === undefined) delete process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL;
    else process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL = previousLabel;
  }
});

test("a paid touch older than 7 days is not stamped on conversions", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    store.set(
      LAST_PAID_TOUCH_KEY,
      JSON.stringify({ at: Date.now() - 8 * 86_400_000, landing: "/alerts", utm_source: "facebook", utm_medium: "paid", click_type: "meta" }),
    );
    ph.__loaded = true;
    track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 1 });
    assert.deepStrictEqual(calls, [["alert_signup_succeeded", { resort_count: 1 }]]);
  });
});

// ── Cold initialisation: consent unknown until posthog.init() ───────────────
// PageViewTracker's effect runs before the provider's init effect, so on a
// cold load notePageForAttribution() sees an SDK that can't yet report the
// visitor's persisted opt-out. These cases simulate that order with the
// `__loaded` flag and a stubbed has_opted_out_capturing; synthetic URLs only.

const OLDER_TOUCH = JSON.stringify({
  at: Date.now() - 2 * 86_400_000,
  landing: "/",
  utm_source: "google",
  utm_medium: "cpc",
  utm_campaign: "older-synthetic",
  click_type: "google",
});

async function withAdMirrors(fn: (pixel: unknown[][], gtag: unknown[][]) => Promise<void>) {
  const prev = {
    pixel: process.env.NEXT_PUBLIC_META_PIXEL_ID,
    id: process.env.NEXT_PUBLIC_GOOGLE_ADS_ID,
    label: process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL,
  };
  process.env.NEXT_PUBLIC_META_PIXEL_ID = "910818501790206";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_ID = "AW-123456";
  process.env.NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL = "accounts_2";
  const pixel: unknown[][] = [];
  const gtag: unknown[][] = [];
  window.fbq = (...args: unknown[]) => { pixel.push(args); };
  window.gtag = (...args: unknown[]) => { gtag.push(args); };
  try {
    await fn(pixel, gtag);
  } finally {
    for (const [key, value] of [
      ["NEXT_PUBLIC_META_PIXEL_ID", prev.pixel],
      ["NEXT_PUBLIC_GOOGLE_ADS_ID", prev.id],
      ["NEXT_PUBLIC_GOOGLE_ADS_SIGNUP_LABEL", prev.label],
    ] as const) {
      if (value === undefined) Reflect.deleteProperty(process.env, key);
      else process.env[key] = value;
    }
  }
}

test("cold init with a persisted opt-out: nothing is stored or stamped, earlier touch is cleared", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    store.set(LAST_PAID_TOUCH_KEY, OLDER_TOUCH);
    ph.has_opted_out_capturing = () => true; // what init() will read from persistence
    ph.__loaded = false;
    await withAdMirrors(async (pixel, gtag) => {
      // Child effect first: SDK not ready, consent unknown.
      notePageForAttribution(PILOT_V2);
      track(EVENTS.AUTH_SIGNUP_COMPLETED, { method: "email" });
      assert.equal(attributionAllowed(), false, "unknown consent fails closed");
      assert.equal(store.get(LAST_PAID_TOUCH_KEY), OLDER_TOUCH, "no write before the SDK can report consent");
      assert.equal(calls.length, 0);

      // Parent effect: posthog.init() finishes and reports the opt-out.
      ph.__loaded = true;
      await sleep(300);
      assert.equal(store.has(LAST_PAID_TOUCH_KEY), false, "opt-out clears the earlier touch");
      assert.deepStrictEqual(calls, [["auth_signup_completed", { method: "email" }]]);
      assert.equal(pixel.length, 1, "pixel mirror fires once");
      assert.equal(gtag.filter((c) => c[0] === "event").length, 1, "Google mirror fires once");
    });
  });
});

test("cold init with consent: the initial paid landing is stored after init and stamped once", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    ph.__loaded = false;
    await withAdMirrors(async (pixel, gtag) => {
      notePageForAttribution(PILOT_V2);
      // The page rewrites its URL (e.g. stripping params) before init.
      notePageForAttribution("https://www.peakcam.io/alerts");
      track(EVENTS.AUTH_SIGNUP_COMPLETED);
      assert.equal(store.size, 0, "nothing stored while consent is unknown");

      ph.__loaded = true;
      await sleep(300);
      const stored = JSON.parse(store.get(LAST_PAID_TOUCH_KEY) ?? "null");
      assert.equal(stored?.utm_campaign, "co-test-w51", "the initial paid URL is not lost");
      assert.equal(calls.length, 1, "exactly one capture");
      const [name, props] = calls[0];
      assert.equal(name, "auth_signup_completed");
      assert.equal(props?.last_paid_touch_utm_campaign, "co-test-w51");
      assert.equal(props?.last_paid_touch_click_type, "meta");
      assert.ok(!JSON.stringify(props).includes("IwAR0synthetic"));
      assert.deepStrictEqual(pixel, [["track", "CompleteRegistration", undefined]]);
      assert.equal(gtag.filter((c) => c[0] === "event").length, 1);
    });
  });
});

test("consent that never becomes known stores nothing", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    ph.__loaded = false;
    notePageForAttribution(PILOT_V2);
    await sleep(150);
    assert.equal(store.size, 0);
    assert.equal(attributionAllowed(), false);
    assert.equal(calls.length, 0);
  });
});

test("Do Not Track or GPC clears a stored touch at once, before init", async () => {
  for (const flag of ["dnt", "gpc"] as const) {
    await withBrowserPostHog(async () => {
      const store = stubLocalStorage();
      store.set(LAST_PAID_TOUCH_KEY, OLDER_TOUCH);
      ph.__loaded = false;
      const nav = globalThis.navigator as unknown as Record<string, unknown>;
      const prevGpc = nav.globalPrivacyControl;
      if (flag === "dnt") (window as unknown as { doNotTrack?: string }).doNotTrack = "1";
      else Object.defineProperty(nav, "globalPrivacyControl", { value: true, configurable: true });
      try {
        notePageForAttribution(PILOT_V2);
        assert.equal(store.has(LAST_PAID_TOUCH_KEY), false, `${flag} clears synchronously`);
        ph.__loaded = true;
        await sleep(200);
        assert.equal(store.has(LAST_PAID_TOUCH_KEY), false, `${flag}: nothing written after init`);
      } finally {
        Object.defineProperty(nav, "globalPrivacyControl", { value: prevGpc, configurable: true });
      }
    });
  }
});

test("an SDK whose opt-out check throws is treated as opted out", async () => {
  await withBrowserPostHog(async (calls) => {
    const store = stubLocalStorage();
    ph.has_opted_out_capturing = () => {
      throw new Error("synthetic");
    };
    ph.__loaded = true;
    notePageForAttribution(PILOT_V2);
    track(EVENTS.ALERT_SIGNUP_SUCCEEDED, { resort_count: 1 });
    assert.equal(store.size, 0);
    assert.deepStrictEqual(calls, [["alert_signup_succeeded", { resort_count: 1 }]]);
  });
});
