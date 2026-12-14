import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert";
import {
  createSendGate,
  DEFAULT_MIN_INTERVAL_MS,
  isRetryableRateLimit,
  MAX_RATE_LIMIT_RETRIES,
  rateLimitRetryDelayMs,
} from "./email-rate-limit";
import { sendEmail, sendPowderAlertEmail, setEmailRateLimitForTests, type EmailClient } from "./email";

// ─── A fake clock: sleep() advances time instead of waiting ─────────────────

function fakeClock() {
  const clock = {
    t: 1_000_000,
    sleeps: [] as number[],
    now: () => clock.t,
    sleep: async (ms: number) => {
      clock.sleeps.push(ms);
      clock.t += ms;
    },
  };
  return clock;
}

/** Resend's rule as seen on 2026-12-13: more than 10 sends inside one second → 429. */
function rateLimitedClient(clock: { now: () => number }, perSecond = 10) {
  const accepted: number[] = [];
  const client = {
    attempts: 0,
    delivered: [] as string[],
    emails: {
      async send(payload: { to: string }) {
        client.attempts++;
        const t = clock.now();
        const inWindow = accepted.filter((at) => t - at < 1000).length;
        if (inWindow >= perSecond) {
          return {
            data: null,
            error: {
              name: "rate_limit_exceeded",
              message: "Too many requests. You can only make 10 requests per second.",
              statusCode: 429,
            },
            headers: { "retry-after": "1" },
          };
        }
        accepted.push(t);
        client.delivered.push(payload.to);
        return { data: { id: `email_${client.delivered.length}` }, error: null, headers: null };
      },
    },
  };
  return client as typeof client & EmailClient;
}

const ORIGINAL_KEY = process.env.RESEND_API_KEY;
const originalWarn = console.warn;
const originalError = console.error;

beforeEach(() => {
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  console.warn = () => {};
  console.error = () => {};
});

afterEach(() => {
  if (ORIGINAL_KEY === undefined) delete process.env.RESEND_API_KEY;
  else process.env.RESEND_API_KEY = ORIGINAL_KEY;
  console.warn = originalWarn;
  console.error = originalError;
  setEmailRateLimitForTests(null);
});

// ─── The gate ───────────────────────────────────────────────────────────────

test("the gate spaces sends at least minIntervalMs apart, in call order", async () => {
  const clock = fakeClock();
  const gate = createSendGate({ minIntervalMs: 125, now: clock.now, sleep: clock.sleep });
  const startedAt: number[] = [];
  for (let i = 0; i < 5; i++) {
    await gate.acquire();
    startedAt.push(clock.t);
  }
  assert.deepStrictEqual(startedAt.map((t) => t - startedAt[0]), [0, 125, 250, 375, 500]);
});

test("concurrent callers get successive slots, not the same free one", async () => {
  const clock = fakeClock();
  const gate = createSendGate({ minIntervalMs: 100, now: clock.now, sleep: async (ms) => { clock.sleeps.push(ms); } });
  await Promise.all([gate.acquire(), gate.acquire(), gate.acquire()]);
  assert.deepStrictEqual(clock.sleeps, [100, 200]);
});

test("pause holds the next send back", async () => {
  const clock = fakeClock();
  const gate = createSendGate({ minIntervalMs: 125, now: clock.now, sleep: clock.sleep });
  await gate.acquire();
  gate.pause(1000);
  await gate.acquire();
  assert.deepStrictEqual(clock.sleeps, [1000]);
});

test("the default pace is under Resend's 10 requests a second", () => {
  assert.ok(1000 / DEFAULT_MIN_INTERVAL_MS < 10);
});

// ─── Which refusals are retried, and how long to wait ───────────────────────

test("only the per-second rate limit is retried; quota and other errors are not", () => {
  assert.strictEqual(isRetryableRateLimit({ name: "rate_limit_exceeded", statusCode: 429 }), true);
  assert.strictEqual(isRetryableRateLimit({ statusCode: 429 }), true);
  assert.strictEqual(isRetryableRateLimit({ name: "daily_quota_exceeded", statusCode: 429 }), false);
  assert.strictEqual(isRetryableRateLimit({ name: "monthly_quota_exceeded", statusCode: 429 }), false);
  assert.strictEqual(isRetryableRateLimit({ name: "validation_error", statusCode: 403 }), false);
  assert.strictEqual(isRetryableRateLimit({ name: "invalid_api_key", statusCode: 401 }), false);
});

test("the retry wait follows retry-after when sent, else backs off, and stays clamped", () => {
  assert.strictEqual(rateLimitRetryDelayMs(0, { "retry-after": "2" }), 2000);
  assert.strictEqual(rateLimitRetryDelayMs(0, null), 1000);
  assert.strictEqual(rateLimitRetryDelayMs(1, null), 2000);
  assert.strictEqual(rateLimitRetryDelayMs(2, null), 4000);
  assert.strictEqual(rateLimitRetryDelayMs(0, { "retry-after": "600" }), 5000);
  assert.strictEqual(rateLimitRetryDelayMs(0, { "retry-after": "0" }), 1000);
  assert.strictEqual(rateLimitRetryDelayMs(0, { "retry-after": "soon" }), 1000);
});

// ─── Through sendEmail ──────────────────────────────────────────────────────

test("a 17-email run like Dec 13 now delivers all 17 under a 10-a-second limit", async () => {
  const clock = fakeClock();
  setEmailRateLimitForTests({ now: clock.now, sleep: clock.sleep });
  const client = rateLimitedClient(clock);
  for (let i = 0; i < 17; i++) {
    await sendPowderAlertEmail(
      {
        email: `skier${i}@example.com`,
        manageToken: `token-${i}`,
        alerts: [{ resortName: "Alta", slug: "alta", newSnow: 8, threshold: 6 }],
      },
      client,
    );
  }
  assert.strictEqual(client.delivered.length, 17);
  // Paced, so Resend never had to refuse one.
  assert.strictEqual(client.attempts, 17);
});

test("without pacing the same run hits the limit, and the retry still gets every email out", async () => {
  const clock = fakeClock();
  setEmailRateLimitForTests({ minIntervalMs: 0, now: clock.now, sleep: clock.sleep });
  const client = rateLimitedClient(clock);
  for (let i = 0; i < 17; i++) {
    const result = await sendEmail(
      { emailType: "powder_alert", to: `skier${i}@example.com`, payload: { subject: "s", html: "<p>h</p>" } },
      client,
    );
    assert.strictEqual(result.ok, true, `send ${i} failed`);
  }
  assert.strictEqual(client.delivered.length, 17);
  assert.ok(client.attempts > 17, "expected some refused attempts to be retried");
});

test("a send refused on every attempt gives up after the retries and reports the rate limit", async () => {
  const clock = fakeClock();
  setEmailRateLimitForTests({ now: clock.now, sleep: clock.sleep });
  const client = rateLimitedClient(clock, 0);
  const result = await sendEmail(
    { emailType: "powder_alert", to: "skier@example.com", payload: { subject: "s", html: "<p>h</p>" } },
    client,
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.error!.name, "rate_limit_exceeded");
  assert.strictEqual(client.attempts, MAX_RATE_LIMIT_RETRIES + 1);
});

test("a daily quota refusal is not retried", async () => {
  const clock = fakeClock();
  setEmailRateLimitForTests({ now: clock.now, sleep: clock.sleep });
  let attempts = 0;
  const client = {
    emails: {
      async send() {
        attempts++;
        return {
          data: null,
          error: { name: "daily_quota_exceeded", message: "quota", statusCode: 429 },
          headers: null,
        };
      },
    },
  } as unknown as EmailClient;
  const result = await sendEmail(
    { emailType: "powder_alert", to: "skier@example.com", payload: { subject: "s", html: "<p>h</p>" } },
    client,
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(attempts, 1);
});

test("a transport failure is not retried, since the email may have gone", async () => {
  const clock = fakeClock();
  setEmailRateLimitForTests({ now: clock.now, sleep: clock.sleep });
  let attempts = 0;
  const client = {
    emails: {
      async send() {
        attempts++;
        throw new Error("socket hang up");
      },
    },
  } as unknown as EmailClient;
  const result = await sendEmail(
    { emailType: "powder_alert", to: "skier@example.com", payload: { subject: "s", html: "<p>h</p>" } },
    client,
  );
  assert.strictEqual(result.ok, false);
  assert.strictEqual(result.error!.name, "transport_error");
  assert.strictEqual(attempts, 1);
});
