import { test, type TestContext } from "node:test";
import { publicHttps } from "../public-https";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { setEmailClientForTests, type EmailClient } from "../email";
import { seasonLogStart } from "./feed-opening-email";

test("trigger evaluates subscribers separately and preserves live alerts during forecast failures", async (t) => {
  const savedEnv = { ...process.env };
  process.env.CRON_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const originalFetch = globalThis.fetch;
  try {
    for (const scenario of ["thresholds", "tomorrow", "http failure", "network failure", "malformed forecast", "location failure", "legacy schema"] as const) {
      await t.test(scenario, async () => {
        const sent: string[] = [];
        let forecastFetches = 0;
        const logs: unknown[] = [];
        setEmailClientForTests({ emails: { send: async (payload: { to: string }) => {
          sent.push(payload.to);
          return { data: { id: "test" }, error: null };
        } } } as unknown as EmailClient);
        globalThis.fetch = async (input, init) => {
          const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
          const json = (data: unknown) => new Response(JSON.stringify(data));
          // Nobody opens today; the opening-day branch is covered by its own tests below.
          if (url.includes("/resort_openings?")) return json([]);
          if (url.includes("api.open-meteo.com")) {
            forecastFetches++;
            assert.equal(new URL(url).searchParams.get("forecast_days"), "7");
            if (scenario === "http failure") return new Response("", { status: 503 });
            if (scenario === "network failure") throw new Error("offline");
            if (scenario === "malformed forecast") return json({});
            const snow = scenario === "tomorrow" ? [0, 1, 1, 1, 0, 0, 0] : [0, 0, 1, 1, 1, 0, 0];
            const values = [0, 0, ...snow];
            return json({ daily: {
              time: values.map((_, i) => `2026-09-${String(i + 1).padStart(2, "0")}`),
              weathercode: values.map(() => 71), temperature_2m_max: values.map(() => -1),
              temperature_2m_min: values.map(() => -5), snowfall_sum: values.map(n => n * 2.54),
              precipitation_probability_max: values.map(() => 80), wind_gusts_10m_max: values.map(() => 10),
              wind_direction_10m_dominant: values.map(() => 0),
            } });
          }
          if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
          if (url.includes("/alert_preferences?")) return json([2, 12].map(threshold => ({
            subscriber_id: String(threshold), resort_id: "x", threshold_inches: threshold,
            alert_subscribers: { id: String(threshold), email: `${threshold}@example.com`, manage_token: "t" },
            resorts: { name: "X", slug: "x" },
          })));
          if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "x", new_snow_24h: scenario.includes("failure") || scenario === "malformed forecast" ? 3 : 0 }]);
          if (url.includes("/resorts?")) {
            if (scenario === "location failure") throw new Error("locations offline");
            return json([{ id: "x", lat: 39, lng: -120 }]);
          }
          if (url.includes("/powder_alert_log")) {
            if (scenario === "legacy schema" && init?.method === "POST" && String(init.body).includes('"kind"')) {
              return new Response("", { status: 400 });
            }
            if (init?.method === "POST") logs.push(JSON.parse(String(init.body)));
            if (scenario === "legacy schema" && url.includes("kind")) {
              return new Response("", { status: 400 });
            }
            if (scenario === "legacy schema") {
              // Legacy schema: prior-day row, no `kind` column. Must suppress
              // the re-alert via the cooldown fallback (Astra re-review #3).
              const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
              return json([{ subscriber_id: "2", resort_id: "x", new_snow_inches: 3, alert_date: yesterday }]);
            }
            return json([]);
          }
          throw new Error(`Unexpected fetch: ${url}`);
        };
        const response = await GET(new NextRequest("https://peakcam.test/api/alerts/trigger", { headers: { authorization: "Bearer test-secret" } }));
        assert.equal(response.status, 200);
        if (scenario === "legacy schema") {
          // Prior-day legacy row must suppress the re-alert (Astra re-review #3).
          assert.deepEqual(sent, []);
          assert.equal((await response.json()).sent, 0);
          assert.equal(logs.length, 0);
        } else {
          assert.deepEqual(sent, ["2@example.com"]);
          assert.equal((await response.json()).sent, 1);
          assert.equal(logs.length, 1);
        }
        assert.equal(forecastFetches, scenario === "location failure" ? 0 : 1);
      });
    }
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    for (const key of ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY"]) {
      if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
    }
  }
});

test("does not re-alert the same forecast storm on the following day", async () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  const originalDate = globalThis.Date;
  process.env.CRON_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const sent: string[] = [];
  const posts: Array<Record<string, unknown>[]> = [];
  const logRows: Array<Record<string, unknown>> = [];
  let currentDay = "2026-09-10T12:00:00.000Z";
  class TestDate extends originalDate {
    constructor(value?: string | number | Date) {
      super(value === undefined ? currentDay : value);
    }
    static now() { return originalDate.parse(currentDay); }
  }
  try {
    globalThis.Date = TestDate as DateConstructor;
    setEmailClientForTests({ emails: { send: async (payload: { to: string }) => {
      sent.push(payload.to);
      return { data: { id: "test" }, error: null };
    } } } as unknown as EmailClient);
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) {
        const snowfall = [0, 0, 0, 0, 0, 1.5, 1.5, 1.5, 0, 0];
        return json({ daily: {
          time: Array.from({ length: snowfall.length }, (_, i) => `2026-09-${String(8 + i).padStart(2, "0")}`),
          weathercode: snowfall.map(() => 71), temperature_2m_max: snowfall.map(() => -1),
          temperature_2m_min: snowfall.map(() => -5), snowfall_sum: snowfall.map(n => n * 2.54),
          precipitation_probability_max: snowfall.map(() => 80), wind_gusts_10m_max: snowfall.map(() => 10),
          wind_direction_10m_dominant: snowfall.map(() => 0),
        } });
      }
      if (url.includes("/snow_reports?")) return json([{ updated_at: currentDay }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "resort", threshold_inches: 2,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "X", slug: "x" },
      }]);
      if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "resort", new_snow_24h: 0 }]);
      if (url.includes("/resorts?")) return json([{ id: "resort", lat: 39, lng: -120 }]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as Array<Record<string, unknown>>;
          posts.push(body);
          logRows.push(...body.map(row => ({ ...row, alert_date: currentDay.slice(0, 10) })));
          return json([]);
        }
        const query = new URL(url).searchParams;
        const filter = query.get("alert_date");
        const exactDay = filter?.startsWith("eq.") ? filter.slice(3) : undefined;
        const since = filter?.startsWith("gte.") ? filter.slice(4) : undefined;
        const rows = logRows.filter(row => !exactDay || row.alert_date === exactDay)
          .filter(row => !since || String(row.alert_date) >= since);
        return json(rows);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const request = () => GET(new NextRequest("https://peakcam.test/api/alerts/trigger", {
      headers: { authorization: "Bearer test-secret" },
    }));
    const first = await request();
    assert.equal(first.status, 200);
    assert.equal((await first.json()).sent, 1);
    currentDay = "2026-09-11T12:00:00.000Z";
    const second = await request();
    assert.equal(second.status, 200);
    assert.equal((await second.json()).sent, 0);
    assert.deepEqual(sent, ["ski@example.com"]);
    assert.equal(posts.length, 1);
    assert.equal(posts[0][0].kind, "forecast");
    assert.equal(posts[0][0].storm_start_date, "2026-09-13");
  } finally {
    globalThis.Date = originalDate;
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    for (const key of ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY"]) {
      if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
    }
  }
});

test("rounds fractional forecast totals and reports a failed log insert", async () => {
  const savedEnv = { ...process.env };
  const originalFetch = globalThis.fetch;
  process.env.CRON_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const sent: string[] = [];
  let posted: Array<Record<string, unknown>> = [];
  try {
    setEmailClientForTests({ emails: { send: async (payload: { to: string }) => {
      sent.push(payload.to);
      return { data: { id: "test" }, error: null };
    } } } as unknown as EmailClient);
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) {
        const snowfall = [0, 0, 0, 1.2, 1.2, 1.3, 0];
        return json({ daily: {
          time: Array.from({ length: snowfall.length }, (_, i) => `2026-09-${String(8 + i).padStart(2, "0")}`),
          weathercode: snowfall.map(() => 71), temperature_2m_max: snowfall.map(() => -1),
          temperature_2m_min: snowfall.map(() => -5), snowfall_sum: snowfall.map(n => n * 2.54),
          precipitation_probability_max: snowfall.map(() => 80), wind_gusts_10m_max: snowfall.map(() => 10),
          wind_direction_10m_dominant: snowfall.map(() => 0),
        } });
      }
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "resort", threshold_inches: 2,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "X", slug: "x" },
      }]);
      if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "resort", new_snow_24h: 0 }]);
      if (url.includes("/resorts?")) return json([{ id: "resort", lat: 39, lng: -120 }]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          posted = JSON.parse(String(init.body));
          return json({ error: "database unavailable" }, 503);
        }
        return json([]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(new NextRequest("https://peakcam.test/api/alerts/trigger", {
      headers: { authorization: "Bearer test-secret" },
    }));
    const payload = await response.json();
    assert.equal(response.status, 500);
    assert.deepEqual(sent, ["ski@example.com"]);
    assert.equal(posted[0].new_snow_inches, 4);
    assert.equal(Number.isInteger(posted[0].new_snow_inches), true);
    assert.equal(payload.logFailures, 1);
    assert.equal(payload.failed, 1);
    assert.equal(payload.ok, false);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    for (const key of ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY"]) {
      if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
    }
  }
});

// ── Opening-day branch ────────────────────────────────────────
// Resorts whose confirmed_open is today → one email per opted-in subscriber,
// logged as kind='opening'. Isolated from the powder branch in both
// directions, and never a second email for the same resort in a season.

const TRIGGER_ENV = ["CRON_SECRET", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_SERVICE_ROLE_KEY", "RESEND_API_KEY"] as const;

function withTriggerEnv(): () => void {
  const savedEnv = { ...process.env };
  process.env.CRON_SECRET = "test-secret";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service";
  process.env.RESEND_API_KEY = "re_test_key_1234567890";
  return () => {
    for (const key of TRIGGER_ENV) {
      if (savedEnv[key] === undefined) delete process.env[key]; else process.env[key] = savedEnv[key];
    }
  };
}

type SentMail = { to: string; subject: string; html: string };

function captureMail(): SentMail[] {
  const sent: SentMail[] = [];
  setEmailClientForTests({ emails: { send: async (payload: SentMail) => {
    sent.push(payload);
    return { data: { id: "test" }, error: null };
  } } } as unknown as EmailClient);
  return sent;
}

const authed = () => new NextRequest("https://peakcam.test/api/alerts/trigger", { headers: { authorization: "Bearer test-secret" } });

test("opening day: one email per opted-in subscriber, logged as kind=opening, never twice for the same resort/day", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const today = new Date().toISOString().slice(0, 10);
  const logRows: Array<Record<string, unknown>> = [];
  const posts: Array<Array<Record<string, unknown>>> = [];
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      // Before migration 038: the verified_open probe is a missing column, so the cron falls back to confirmed_open.
      if (url.includes("/resort_openings?") && url.includes("verified_open=eq.")) return json({ code: "42703", message: "column resort_openings.verified_open does not exist" }, 400);
      if (url.includes("/resort_openings?")) {
        assert.ok(url.includes(`confirmed_open=eq.${today}`), "probes today's confirmed openings only");
        return json([
          { resort_id: "r-mammoth", resorts: { name: "Mammoth Mountain", slug: "mammoth" } },
          { resort_id: "r-vail", resorts: { name: "Vail Mountain", slug: "vail" } },
        ]);
      }
      if (url.includes("/alert_preferences?") && url.includes("opening_day=is.true")) {
        const ann = { id: "s-ann", email: "ann@example.com", manage_token: "tok-ann" };
        const bob = { id: "s-bob", email: "bob@example.com", manage_token: "tok-bob" };
        return json([
          { subscriber_id: "s-ann", resort_id: "r-vail", alert_subscribers: ann },
          { subscriber_id: "s-ann", resort_id: "r-mammoth", alert_subscribers: ann },
          { subscriber_id: "s-bob", resort_id: "r-mammoth", alert_subscribers: bob },
        ]);
      }
      // No powder subscriptions in this test: the powder branch returns early.
      if (url.includes("/alert_preferences?")) return json([]);
      if (url.includes("/cams?")) return json([{ resort_id: "r-mammoth" }, { resort_id: "r-mammoth" }, { resort_id: "r-mammoth" }]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          const body = JSON.parse(String(init.body)) as Array<Record<string, unknown>>;
          posts.push(body);
          logRows.push(...body);
          return json([]);
        }
        assert.ok(url.includes("kind=eq.opening") && url.includes(`alert_date=gte.${seasonLogStart()}`), "dedupe read covers the whole season's opening rows");
        return json(logRows.map(({ subscriber_id, resort_id }) => ({ subscriber_id, resort_id })));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const first = await GET(authed());
    assert.equal(first.status, 200);
    const body = await first.json();
    assert.equal(body.ok, true);
    assert.deepEqual(body.openings, { resortsOpening: 2, attempted: 2, sent: 2, failed: 0, logFailures: 0 });
    assert.deepEqual(sent.map((m) => m.to).sort(), ["ann@example.com", "bob@example.com"]);

    const ann = sent.find((m) => m.to === "ann@example.com")!;
    assert.equal(ann.subject, "2 of your resorts open today — PeakCam");
    assert.match(ann.html, /Watch 3 cams →/);
    assert.match(ann.html, /Watch the cams →/, "Vail has no active cam");
    assert.ok(ann.html.includes("/alerts/manage?token=tok-ann"));
    const bob = sent.find((m) => m.to === "bob@example.com")!;
    assert.equal(bob.subject, "Mammoth Mountain opens today — PeakCam");

    // Every log row is an opening row with no snow — never a default 'live'
    // row, which would swallow that subscriber's powder alert for the day.
    assert.equal(logRows.length, 3);
    for (const row of logRows) {
      assert.equal(row.kind, "opening");
      assert.equal(row.new_snow_inches, 0);
      assert.equal(row.alert_date, today);
      assert.equal(row.storm_start_date, null);
    }
    assert.deepEqual(
      logRows.map((r) => `${r.subscriber_id}:${r.resort_id}`).sort(),
      ["s-ann:r-mammoth", "s-ann:r-vail", "s-bob:r-mammoth"]
    );

    // A second run the same day (a manual re-trigger, a Vercel retry) sends nothing.
    const second = await GET(authed());
    assert.equal(second.status, 200);
    assert.deepEqual((await second.json()).openings, { resortsOpening: 2, attempted: 0, sent: 0, failed: 0, logFailures: 0 });
    assert.equal(sent.length, 2);
    assert.equal(posts.length, 2);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("opening day: a season the lift feed already started, or an opening email earlier this season, sends nothing on the confirmed date", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const today = new Date().toISOString().slice(0, 10);
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  let posts = 0;
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      // Before migration 038: the verified_open probe is a missing column, so the cron falls back to confirmed_open.
      if (url.includes("/resort_openings?") && url.includes("verified_open=eq.")) return json({ code: "42703", message: "column resort_openings.verified_open does not exist" }, 400);
      if (url.includes("/resort_openings?")) {
        assert.ok(url.includes("feed_open"), "reads feed_open with the confirmed date");
        return json([
          // The feed started Big Sky's season yesterday: today's confirmed date is not news.
          { resort_id: "r-big-sky", feed_open: yesterday, resorts: { name: "Big Sky", slug: "big-sky" } },
          // Alta: no feed day, but Ann already had an Alta opening email earlier this season.
          { resort_id: "r-alta", feed_open: null, resorts: { name: "Alta", slug: "alta" } },
        ]);
      }
      if (url.includes("/alert_preferences?") && url.includes("opening_day=is.true")) {
        const ann = { id: "s-ann", email: "ann@example.com", manage_token: "tok-ann" };
        assert.ok(!url.includes("r-big-sky"), "the feed-started resort is not even looked up");
        return json([{ subscriber_id: "s-ann", resort_id: "r-alta", alert_subscribers: ann }]);
      }
      if (url.includes("/alert_preferences?")) return json([]);
      if (url.includes("/cams?")) return json([]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          posts++;
          return json([]);
        }
        return json([{ subscriber_id: "s-ann", resort_id: "r-alta" }]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    assert.equal(response.status, 200);
    assert.deepEqual((await response.json()).openings, { resortsOpening: 1, attempted: 0, sent: 0, failed: 0, logFailures: 0 });
    assert.deepEqual(sent, []);
    assert.equal(posts, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("opening day, migration 038: only a resort verified today is mailed; a confirmed date alone mails nobody", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const today = new Date().toISOString().slice(0, 10);
  const logRows: Array<Record<string, unknown>> = [];
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/resort_openings?")) {
        // 038 exists: the cron asks for today's VERIFIED openings, never for confirmed dates.
        assert.ok(url.includes(`verified_open=eq.${today}`), "probes today's verified openings");
        assert.ok(!url.includes("confirmed_open"), "a confirmed date is not a reason to mail");
        // Only a first day the feed or a person saw that day: never migration 038's backfill or an open-by day.
        assert.ok(url.includes("verified_open_basis=eq.first_day"), "asks for first days only");
        assert.ok(url.includes("verified_open_source=in.(operator_feed,day_of_check)"), "never a backfilled day");
        // Whitewater on Dec 4 (confirmed date reached, opening postponed) has
        // no verified_open, so the database never returns it here. Le Massif,
        // a resort with no lift feed, was verified today by a day-of check.
        // A backfilled or open-by row the filter should have dropped is dropped again here.
        return json([
          { resort_id: "r-le-massif", verified_open: today, verified_open_basis: "first_day", verified_open_source: "day_of_check", resorts: { name: "Le Massif", slug: "le-massif" } },
          { resort_id: "r-whitewater", verified_open: today, verified_open_basis: "first_day", verified_open_source: "backfill", resorts: { name: "Whitewater", slug: "whitewater" } },
          { resort_id: "r-nakiska", verified_open: today, verified_open_basis: "open_by", verified_open_source: "day_of_check", resorts: { name: "Nakiska", slug: "nakiska" } },
        ]);
      }
      if (url.includes("/alert_preferences?") && url.includes("opening_day=is.true")) {
        assert.ok(!url.includes("r-whitewater"), "no subscriber of an unverified or backfilled resort is looked up");
        assert.ok(!url.includes("r-nakiska"), "no subscriber of an open-by day is looked up");
        const ann = { id: "s-ann", email: "ann@example.com", manage_token: "tok-ann" };
        return json([{ subscriber_id: "s-ann", resort_id: "r-le-massif", alert_subscribers: ann }]);
      }
      if (url.includes("/alert_preferences?")) return json([]);
      if (url.includes("/cams?")) return json([]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          logRows.push(...(JSON.parse(String(init.body)) as Array<Record<string, unknown>>));
          return json([]);
        }
        return json(logRows.map(({ subscriber_id, resort_id }) => ({ subscriber_id, resort_id })));
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const first = await GET(authed());
    assert.equal(first.status, 200);
    assert.deepEqual((await first.json()).openings, { resortsOpening: 1, attempted: 1, sent: 1, failed: 0, logFailures: 0 });
    assert.deepEqual(sent.map((m) => [m.to, m.subject]), [["ann@example.com", "Le Massif opens today — PeakCam"]]);
    assert.deepEqual(logRows.map((r) => `${r.subscriber_id}:${r.resort_id}:${r.kind}`), ["s-ann:r-le-massif:opening"]);

    // A second run the same day (or the feed-openings route) finds the log row and sends nothing more.
    const second = await GET(authed());
    assert.equal((await second.json()).openings.sent, 0);
    assert.equal(sent.length, 1);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("an opening-day log row never suppresses that subscriber's powder alert", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const today = new Date().toISOString().slice(0, 10);
  let posted: Array<Record<string, unknown>> = [];
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) return json({});
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "x", threshold_inches: 2,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "X", slug: "x" },
      }]);
      if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "x", new_snow_24h: 5 }]);
      if (url.includes("/resorts?")) return json([{ id: "x", lat: 39, lng: -120 }]);
      if (url.includes("/powder_alert_log")) {
        if (init?.method === "POST") {
          posted = JSON.parse(String(init.body));
          return json([]);
        }
        // This morning's opening-day email to the same subscriber for the same resort.
        return json([{ subscriber_id: "sub", resort_id: "x", new_snow_inches: 0, alert_date: today, kind: "opening", storm_start_date: null }]);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.sent, 1, "5″ over a 2″ threshold still alerts on opening day");
    assert.deepEqual(sent.map((m) => m.to), ["ski@example.com"]);
    assert.match(sent[0].subject, /5" of new snow at X/);
    assert.equal(posted[0].kind, "live");
    assert.deepEqual(body.openings, { resortsOpening: 0, attempted: 0, sent: 0, failed: 0, logFailures: 0 });
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("a failed openings query fails the run loudly but never blocks powder alerts", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      // Migration 020 not applied, or the table is unreachable.
      if (url.includes("/resort_openings?")) return json({ message: "relation does not exist" }, 404);
      if (url.includes("api.open-meteo.com")) return json({});
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "x", threshold_inches: 2,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "X", slug: "x" },
      }]);
      if (url.includes("/latest_snow_reports?")) return json([{ resort_id: "x", new_snow_24h: 5 }]);
      if (url.includes("/resorts?")) return json([{ id: "x", lat: 39, lng: -120 }]);
      if (url.includes("/powder_alert_log")) return json([]);
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    const body = await response.json();
    assert.equal(response.status, 500, "a broken opening-day branch is a failed cron run");
    assert.equal(body.ok, false);
    assert.equal(body.sent, 1, "the powder alert still went out");
    assert.deepEqual(sent.map((m) => m.to), ["ski@example.com"]);
    assert.equal(body.openings.failed, 1);
    assert.deepEqual(body.openings.errors, ["openings_query_failed"]);
    assert.equal(body.openings.sent, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("opening day: a failed dedupe read sends nothing rather than risk a second email", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  try {
    const sent = captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      // Migration 023 tables: an open run row and no webhook destinations.
      if (url.includes("/powder_alert_runs")) return new Response(JSON.stringify([{ id: "run-1" }]));
      if (url.includes("/alert_destinations")) return new Response("[]");
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      // Before migration 038: the verified_open probe is a missing column, so the cron falls back to confirmed_open.
      if (url.includes("/resort_openings?") && url.includes("verified_open=eq.")) return json({ code: "42703", message: "column resort_openings.verified_open does not exist" }, 400);
      if (url.includes("/resort_openings?")) return json([{ resort_id: "r-mammoth", resorts: { name: "Mammoth Mountain", slug: "mammoth" } }]);
      if (url.includes("/alert_preferences?") && url.includes("opening_day=is.true")) {
        return json([{ subscriber_id: "s-ann", resort_id: "r-mammoth", alert_subscribers: { id: "s-ann", email: "ann@example.com", manage_token: "tok-ann" } }]);
      }
      if (url.includes("/alert_preferences?")) return json([]);
      if (url.includes("/cams?")) return json([]);
      if (url.includes("/powder_alert_log")) {
        assert.notEqual(init?.method, "POST", "nothing may be logged when nothing was sent");
        return json({ message: "timeout" }, 503);
      }
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    const body = await response.json();
    assert.equal(response.status, 500);
    assert.deepEqual(sent, []);
    assert.equal(body.openings.resortsOpening, 1);
    assert.equal(body.openings.attempted, 0);
    assert.deepEqual(body.openings.errors, ["openings_log_query_failed"]);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

// ── Run log + webhook fan-out (migration 023) ────────────────
// Every run opens a powder_alert_runs row before the queries and closes it
// after the response is decided; each alerted subscriber's enabled webhooks
// get one signed powder.alert per resort.

test("writes a run row around the run and delivers a verifiable signed webhook per alert", async (t) => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const { verifyWebhook } = await import("./webhooks");
  const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
  const runWrites: Array<{ method?: string; url: string; body: Record<string, unknown> }> = [];
  const destinationPatches: Array<Record<string, unknown>> = [];
  const deliveries: Array<{ headers: Record<string, string>; body: string }> = [];
  try {
    const sent = captureMail();
    t.mock.method(publicHttps, "request", async (url: URL, init: Parameters<typeof publicHttps.request>[1]) => {
      assert.equal(url.href, "https://hooks.example.test/peakcam");
      deliveries.push({ headers: init.headers, body: String(init.body) });
      return { status: 204, type: "", text: "" };
    });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/powder_alert_runs")) {
        runWrites.push({ method: init?.method, url, body: JSON.parse(String(init?.body ?? "{}")) });
        return init?.method === "POST" ? json([{ id: "run-42" }], 201) : new Response(null, { status: 204 });
      }
      if (url.includes("/alert_destinations")) {
        if (init?.method === "PATCH") {
          destinationPatches.push(JSON.parse(String(init.body)));
          return new Response(null, { status: 204 });
        }
        assert.ok(url.includes("kind=eq.webhook") && url.includes("disabled_at=is.null"), "only enabled webhooks are loaded");
        return json([{
          id: "dest-1", subscriber_id: "sub", kind: "webhook", target: "https://hooks.example.test/peakcam", secret,
          created_at: "2026-11-01T00:00:00.000Z", last_delivered_at: null, failures: 2, disabled_at: null,
        }]);
      }
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) return json({});
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "r-alta", threshold_inches: 6,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "Alta", slug: "alta" },
      }]);
      if (url.includes("/latest_snow_reports?")) {
        assert.ok(url.includes("updated_at"), "measuredAt needs the report timestamp");
        return json([{ resort_id: "r-alta", new_snow_24h: 11, updated_at: "2026-12-01T12:30:00.000Z" }]);
      }
      if (url.includes("/resorts?")) return json([{ id: "r-alta", lat: 40.6, lng: -111.6 }]);
      if (url.includes("/powder_alert_log")) return init?.method === "POST" ? json([]) : json([]);
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const response = await GET(authed());
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.deepEqual(sent.map((m) => m.to), ["ski@example.com"]);

    // Run row: opened first, closed last, with the counts and the full summary.
    assert.equal(runWrites.length, 2);
    assert.equal(runWrites[0].method, "POST");
    assert.equal(runWrites[1].method, "PATCH");
    assert.ok(runWrites[1].url.endsWith("/powder_alert_runs?id=eq.run-42"));
    assert.equal(runWrites[1].body.alerts_sent, 1);
    assert.equal(runWrites[1].body.webhooks_sent, 1);
    assert.equal(runWrites[1].body.subscribers, 1);
    assert.deepEqual(runWrites[1].body.errors, []);
    assert.equal(typeof runWrites[1].body.finished_at, "string");
    assert.deepEqual(body.run, { id: "run-42", logged: true, startedAt: body.run.startedAt, finishedAt: body.run.finishedAt });
    assert.deepEqual(body.webhooks, { destinations: 1, attempted: 1, delivered: 1, failed: 0, disabled: 0 });

    // The delivery verifies against the destination's secret and carries the contract.
    assert.equal(deliveries.length, 1);
    const [delivery] = deliveries;
    assert.match(delivery.headers["webhook-id"], /^msg_[0-9a-f]{24}$/);
    assert.deepEqual(verifyWebhook(secret, delivery.headers, delivery.body), { ok: true });
    const event = JSON.parse(delivery.body);
    assert.deepEqual(event, {
      type: "powder.alert",
      resort: { slug: "alta", name: "Alta", url: "https://www.peakcam.io/resorts/alta" },
      inches: 11,
      kind: "measured",
      measuredAt: "2026-12-01T12:30:00.000Z",
      url: "https://www.peakcam.io/resorts/alta",
      threshold: 6,
    });

    // Success resets the destination's consecutive-failure count.
    assert.equal(destinationPatches.length, 1);
    assert.equal(destinationPatches[0].failures, 0);
    assert.equal(typeof destinationPatches[0].last_delivered_at, "string");
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("a weather-model report still alerts, and the email and the webhook say it is an estimate", (t) => checkSourceAlerts(t, false));
test("a mid-batch Resend 429 retries only the refused alert", (t) => checkSourceAlerts(t, true));

async function checkSourceAlerts(t: TestContext, throttleSecond: boolean) {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const secret = "whsec_MfKQ9r8GKYqrTwjUPD8ILPZIo2LaLaSw";
  const deliveries = new Map<string, string>();
  try {
    const attempts: string[] = [];
    const sent: SentMail[] = [];
    setEmailClientForTests({ emails: { send: async (payload: SentMail) => {
      attempts.push(payload.to);
      if (throttleSecond && attempts.length === 2) {
        return { data: null, error: { name: "rate_limit_exceeded", message: "slow down", statusCode: 429 } };
      }
      sent.push(payload);
      return { data: { id: "test" }, error: null };
    } } } as unknown as EmailClient);
    t.mock.method(publicHttps, "request", async (url: URL, init: Parameters<typeof publicHttps.request>[1]) => {
      assert.equal(url.hostname, "hooks.example.test");
      deliveries.set(url.pathname.slice(1), String(init.body));
      return { status: 204, type: "", text: "" };
    });
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/powder_alert_runs")) return init?.method === "POST" ? json([{ id: "run-9" }], 201) : new Response(null, { status: 204 });
      if (url.includes("/alert_destinations")) {
        if (init?.method === "PATCH") return new Response(null, { status: 204 });
        return json(["model", "station"].map((sub) => ({
          id: `dest-${sub}`, subscriber_id: sub, kind: "webhook", target: `https://hooks.example.test/${sub}`, secret,
          created_at: "2026-11-01T00:00:00.000Z", last_delivered_at: null, failures: 0, disabled_at: null,
        })));
      }
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) return json({});
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([
        { subscriber_id: "model", resort_id: "r-shames", threshold_inches: 8, alert_subscribers: { id: "model", email: "model@example.com", manage_token: "t1" }, resorts: { name: "Shames Mountain", slug: "shames-mountain" } },
        { subscriber_id: "station", resort_id: "r-alta", threshold_inches: 6, alert_subscribers: { id: "station", email: "station@example.com", manage_token: "t2" }, resorts: { name: "Alta", slug: "alta" } },
      ]);
      if (url.includes("/latest_snow_reports?")) {
        assert.match(url, /select=resort_id,new_snow_24h,updated_at,source$/, "the source column is read with the report");
        return json([
          { resort_id: "r-shames", new_snow_24h: 10, updated_at: "2026-12-09T00:45:00.000Z", source: "open_meteo" },
          { resort_id: "r-alta", new_snow_24h: 11, updated_at: "2026-12-09T12:15:00.000Z", source: "snotel" },
        ]);
      }
      if (url.includes("/resorts?")) return json([{ id: "r-shames", lat: 54.5, lng: -128.9 }, { id: "r-alta", lat: 40.6, lng: -111.6 }]);
      if (url.includes("/powder_alert_log")) return json([]);
      throw new Error(`Unexpected fetch: ${url}`);
    };

    const response = await GET(authed());
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.sent, 2, "a model estimate over the threshold still sends");

    assert.equal(sent.length, 2);
    const recipients = sent.map((mail) => mail.to);
    assert.deepEqual(attempts, throttleSecond ? [...recipients, recipients[1]] : recipients);

    const model = sent.find((m) => m.to === "model@example.com")!;
    assert.equal(model.subject, 'About 10" of new snow at Shames Mountain (model estimate) — PeakCam');
    assert.match(model.html, /in 24h · model estimate/);
    assert.match(model.html, /The model says fresh snow\./);
    assert.match(model.html, /Model estimate: no snow sensor sits near the resort/);
    assert.doesNotMatch(model.html, /Fresh powder dropped/);

    const station = sent.find((m) => m.to === "station@example.com")!;
    assert.equal(station.subject, '11" of new snow at Alta — PeakCam');
    assert.match(station.html, /Fresh powder dropped\./);
    assert.doesNotMatch(station.html, /model/i);

    // Webhook: `kind` keeps its documented value; `source` is the additive field.
    const modelEvent = JSON.parse(deliveries.get("model")!);
    assert.deepEqual(modelEvent, {
      type: "powder.alert",
      resort: { slug: "shames-mountain", name: "Shames Mountain", url: "https://www.peakcam.io/resorts/shames-mountain" },
      inches: 10,
      kind: "measured",
      source: "open_meteo",
      measuredAt: "2026-12-09T00:45:00.000Z",
      url: "https://www.peakcam.io/resorts/shames-mountain",
      threshold: 8,
    });
    assert.deepEqual(Object.keys(modelEvent), ["type", "resort", "inches", "kind", "source", "measuredAt", "url", "threshold"]);
    const stationEvent = JSON.parse(deliveries.get("station")!);
    assert.equal(stationEvent.kind, "measured");
    assert.equal(stationEvent.source, "snotel");
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
}

test("a view without the source column falls back to the old select and still alerts", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const selects: string[] = [];
  try {
    const sent = captureMail();
    globalThis.fetch = async (input) => {
      const url = String(input);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/powder_alert_runs")) return json([{ id: "run-1" }]);
      if (url.includes("/alert_destinations")) return json([]);
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("api.open-meteo.com")) return json({});
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([{
        subscriber_id: "sub", resort_id: "x", threshold_inches: 2,
        alert_subscribers: { id: "sub", email: "ski@example.com", manage_token: "token" },
        resorts: { name: "X", slug: "x" },
      }]);
      if (url.includes("/latest_snow_reports?")) {
        selects.push(url.slice(url.indexOf("select=")));
        // PostgREST answers 400 for a column the view does not have.
        if (url.endsWith(",source")) return json({ code: "42703", message: "column latest_snow_reports.source does not exist" }, 400);
        return json([{ resort_id: "x", new_snow_24h: 5, updated_at: "2026-12-09T12:15:00.000Z" }]);
      }
      if (url.includes("/resorts?")) return json([{ id: "x", lat: 39, lng: -120 }]);
      if (url.includes("/powder_alert_log")) return json([]);
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(body.sent, 1);
    assert.deepEqual(selects, ["select=resort_id,new_snow_24h,updated_at,source", "select=resort_id,new_snow_24h,updated_at"]);
    assert.equal(sent[0].subject, '5" of new snow at X — PeakCam');
    assert.doesNotMatch(sent[0].html, /model/i);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});

test("a run that finds no subscriptions still closes its run row", async () => {
  const restoreEnv = withTriggerEnv();
  const originalFetch = globalThis.fetch;
  const { GET } = await import("../../app/api/alerts/trigger/route");
  const runWrites: Array<{ method?: string; body: Record<string, unknown> }> = [];
  try {
    captureMail();
    globalThis.fetch = async (input, init) => {
      const url = String(input);
      const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status });
      if (url.includes("/powder_alert_runs")) {
        runWrites.push({ method: init?.method, body: JSON.parse(String(init?.body ?? "{}")) });
        return init?.method === "POST" ? json([{ id: "run-7" }], 201) : new Response(null, { status: 204 });
      }
      if (url.includes("/resort_openings?")) return json([]);
      if (url.includes("/snow_reports?")) return json([{ updated_at: new Date().toISOString() }]);
      if (url.includes("/alert_preferences?")) return json([]);
      throw new Error(`Unexpected fetch: ${url}`);
    };
    const response = await GET(authed());
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.message, "No active subscriptions");
    assert.equal(body.run.id, "run-7");
    assert.equal(runWrites.length, 2);
    assert.equal(runWrites[1].body.subscribers, 0);
    assert.equal(runWrites[1].body.alerts_sent, 0);
  } finally {
    globalThis.fetch = originalFetch;
    setEmailClientForTests(null);
    restoreEnv();
  }
});
