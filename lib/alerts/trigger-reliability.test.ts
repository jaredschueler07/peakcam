// Reliability of the powder-alert run, driven through the real route handler
// with a fake Resend and a fake database (no network, no real email):
//   - two runs that overlap send each subscriber one email, not two
//   - a rerun after a crash, a lost Resend answer or a failed log write sends
//     nobody a second email
//   - Resend idempotency: every send carries a per-subscriber, per-day key,
//     and a 409 for that key is handled as "already sent" or "ask again"
//   - a Resend call that never answers, and a run near the 60 s limit, still
//     close the run row and report what was not sent
//   - the Dec 13 429 regression: a refused send is retried and goes out once
// The 7 Dec 13 emails were lost to Resend's 10-a-second limit; the duplicate
// and timeout cases were reproduced in a standalone simulation on Dec 14.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { setEmailClientForTests, setEmailRateLimitForTests, type EmailClient } from "../email";
import { setTriggerClockForTests } from "./trigger";

const TRIGGER_ENV = ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY"] as const;
const savedEnv: Record<string, string | undefined> = {};
for (const key of TRIGGER_ENV) savedEnv[key] = process.env[key];
const originalFetch = globalThis.fetch;
const originalLog = { log: console.log, warn: console.warn, error: console.error };

function setTriggerEnv() {
  process.env.CRON_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  console.log = () => {};
  console.warn = () => {};
  console.error = () => {};
}

afterEach(() => {
  globalThis.fetch = originalFetch;
  setEmailClientForTests(null);
  setEmailRateLimitForTests(null);
  setTriggerClockForTests(null);
  for (const key of TRIGGER_ENV) {
    if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
  }
  Object.assign(console, originalLog);
});

const authed = () => new NextRequest("https://peakcam.test/api/alerts/trigger", { headers: { authorization: "Bearer test-secret" } });
const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

// ─── Fake Resend with its idempotency rules ─────────────────────────────────
// A key is kept once Resend accepts the email: a repeat with the same body
// replays the first answer, a repeat with another body is a 409
// invalid_idempotent_request, and a repeat while the first is still in
// flight is a 409 concurrent_idempotent_requests. Refused sends keep no key.

type Mail = { to: string; subject: string; html: string };
type Answer = { data: { id: string } | null; error: { name: string; message: string; statusCode: number } | null; headers?: Record<string, string> | null };

function fakeResend(opts: { hang?: string[]; loseAnswer?: string[]; throttleOnce?: string[] } = {}) {
  const keys = new Map<string, { body: string; answer?: Answer }>();
  const hang = new Set(opts.hang);
  const loseAnswer = new Set(opts.loseAnswer);
  const throttle = new Set(opts.throttleOnce);
  const state = {
    delivered: [] as string[],
    calls: [] as Array<{ to: string; key?: string }>,
    refusals: 0,
    replays: 0,
    conflicts: 0,
    timeouts: [] as number[],
    fireTimeout: false,
  };
  const deliver = (payload: Mail, key?: string): Answer => {
    state.delivered.push(payload.to);
    const answer = { data: { id: `email_${state.delivered.length}` }, error: null, headers: null };
    if (key) keys.set(key, { body: JSON.stringify(payload), answer });
    return answer;
  };
  const client = {
    emails: {
      send(payload: Mail, options?: { idempotencyKey?: string }): Promise<Answer> {
        const key = options?.idempotencyKey;
        state.calls.push({ to: payload.to, key });
        if (throttle.delete(payload.to)) {
          state.refusals++;
          return Promise.resolve({
            data: null,
            error: { name: "rate_limit_exceeded", message: "Too many requests", statusCode: 429 },
            headers: { "retry-after": "1" },
          });
        }
        if (key && keys.has(key)) {
          const kept = keys.get(key)!;
          if (!kept.answer) {
            state.conflicts++;
            return Promise.resolve({ data: null, error: { name: "concurrent_idempotent_requests", message: "in flight", statusCode: 409 } });
          }
          if (kept.body !== JSON.stringify(payload)) {
            state.conflicts++;
            return Promise.resolve({ data: null, error: { name: "invalid_idempotent_request", message: "different body", statusCode: 409 } });
          }
          state.replays++;
          return Promise.resolve(kept.answer);
        }
        if (hang.delete(payload.to)) {
          // Accepted by Resend, but the answer never comes back.
          deliver(payload, key);
          state.fireTimeout = true;
          return new Promise<Answer>(() => {});
        }
        if (key) keys.set(key, { body: JSON.stringify(payload) });
        return (async () => {
          await tick(); // in flight: lets an overlapping run reach the same key
          const answer = deliver(payload, key);
          if (loseAnswer.delete(payload.to)) throw new Error("socket hang up");
          return answer;
        })();
      },
    },
  };
  // Fake clock for the send gate; the per-send timeout fires only for a hung call.
  let t = 1_000_000;
  setEmailRateLimitForTests({
    now: () => t,
    sleep: async (ms) => { t += ms; await tick(); },
    timeoutSleep: (ms) => {
      state.timeouts.push(ms);
      if (state.fireTimeout) {
        state.fireTimeout = false;
        return Promise.resolve();
      }
      return new Promise<void>(() => {});
    },
  });
  setEmailClientForTests(client as unknown as EmailClient);
  return state;
}

// ─── Fake database ──────────────────────────────────────────────────────────

type LogRow = { subscriber_id: string; resort_id: string; alert_date: string; kind: string; new_snow_inches: number; storm_start_date: string | null };

function fakeDb(subscriberCount: number, opts: { failLogInsertFor?: string[]; onLogRead?: () => Promise<void> } = {}) {
  const ids = Array.from({ length: subscriberCount }, (_, i) => `sub-${String(i + 1).padStart(2, "0")}`);
  const failLog = new Set(opts.failLogInsertFor);
  const db = {
    log: [] as LogRow[],
    runs: [] as Array<{ id: string; closed?: Record<string, unknown> }>,
    logReads: 0,
  };
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
    if (url.includes("/powder_alert_runs")) {
      if (init?.method === "POST") {
        const id = `run-${db.runs.length + 1}`;
        db.runs.push({ id });
        return json([{ id }], 201);
      }
      const id = url.split("id=eq.")[1];
      db.runs.find((run) => run.id === id)!.closed = JSON.parse(String(init?.body));
      return new Response(null, { status: 204 });
    }
    if (url.includes("/alert_destinations")) return json([]);
    if (url.includes("/resort_openings?")) return json([]);
    if (url.includes("api.open-meteo.com")) return json({});
    if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
    if (url.includes("/alert_preferences?")) return json(ids.map((id) => ({
      subscriber_id: id, resort_id: "r-alta", threshold_inches: 6,
      alert_subscribers: { id, email: `${id}@example.com`, manage_token: `t-${id}` },
      resorts: { name: "Alta", slug: "alta" },
    })));
    if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "r-alta", new_snow_24h: 11, updated_at: "2026-12-15T12:00:00.000Z", source: "snotel" }]);
    if (url.includes("/resorts?")) return json([{ id: "r-alta", lat: 40.6, lng: -111.6 }]);
    if (url.includes("/powder_alert_log")) {
      if (init?.method === "POST") {
        const rows: LogRow[] = JSON.parse(String(init.body));
        if (rows.some((row) => failLog.delete(row.subscriber_id))) return new Response("", { status: 503 });
        for (const row of rows) {
          // ON CONFLICT DO NOTHING on (subscriber, resort, day, kind)
          if (!db.log.some((r) => r.subscriber_id === row.subscriber_id && r.resort_id === row.resort_id && r.alert_date === row.alert_date && r.kind === row.kind)) {
            db.log.push(row);
          }
        }
        return json([], 201);
      }
      db.logReads++;
      const snapshot = db.log.map((row) => ({ ...row }));
      await opts.onLogRead?.();
      return json(snapshot);
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  return { db, ids };
}

async function run() {
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const response = await GET(authed());
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const today = () => new Date().toISOString().slice(0, 10);
const count = (list: string[]) => list.reduce((m, x) => m.set(x, (m.get(x) ?? 0) + 1), new Map<string, number>());

// ─── Overlapping workers ────────────────────────────────────────────────────

test("two runs that overlap (cron plus a manual POST) email each subscriber once", async () => {
  setTriggerEnv();
  const mail = fakeResend();
  // Both runs read the log before either writes, as in production: the
  // second read waits until the first run has read too.
  let release!: () => void;
  const bothRead = new Promise<void>((resolve) => { release = resolve; });
  const { db, ids } = fakeDb(17, { onLogRead: async () => { if (db.logReads >= 2) release(); await bothRead; } });

  const [a, b] = await Promise.all([run(), run()]);

  assert.equal(db.logReads, 2, "both runs read the log before any email went out");
  assert.equal(mail.delivered.length, 17, "one email per subscriber across both runs");
  assert.ok([...count(mail.delivered).values()].every((n) => n === 1));
  assert.equal(a.status, 200);
  assert.equal(b.status, 200);
  assert.equal(a.body.failed, 0);
  assert.equal(b.body.failed, 0);
  assert.equal(db.log.length, 17, "one log row per subscriber");
  // Every send carried the subscriber's key for today.
  for (const call of mail.calls) assert.equal(call.key, `powder-alert/${call.to.split("@")[0]}/${today()}`);
  assert.equal(new Set(mail.calls.map((c) => c.key)).size, ids.length);
  assert.ok(mail.replays + mail.conflicts > 0, "the second run was answered from the first run's keys");
});

// ─── Safe restarts ──────────────────────────────────────────────────────────

test("a rerun after a lost Resend answer sends nobody a second email", async () => {
  setTriggerEnv();
  const mail = fakeResend({ loseAnswer: ["sub-03@example.com", "sub-09@example.com"] });
  const { db } = fakeDb(10);

  const first = await run();
  assert.equal(first.status, 500, "the lost answers are reported");
  assert.equal(first.body.failed, 2);
  assert.deepEqual(first.body.errors, ["api_error:transport_error"]);
  assert.equal(db.log.length, 8, "unanswered sends are not logged");

  const rerun = await run();
  assert.equal(rerun.status, 200);
  assert.equal(rerun.body.sent, 2, "the rerun picks up the two unlogged subscribers");
  assert.equal(mail.delivered.length, 10, "but Resend replays them instead of sending again");
  assert.equal(mail.replays, 2);
  assert.equal(db.log.length, 10);
  assert.ok(db.runs.every((r) => r.closed), "both run rows are closed");
});

test("a rerun after a failed log write sends nobody a second email", async () => {
  setTriggerEnv();
  const mail = fakeResend();
  const { db } = fakeDb(10, { failLogInsertFor: ["sub-02", "sub-05", "sub-07"] });

  const first = await run();
  assert.equal(first.status, 500);
  assert.equal(first.body.logFailures, 3);
  assert.deepEqual(first.body.errors, ["log_insert_failed"]);

  const rerun = await run();
  assert.equal(rerun.status, 200);
  assert.equal(rerun.body.sent, 3);
  assert.equal(mail.delivered.length, 10);
  assert.equal(mail.replays, 3);
  assert.equal(db.log.length, 10);
});

test("a rerun whose email body changed is not sent again (409 invalid_idempotent_request)", async () => {
  setTriggerEnv();
  const mail = fakeResend({ loseAnswer: ["sub-01@example.com"] });
  const { db } = fakeDb(3);
  await run();
  // The snow total moved between the runs, so the rerun's email differs.
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/latest_snow_reports?")) {
      return new Response(JSON.stringify([{ resort_id: "r-alta", new_snow_24h: 13, updated_at: "2026-12-15T13:00:00.000Z", source: "snotel" }]));
    }
    return realFetch(input, init);
  };
  const rerun = await run();
  assert.equal(rerun.status, 200, "the conflict is not a failure");
  assert.equal(rerun.body.sent, 1);
  assert.equal(mail.conflicts, 1);
  assert.deepEqual([...count(mail.delivered).values()], [1, 1, 1]);
  assert.equal(db.log.length, 3);
});

// ─── Failure reporting near the 60 s limit ──────────────────────────────────

test("a Resend call that never answers times out at 10 s, is reported, and the run row closes", async () => {
  setTriggerEnv();
  const mail = fakeResend({ hang: ["sub-04@example.com"] });
  const { db } = fakeDb(6);

  const first = await run();
  assert.ok(mail.timeouts.every((ms) => ms === 10_000));
  assert.equal(first.status, 500);
  assert.equal(first.body.sent, 5);
  assert.equal(first.body.failed, 1);
  assert.deepEqual(first.body.errors, ["api_error:transport_error"]);
  assert.equal(db.log.length, 5);
  assert.ok(db.runs[0].closed, "the run row is closed");
  assert.deepEqual(db.runs[0].closed!.errors, ["api_error:transport_error"]);

  // Resend had taken the hung email, so the rerun replays it.
  const rerun = await run();
  assert.equal(rerun.status, 200);
  assert.equal(mail.delivered.length, 6);
  assert.equal(mail.replays, 1);
});

test("no new email starts after 35 s; the rest are reported as deferred and sent by a rerun", async () => {
  setTriggerEnv();
  const mail = fakeResend();
  const { db } = fakeDb(8);
  // Run clock: each email moves it 10 s, as if every send were slow.
  let clock = 0;
  setTriggerClockForTests(() => clock);
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const response = await realFetch(input, init);
    if (String(input).includes("/powder_alert_log") && init?.method === "POST") clock += 10_000;
    return response;
  };

  const first = await run();
  assert.equal(first.status, 500);
  assert.equal(first.body.sent, 4, "sends start at 0, 10, 20 and 30 s");
  assert.equal(first.body.deferred, 4);
  assert.equal(first.body.failed, 4);
  assert.deepEqual(first.body.errors, ["deadline_deferred"]);
  assert.equal(db.log.length, 4, "deferred subscribers are not logged");
  assert.equal(db.runs[0].closed!.alerts_sent, 4);

  clock = 0;
  setTriggerClockForTests(() => clock);
  const rerun = await run();
  assert.equal(rerun.status, 200);
  assert.equal(rerun.body.sent, 4);
  assert.equal(mail.delivered.length, 8);
  assert.ok([...count(mail.delivered).values()].every((n) => n === 1));
});

// ─── Provider idempotency, concurrent case ──────────────────────────────────

test("a send that finds the same email in flight asks again and is answered from the first send", async () => {
  setTriggerEnv();
  const mail = fakeResend();
  fakeDb(1);
  const { sendPowderAlertEmail } = await import("../email");
  const params = {
    email: "sub-01@example.com",
    manageToken: "t",
    alerts: [{ resortName: "Alta", slug: "alta", newSnow: 11, threshold: 6 }],
    idempotencyKey: `powder-alert/sub-01/${today()}`,
  };
  await Promise.all([sendPowderAlertEmail(params), sendPowderAlertEmail(params)]);
  assert.equal(mail.delivered.length, 1);
  assert.equal(mail.conflicts, 1, "the second send got 409 concurrent_idempotent_requests");
  assert.equal(mail.replays, 1, "and its retry got the first send's answer");
});

// ─── The Dec 13 regression, with keys ───────────────────────────────────────

test("a mid-batch 429 is retried under the same key and every subscriber gets one email", async () => {
  setTriggerEnv();
  const mail = fakeResend({ throttleOnce: ["sub-11@example.com", "sub-12@example.com", "sub-13@example.com"] });
  const { db } = fakeDb(17);
  const result = await run();
  assert.equal(result.status, 200);
  assert.equal(result.body.sent, 17);
  assert.equal(result.body.failed, 0);
  assert.equal(mail.refusals, 3);
  assert.equal(mail.delivered.length, 17);
  const retried = mail.calls.filter((c) => c.to === "sub-12@example.com");
  assert.equal(retried.length, 2);
  assert.equal(retried[0].key, retried[1].key);
  assert.equal(db.log.length, 17);
});

test("persistent throttling shares four seconds of retries and does not block webhooks", async () => {
  setTriggerEnv();
  const { db } = fakeDb(20);
  const fetchDb = globalThis.fetch;
  let checkedDestinations = false;
  globalThis.fetch = async (input, init) => {
    if (String(input).includes("/alert_destinations")) checkedDestinations = true;
    return fetchDb(input, init);
  };
  let clock = 1_000_000;
  let attempts = 0;
  let firstAttemptAfterWebhookStart = false;
  setTriggerClockForTests(() => clock);
  setEmailRateLimitForTests({
    minIntervalMs: 0, now: () => clock,
    sleep: async (ms) => { clock += ms; await tick(); },
    timeoutSleep: () => new Promise<void>(() => {}),
  });
  setEmailClientForTests({ emails: {
    async send() {
      if (attempts++ === 0) firstAttemptAfterWebhookStart = checkedDestinations;
      return { data: null, error: { name: "rate_limit_exceeded", message: "busy", statusCode: 429 } };
    },
  } } as unknown as EmailClient);
  const result = await run();
  assert.ok(firstAttemptAfterWebhookStart);
  assert.equal(clock, 1_004_000);
  assert.equal(attempts, 23);
  assert.equal(result.body.failed, 20);
  assert.equal(db.log.length, 0);
  assert.ok(db.runs[0].closed);
});
