// ─────────────────────────────────────────────────────────────
// The daily alert run behind /api/alerts/trigger: the feed freshness check,
// opening-day emails, powder alerts (live and forecast) and the signed
// webhook fan-out, wrapped in the run log. The route handler only checks
// the cron secret and turns the result into a response.
//
// Every read and write goes through the service-role fetch shared by the
// other alert routes (lib/alerts/service-fetch.ts, 8 s timeout per call), so
// a hung database cannot pin the cron run.
// ─────────────────────────────────────────────────────────────

import { EmailSendError, sendOpeningDayEmail, sendPowderAlertEmail } from "@/lib/email";
import { checkFreshness } from "@/lib/feed-freshness";
import { sendFeedFreshnessAlertEmail } from "@/lib/alerts/freshness-email";
import { getOpenMeteoForecast } from "@/lib/open-meteo";
import { findForecastAlert } from "@/lib/alerts/forecast";
import {
  planOpeningDayEmails,
  type OpeningLogEntry,
  type OpeningPreference,
  type OpeningTodayResort,
} from "@/lib/alerts/opening-day";
import { MAILABLE_VERIFIED_FILTER, cronOpeningsToMail, isMailableVerifiedRow, seasonLogStart } from "@/lib/alerts/feed-opening-email";
import { formatOpeningDate } from "@/lib/openings";
import type { WeatherPeriod } from "@/lib/types";
import { SITE_URL } from "@/lib/site";
import { capturePostHogEvent, closeRun, openRun, RUN_EVENT_NAME, runEventProperties, shapeRunRow } from "@/lib/alerts/run-log";
import { loadWebhookDestinations } from "@/lib/alerts/destinations";
import { fanOutWebhooks } from "@/lib/alerts/fanout";
import { buildPowderAlertEvent, type PowderAlertEvent } from "@/lib/alerts/webhooks";
import { serviceFetch } from "@/lib/alerts/service-fetch";

// Webhook retries wait 1 s then 5 s between three attempts, with a 5 s
// timeout each, so one slow endpoint can hold a run ~20 s on top of the
// queries and emails. The route's maxDuration is 60 s; the fan-out gets
// whatever is left of this much of it.
const WEBHOOK_BUDGET_MS = 45_000;

// No new alert email starts after this much of the run. One send can take
// ~15 s of rate-limit retries or a 10 s Resend timeout, plus an 8 s log
// write, so 35 s keeps the run inside maxDuration (60 s) and lets it close
// its run row. Emails not started are reported as deferred and left unlogged,
// so a rerun the same day sends them (keyed, so never twice).
const SEND_CUTOFF_MS = 35_000;
let nowMs = () => Date.now();
/** Test seam: a fake clock for the send cutoff. `null` restores Date.now. */
export function setTriggerClockForTests(now: (() => number) | null): void {
  nowMs = now ?? (() => Date.now());
}

interface Subscriber {
  id: string;
  email: string;
  manage_token: string;
}

interface AlertPreference {
  subscriber_id: string;
  resort_id: string;
  threshold_inches: number;
  alert_subscribers: Subscriber;
  resorts: { name: string; slug: string };
}

interface SnowReport {
  resort_id: string;
  new_snow_24h: number | null;
  /** When the report was written — the webhook payload's measuredAt. */
  updated_at?: string | null;
  /** snow_reports.source: "snotel" is a station reading, "open_meteo" a weather-model estimate. */
  source?: string | null;
}

interface ResortLocation {
  id: string;
  lat: number;
  lng: number;
}

interface FreshnessSummary {
  ageHours: number | null;
  stale: boolean;
  alerted: boolean;
}

interface AlertLog {
  subscriber_id: string;
  resort_id: string;
  new_snow_inches: number;
  alert_date: string;
  kind?: "live" | "forecast" | "opening";
  storm_start_date?: string | null;
}

interface OpeningsSummary {
  /** Resorts whose confirmed_open is today. */
  resortsOpening: number;
  attempted: number;
  sent: number;
  failed: number;
  logFailures: number;
  errors?: string[];
}

const FORECAST_LOOKBACK_DAYS = 14;
const FORECAST_COOLDOWN_DAYS = 3;
const FORECAST_GROWTH_INCHES = 1;

function dateOffset(date: Date, days: number): string {
  return new Date(date.getTime() + days * 86_400_000).toISOString().slice(0, 10);
}

function daysSince(alertDate: string, today: string): number | null {
  const then = Date.parse(`${alertDate}T00:00:00Z`);
  const now = Date.parse(`${today}T00:00:00Z`);
  if (!Number.isFinite(then) || !Number.isFinite(now)) return null;
  return Math.floor((now - then) / 86_400_000);
}

function shouldSuppressForecast(
  logs: AlertLog[],
  hasMetadata: boolean,
  subscriberId: string,
  resortId: string,
  forecast: { snowInches: number; stormStartDate: string | null },
  today: string,
): boolean {
  const matching = logs.filter((log) => log.subscriber_id === subscriberId && log.resort_id === resortId);
  if (!hasMetadata) {
    // Legacy schema has no `kind` column: any matching row inside the cooldown
    // suppresses. (The kind test made this branch dead code pre-migration.)
    return matching.some((log) => (daysSince(log.alert_date, today) ?? 99) < FORECAST_COOLDOWN_DAYS);
  }
  if (!forecast.stormStartDate) {
    return matching.some((log) => log.kind === "forecast" && (daysSince(log.alert_date, today) ?? 99) < FORECAST_COOLDOWN_DAYS);
  }

  const sameStorm = matching.filter((log) =>
    log.kind === "forecast" && log.storm_start_date === forecast.stormStartDate
  );
  if (sameStorm.length > 0) {
    const highestTotal = Math.max(...sameStorm.map((log) => log.new_snow_inches));
    return forecast.snowInches < highestTotal + FORECAST_GROWTH_INCHES;
  }

  // Rows written before storm metadata was available still get a short cooldown.
  return matching.some((log) =>
    log.kind === "forecast" && !log.storm_start_date && (daysSince(log.alert_date, today) ?? 99) < FORECAST_COOLDOWN_DAYS
  );
}

async function loadAlertLogs(now: Date): Promise<{ logs: AlertLog[]; hasMetadata: boolean }> {
  const lookback = dateOffset(now, -FORECAST_LOOKBACK_DAYS);
  try {
    const response = await serviceFetch(
      `/powder_alert_log?alert_date=gte.${lookback}&select=subscriber_id,resort_id,new_snow_inches,alert_date,kind,storm_start_date`
    );
    if (response.ok) {
      // Opening-day rows share the table but belong to runOpeningDayAlerts;
      // left in, a subscriber's opening email would count as "already alerted
      // today" and swallow a real powder alert on opening day.
      const logs: AlertLog[] = await response.json();
      return { logs: logs.filter((log) => log.kind !== "opening"), hasMetadata: true };
    }
  } catch {
    // Fall through to the legacy query below.
  }

  // Older environments may not have the forecast metadata columns yet. Use a
  // short lookback supported by the original schema as a safe cooldown.
  try {
    const response = await serviceFetch(
      `/powder_alert_log?alert_date=gte.${dateOffset(now, -FORECAST_COOLDOWN_DAYS)}&select=subscriber_id,resort_id,new_snow_inches,alert_date`
    );
    if (response.ok) return { logs: await response.json(), hasMetadata: false };
  } catch {
    // A failed dedup read is treated as no rows, matching the old behavior.
  }
  return { logs: [], hasMetadata: false };
}

async function insertAlertLogs(entries: Array<Record<string, unknown>>): Promise<boolean> {
  let response: Response;
  try {
    response = await serviceFetch("/powder_alert_log", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates" },
      body: JSON.stringify(entries),
    });
  } catch {
    return false;
  }
  if (response.ok) return true;
  if (response.status !== 400 && response.status !== 404) return false;

  // Unknown-column fallback for databases that have not run the metadata migration.
  const legacyEntries = entries.map(({ kind: _kind, storm_start_date: _stormStartDate, ...entry }) => entry);
  try {
    const fallback = await serviceFetch("/powder_alert_log", {
      method: "POST",
      headers: { Prefer: "resolution=ignore-duplicates" },
      body: JSON.stringify(legacyEntries),
    });
    return fallback.ok;
  } catch {
    return false;
  }
}

// Dead-man's switch on the two production snow feeds (snotel-sync,
// model-sync — both write snow_reports on independent 6h schedules, and
// nothing else watches them). Fully isolated from the powder-alert path
// below in both directions: a broken freshness check must never block
// powder alerts, and a broken powder-alert run must never skip it. Detection
// latency is bounded by this cron's own schedule (daily, 13:00 UTC) — a feed
// that dies right after a run stays undetected for up to ~24h.
async function runFreshnessCheck(): Promise<FreshnessSummary> {
  try {
    const latestResp = await serviceFetch(
      `/snow_reports?select=updated_at&order=updated_at.desc&limit=1`
    );
    // A failed query is treated the same as an empty table — stale, not a crash.
    const latestRows: Array<{ updated_at: string }> = latestResp.ok ? await latestResp.json() : [];
    const latest = latestRows[0]?.updated_at ?? null;
    const { ageHours, stale } = checkFreshness(Date.now(), latest);

    let alerted = false;
    if (stale) {
      try {
        const result = await sendFeedFreshnessAlertEmail({ ageHours });
        alerted = result.ok;
        if (!result.ok) {
          console.error(`[alerts/trigger] freshness alert email failed: ${result.error.kind}`);
        }
      } catch (err) {
        console.error(`[alerts/trigger] freshness alert email threw:`, err);
      }
    }
    return {
      ageHours: ageHours === null ? null : Math.round(ageHours * 10) / 10,
      stale,
      alerted,
    };
  } catch (err) {
    console.error(`[alerts/trigger] freshness check failed:`, err);
    return { ageHours: null, stale: true, alerted: false };
  }
}

// ── Opening-day alerts ──────────────────────────────────────────────────────
// Resorts whose confirmed opening date is today (UTC) → one email per
// subscriber who opted in (alert_preferences.opening_day) for any of them,
// deduped through powder_alert_log rows with kind = 'opening' over the whole
// season, so a resort mails each subscriber once per season. A resort whose
// season the lift feed already started on an earlier day (feed_open, mailed
// same-day by app/api/alerts/feed-openings) is skipped here. Isolated from
// the powder branch the same way the freshness check is: nothing here can
// stop a powder alert, and a powder failure never skips this. Four batched
// reads at most; on the ~350 days a year with no opening it is one.

interface OpeningRow {
  resort_id: string;
  feed_open?: string | null;
  verified_open?: string | null;
  verified_open_basis?: string | null;
  verified_open_source?: string | null;
  resorts: { name: string; slug: string } | null;
}

/** Sends the day's opening emails and never throws — every failure lands in the summary. */
async function runOpeningDayAlerts(today: string): Promise<OpeningsSummary> {
  const summary: OpeningsSummary = { resortsOpening: 0, attempted: 0, sent: 0, failed: 0, logFailures: 0 };
  const errors = new Set<string>();
  const finish = () => (errors.size > 0 ? { ...summary, errors: [...errors] } : summary);
  const fail = (reason: string) => {
    errors.add(reason);
    summary.failed++;
    return finish();
  };

  try {
    // 1. Who opens today? A missing table (migration 020 not applied) or any
    //    other non-2xx is a failed run, not "nobody" — silence here would hide
    //    a broken cron on the one morning it matters.
    //    feed_open (migration 037) is read so a season the lift feed already
    //    started is not announced again; before 037 is applied the select
    //    falls back to the old columns.
    //    Once migration 038 exists, the day that counts is verified_open:
    //    a resort whose first public lift day was verified today (by the lift
    //    feed, a day-of check or the openings seed) is mailed, and a confirmed
    //    date alone mails nobody. The feed-openings route mails the same rows
    //    later in the day; the season-wide log keeps it to one email.
    let verifiedMode = true;
    //    Only a first day seen that day by the feed or a person is mailed
    //    (MAILABLE_VERIFIED_FILTER): migration 038's backfill and an
    //    open-by day never are, so nothing goes out retroactively.
    let openingsResp = await serviceFetch(
      `/resort_openings?verified_open=eq.${today}${MAILABLE_VERIFIED_FILTER}` +
        `&select=resort_id,verified_open,verified_open_basis,verified_open_source,resorts(name,slug)`
    );
    if (openingsResp.status === 400) {
      verifiedMode = false;
      openingsResp = await serviceFetch(
        `/resort_openings?confirmed_open=eq.${today}&select=resort_id,feed_open,resorts(name,slug)`
      );
    }
    if (openingsResp.status === 400) {
      openingsResp = await serviceFetch(`/resort_openings?confirmed_open=eq.${today}&select=resort_id,resorts(name,slug)`);
    }
    if (!openingsResp.ok) return fail("openings_query_failed");
    const openingRows: OpeningRow[] = await openingsResp.json();
    const opening = (verifiedMode ? openingRows.filter(isMailableVerifiedRow) : cronOpeningsToMail(openingRows, today)).filter((row) => row.resorts !== null);
    summary.resortsOpening = opening.length;
    if (opening.length === 0) return finish();

    const resortIds = opening.map((row) => row.resort_id);
    const idList = resortIds.map((id) => `"${id}"`).join(",");

    // 2. Everyone who asked, the dedupe log, and cam counts — independent reads, in parallel.
    const [prefsResp, logResp, camsResp] = await Promise.all([
      serviceFetch(
        `/alert_preferences?resort_id=in.(${idList})&opening_day=is.true&select=subscriber_id,resort_id,alert_subscribers(id,email,manage_token)`
      ),
      // Season-wide: an opening email already sent this season (by either path) is never repeated.
      serviceFetch(`/powder_alert_log?kind=eq.opening&alert_date=gte.${seasonLogStart()}&resort_id=in.(${idList})&select=subscriber_id,resort_id`),
      serviceFetch(`/cams?resort_id=in.(${idList})&is_active=eq.true&select=resort_id`),
    ]);
    if (!prefsResp.ok) return fail("openings_prefs_query_failed");
    // Fail closed on the dedupe read: a second email is the one outcome this
    // branch exists to prevent, so with no log we send nothing and say why.
    if (!logResp.ok) return fail("openings_log_query_failed");
    const prefs: OpeningPreference[] = await prefsResp.json();
    const alreadySent: OpeningLogEntry[] = await logResp.json();
    // Cam counts are decoration on the email; a failed read renders "Watch the cams →".
    const camRows: Array<{ resort_id: string }> = camsResp.ok ? await camsResp.json() : [];
    const camCount = new Map<string, number>();
    for (const cam of camRows) camCount.set(cam.resort_id, (camCount.get(cam.resort_id) ?? 0) + 1);

    const openings: OpeningTodayResort[] = opening.map((row) => ({
      resort_id: row.resort_id,
      name: row.resorts!.name,
      slug: row.resorts!.slug,
      camCount: camCount.get(row.resort_id) ?? 0,
    }));
    const plans = planOpeningDayEmails(openings, prefs, alreadySent);
    summary.attempted = plans.length;
    if (plans.length === 0) return finish();

    // 3. Send, then log. The log insert has NO legacy fallback that strips
    //    `kind`: a row written as the default 'live' with 0″ would suppress
    //    that subscriber's real powder alert for the day (see loadAlertLogs).
    const dateLabel = formatOpeningDate(today, "long");
    for (const plan of plans) {
      try {
        await sendOpeningDayEmail({
          email: plan.subscriber.email,
          manageToken: plan.subscriber.manage_token,
          dateLabel,
          resorts: plan.resorts,
          idempotencyKey: `opening-day/${plan.subscriber.id}/${today}`,
        });
        summary.sent++;
      } catch (err) {
        console.error(`[alerts/trigger] opening-day email to ${plan.subscriber.email} failed:`, err);
        summary.failed++;
        if (err instanceof EmailSendError) {
          errors.add(`${err.kind}${err.resendErrorName ? `:${err.resendErrorName}` : ""}`);
        } else {
          errors.add(err instanceof Error ? err.name : "unknown_error");
        }
        continue;
      }

      const logEntries = plan.resortIds.map((resortId) => ({
        subscriber_id: plan.subscriber.id,
        resort_id: resortId,
        new_snow_inches: 0,
        alert_date: today,
        kind: "opening",
        storm_start_date: null,
      }));
      let logged = false;
      try {
        const logInsert = await serviceFetch("/powder_alert_log", {
          method: "POST",
          headers: { Prefer: "resolution=ignore-duplicates" },
          body: JSON.stringify(logEntries),
        });
        logged = logInsert.ok;
        if (!logInsert.ok) console.error("[alerts/trigger] opening-day log insert failed:", await logInsert.text());
      } catch (err) {
        console.error("[alerts/trigger] opening-day log insert threw:", err);
      }
      if (!logged) {
        summary.logFailures++;
        summary.failed++;
        errors.add("log_insert_failed");
      }
    }
    return finish();
  } catch (err) {
    console.error("[alerts/trigger] opening-day branch failed:", err);
    // A named error (TimeoutError, AbortError) is more useful than "Error".
    return fail(err instanceof Error && err.name !== "Error" ? err.name : "openings_branch_threw");
  }
}

// ── The run ─────────────────────────────────────────────────
// Checks latest SNOTEL data against subscriber thresholds, fires emails and
// signed webhooks. Returns the response body and status; runAlertTrigger
// wraps it with the run log and the PostHog event so every exit path below
// — early returns included — closes the run row.

export interface TriggerResult {
  status: number;
  body: Record<string, unknown>;
}

async function runTrigger(startedAt: Date, runStartMs: number): Promise<TriggerResult> {
  // Runs regardless of what happens below — see runFreshnessCheck's isolation note.
  const freshness = await runFreshnessCheck();

  // One calendar day for the whole run (UTC, matching alert_date and
  // resort_openings.confirmed_open), so the opening branch and the powder
  // branch cannot straddle midnight and disagree.
  const today = startedAt.toISOString().slice(0, 10); // YYYY-MM-DD

  // Independent of the powder path below — see runOpeningDayAlerts. Its
  // failures are reported in every response and fail the run like any other.
  const openings = await runOpeningDayAlerts(today);
  const openingsStatus = openings.failed > 0 ? 500 : 200;

  // 1. Load all alert preferences with subscriber + resort info
  const prefsResp = await serviceFetch(
    `/alert_preferences?select=subscriber_id,resort_id,threshold_inches,alert_subscribers(id,email,manage_token),resorts(name,slug)`
  );
  if (!prefsResp.ok) {
    return { status: 500, body: { error: "Failed to load preferences", freshness, openings } };
  }
  const prefs: AlertPreference[] = await prefsResp.json();
  const subscribers = new Set(prefs.map((p) => p.subscriber_id)).size;

  if (prefs.length === 0) {
    return {
      status: openingsStatus,
      body: {
        ok: openings.failed === 0,
        attempted: 0,
        sent: 0,
        failed: 0,
        logFailures: 0,
        subscribers,
        message: "No active subscriptions",
        freshness,
        openings,
      },
    };
  }

  // 2. Load latest snow reports for all relevant resort IDs
  const resortIds = [...new Set(prefs.map((p) => p.resort_id))];
  const snowQuery = `/latest_snow_reports?resort_id=in.(${resortIds.map((id) => `"${id}"`).join(",")})`;
  let snowResp = await serviceFetch(`${snowQuery}&select=resort_id,new_snow_24h,updated_at,source`);
  // `source` only labels the alert. The view is recreated by hand in
  // production; one that does not expose the column must not stop the
  // alerts, so the select falls back to the old columns (unlabelled, as before).
  if (snowResp.status === 400) {
    snowResp = await serviceFetch(`${snowQuery}&select=resort_id,new_snow_24h,updated_at`);
  }
  if (!snowResp.ok) {
    return { status: 500, body: { error: "Failed to load snow reports", freshness, openings } };
  }
  const snowReports: SnowReport[] = await snowResp.json();
  const snowByResort = new Map(snowReports.map((s) => [s.resort_id, s.new_snow_24h ?? 0]));
  const snowMeasuredAt = new Map(snowReports.map((s) => [s.resort_id, s.updated_at ?? null]));
  // Alerts fire on a weather-model estimate too (resorts with no station);
  // the source rides along so the email and the webhook can say which it was.
  const snowSource = new Map(snowReports.map((s) => [s.resort_id, s.source ?? null]));

  // Alerts use seven-day Open-Meteo forecasts. US resort pages use NWS,
  // so their numbers can differ. Forecast failures must not block live alerts.
  const forecastByResort = new Map<string, WeatherPeriod[]>();
  try {
    const locationsResp = await serviceFetch(
      `/resorts?id=in.(${resortIds.map((id) => `"${id}"`).join(",")})&select=id,lat,lng`
    );
    const locations: ResortLocation[] = locationsResp.ok ? await locationsResp.json() : [];
    await Promise.all(locations.map(async (location) => {
      try {
        const periods = await getOpenMeteoForecast(location.lat, location.lng);
        if (periods) forecastByResort.set(location.id, periods);
      } catch {
        // Includes malformed provider responses; omit only this resort's forecast.
      }
    }));
  } catch {
    // Location lookup is optional too: continue with the live reports already loaded.
  }

  // 3. Group triggered alerts by subscriber
  // Map: subscriber_id → { subscriber, alerts[] }
  const { logs, hasMetadata } = await loadAlertLogs(new Date());
  const todayLog = logs.filter((log) => log.alert_date === today);

  type AlertEntry = {
    resortName: string;
    slug: string;
    newSnow: number;
    threshold: number;
    resort_id: string;
    forecastLeadDays?: number;
    forecastDays?: number;
    stormStartDate?: string | null;
    /** Report alerts only: the report's snow_reports.source, when the row carries one. */
    source?: string;
    /** Report alerts only: true when that source is the Open-Meteo weather model. */
    modelEstimate?: boolean;
  };
  const bySubscriber = new Map<string, { subscriber: Subscriber; alerts: AlertEntry[] }>();

  for (const pref of prefs) {
    const newSnow = snowByResort.get(pref.resort_id) ?? 0;
    const periods = forecastByResort.get(pref.resort_id);
    // Include tomorrow. A qualifying live reading takes priority, and the existing
    // subscriber/resort/day log deduplicates either kind of alert for today.
    const forecast = periods ? findForecastAlert(periods, pref.threshold_inches) : null;
    const hasLiveAlert = newSnow >= pref.threshold_inches;
    if (!hasLiveAlert && !forecast) continue;

    const todayRows = todayLog.filter((log) =>
      log.subscriber_id === pref.subscriber_id && log.resort_id === pref.resort_id
    );
    if (hasLiveAlert && todayRows.length > 0) continue;
    if (!hasLiveAlert && todayRows.some((log) => log.kind !== "forecast")) continue;
    if (!hasLiveAlert && forecast && shouldSuppressForecast(
      logs,
      hasMetadata,
      pref.subscriber_id,
      pref.resort_id,
      forecast,
      today,
    )) continue;

    const source = hasLiveAlert ? snowSource.get(pref.resort_id) ?? null : null;
    const sub = pref.alert_subscribers;
    if (!bySubscriber.has(pref.subscriber_id)) {
      bySubscriber.set(pref.subscriber_id, { subscriber: sub, alerts: [] });
    }
    bySubscriber.get(pref.subscriber_id)!.alerts.push({
      resortName: pref.resorts.name,
      slug: pref.resorts.slug,
      newSnow: hasLiveAlert ? newSnow : forecast!.snowInches,
      threshold: pref.threshold_inches,
      resort_id: pref.resort_id,
      ...(hasLiveAlert ? {} : {
        forecastLeadDays: forecast!.leadDays,
        forecastDays: forecast!.forecastDays,
        stormStartDate: forecast!.stormStartDate,
      }),
      ...(source ? { source } : {}),
      ...(source === "open_meteo" ? { modelEstimate: true } : {}),
    });
  }

  if (bySubscriber.size === 0) {
    return {
      status: openingsStatus,
      body: {
        ok: openings.failed === 0,
        attempted: 0,
        sent: 0,
        failed: 0,
        logFailures: 0,
        subscribers,
        message: "No thresholds exceeded",
        freshness,
        openings,
      },
    };
  }

  // 4. Send emails and log
  const attempted = bySubscriber.size;
  let sent = 0;
  let failed = 0;
  let logFailures = 0;
  let deferred = 0;
  // Distinct failure reasons, surfaced in the response so a dead API key shows
  // up in the cron result itself instead of only in the logs.
  const errors = new Set<string>();

  for (const [subscriberId, { subscriber, alerts }] of bySubscriber) {
    if (nowMs() - runStartMs > SEND_CUTOFF_MS) {
      deferred++;
      failed++;
      errors.add("deadline_deferred");
      continue;
    }
    try {
      await sendPowderAlertEmail({
        email: subscriber.email,
        manageToken: subscriber.manage_token,
        alerts,
        idempotencyKey: `powder-alert/${subscriberId}/${today}`,
      });

      // Log sent alerts (ON CONFLICT DO NOTHING for dedup safety)
      const logEntries = alerts.map((a) => ({
        subscriber_id: subscriberId,
        resort_id: a.resort_id,
        new_snow_inches: Math.round(a.newSnow),
        alert_date: today,
        kind: a.forecastLeadDays != null ? "forecast" : "live",
        storm_start_date: a.forecastLeadDays != null ? a.stormStartDate ?? null : null,
      }));

      sent++;
      if (!await insertAlertLogs(logEntries)) {
        logFailures++;
        failed++;
        errors.add("log_insert_failed");
      }
    } catch (err) {
      console.error(`[alerts/trigger] Failed to send to ${subscriber.email}:`, err);
      failed++;
      if (err instanceof EmailSendError) {
        errors.add(`${err.kind}${err.resendErrorName ? `:${err.resendErrorName}` : ""}`);
      } else {
        errors.add(err instanceof Error ? err.name : "unknown_error");
      }
    }
  }

  // 5. Webhooks: one signed powder.alert per (destination, resort), for the
  //    same alerts the emails carried. Independent of the email outcome — a
  //    Resend outage must not silence a subscriber's own endpoint — and
  //    never a reason to fail the run: a dead endpoint is the subscriber's,
  //    and the consecutive-failure counter disables it after ten runs.
  //    Dedupe across days rides on powder_alert_log like the emails do, so
  //    an alert whose email failed (and was not logged) is re-sent to the
  //    webhook the next day under a new webhook-id; receivers that need
  //    exactly-once should key on resort slug + measuredAt.
  const eventsBySubscriber = new Map<string, PowderAlertEvent[]>();
  for (const [subscriberId, { alerts }] of bySubscriber) {
    eventsBySubscriber.set(
      subscriberId,
      alerts.map((a) => {
        const url = `${SITE_URL}/resorts/${a.slug}`;
        const forecast = a.forecastLeadDays != null;
        return buildPowderAlertEvent({
          resort: { slug: a.slug, name: a.resortName, url },
          inches: a.newSnow,
          kind: forecast ? "forecast" : "measured",
          // Additive: `kind` stays "measured" for every report alert; `source`
          // says whether the report was a station reading or a model estimate.
          ...(forecast || !a.source ? {} : { source: a.source }),
          measuredAt: (forecast ? null : snowMeasuredAt.get(a.resort_id)) ?? startedAt.toISOString(),
          url,
          threshold: a.threshold,
          ...(forecast
            ? { stormStartDate: a.stormStartDate ?? null, forecastDays: a.forecastDays, leadDays: a.forecastLeadDays }
            : {}),
        });
      }),
    );
  }
  const destinations = await loadWebhookDestinations([...bySubscriber.keys()]);
  const webhooks = await fanOutWebhooks(
    destinations,
    eventsBySubscriber,
    startedAt.getTime() + WEBHOOK_BUDGET_MS,
  );

  const summary = {
    ok: failed === 0 && openings.failed === 0,
    attempted,
    sent,
    failed,
    logFailures,
    ...(deferred > 0 ? { deferred } : {}),
    subscribers,
    ...(errors.size > 0 ? { errors: [...errors] } : {}),
    freshness,
    openings,
    webhooks,
  };

  console.log(
    `[alerts/trigger] Done — ${sent}/${attempted} emails sent, ${failed} failed` +
      (errors.size > 0 ? ` (${[...errors].join(", ")})` : "") +
      (webhooks.attempted > 0 ? `; webhooks ${webhooks.delivered}/${webhooks.attempted} delivered` : "") +
      (openings.resortsOpening > 0
        ? `; opening day at ${openings.resortsOpening} resort${openings.resortsOpening === 1 ? "" : "s"}: ${openings.sent}/${openings.attempted} emails sent`
        : "")
  );

  // Any failure is reported as a failed cron run — otherwise a broken key stays
  // invisible until someone reads the logs.
  return { status: failed > 0 || openings.failed > 0 ? 500 : 200, body: summary };
}

/**
 * One full, logged run. Run log (migration 023): a row is opened before
 * anything else runs and closed on every exit, so a run that crashed mid-way
 * is visible as a row with finished_at null. Both writes are best-effort —
 * see lib/alerts/run-log. Never throws: a thrown run is a 500 result.
 */
export async function runAlertTrigger(startedAt: Date = new Date()): Promise<TriggerResult> {
  const runStartMs = nowMs();
  const runId = await openRun(startedAt);

  let result: TriggerResult;
  try {
    result = await runTrigger(startedAt, runStartMs);
  } catch (err) {
    console.error("[alerts/trigger] run threw:", err);
    result = { status: 500, body: { ok: false, error: err instanceof Error && err.name !== "Error" ? err.name : "trigger_threw" } };
  }

  const finishedAt = new Date();
  const row = shapeRunRow(result.body, finishedAt, result.status);
  const runLogged = await closeRun(runId, row);
  await capturePostHogEvent(RUN_EVENT_NAME, runEventProperties(row, startedAt, finishedAt, result.status));

  return {
    status: result.status,
    body: {
      ...result.body,
      run: { id: runId, logged: runLogged, startedAt: startedAt.toISOString(), finishedAt: finishedAt.toISOString() },
    },
  };
}
