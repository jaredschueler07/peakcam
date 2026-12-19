// Every link is built from the canonical SITE_URL — no env override. The old
// NEXT_PUBLIC_SITE_URL fallback meant an apex or preview value put a redirect
// (or a dead localhost link) in front of every CTA a subscriber receives.
import { SITE_URL } from "@/lib/site";
import { Resend } from "resend";
import type { CreateEmailOptions, CreateEmailResponse } from "resend";
import {
  createSendGate,
  DEFAULT_MIN_INTERVAL_MS,
  isRetryableRateLimit,
  MAX_RATE_LIMIT_RETRIES,
  rateLimitRetryDelayMs,
  realSleep,
  type MailBudget,
  type SendGate,
  type SendGateOptions,
} from "@/lib/email-rate-limit";

const FROM = "PeakCam Alerts <alerts@send.peakcam.io>";
const SEND_TIMEOUT_MS = 10_000;

/**
 * Escapes text for interpolation into the HTML templates below. Resort names
 * are database-controlled today, but they are still the one free-text value
 * that reaches subscribers' inboxes.
 */
export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

// ─── Sending core ─────────────────────────────────────────────────────────────
//
// The Resend SDK does NOT throw on API errors — it resolves `{ data, error }`.
// Every send therefore has to inspect `error`, or a dead key / unverified
// domain / rate limit is indistinguishable from a delivered email.

/** The slice of the Resend client we use — lets tests inject a fake. */
export interface EmailClient {
  emails: { send(payload: CreateEmailOptions, options?: { idempotencyKey?: string }): Promise<CreateEmailResponse> };
}

export type EmailFailureKind = "missing_key" | "malformed_key" | "api_error";

export interface EmailFailure {
  kind: EmailFailureKind;
  /** Resend error code (`validation_error`, `invalid_api_key`, …) when kind is api_error. */
  name?: string;
  message: string;
  statusCode?: number | null;
}

export type EmailResult =
  | { ok: true; id: string | undefined; error?: undefined }
  | { ok: false; id?: undefined; error: EmailFailure };

export class EmailSendError extends Error {
  readonly kind: EmailFailureKind;
  readonly emailType: string;
  readonly to: string;
  readonly resendErrorName?: string;
  readonly statusCode?: number | null;

  constructor(emailType: string, to: string, failure: EmailFailure) {
    super(`${emailType} email to ${to} failed: ${failure.name ?? failure.kind}: ${failure.message}`);
    this.name = "EmailSendError";
    this.kind = failure.kind;
    this.emailType = emailType;
    this.to = to;
    this.resendErrorName = failure.name;
    this.statusCode = failure.statusCode;
  }
}

/**
 * Local, network-free validation of the API key's shape. Distinguishes the two
 * failure modes we can detect without a round trip; the third (a well-formed
 * key the API rejects) can only surface on a real send.
 */
export function checkResendApiKey(key: string | undefined): {
  ok: boolean;
  problem: "missing" | "malformed" | null;
  message?: string;
} {
  const trimmed = key?.trim();
  if (!trimmed) {
    return {
      ok: false,
      problem: "missing",
      message: "RESEND_API_KEY is not set — no transactional email can be sent.",
    };
  }
  if (!trimmed.startsWith("re_") || trimmed.length < 10) {
    return {
      ok: false,
      problem: "malformed",
      message:
        `RESEND_API_KEY does not look like a Resend key (expected a re_ prefix, got ${trimmed.length} chars ` +
        `starting "${trimmed.slice(0, 3)}") — check the value in the Vercel project env.`,
    };
  }
  return { ok: true, problem: null };
}

/** Test seam: inject a fake client for the module-level send paths. */
let clientOverride: EmailClient | null = null;
export function setEmailClientForTests(client: EmailClient | null): void {
  clientOverride = client;
}

// Every send in this process goes through one gate, so the powder-alert
// cron, opening-day emails and signup mail together stay under Resend's
// per-second limit. See lib/email-rate-limit.ts.
const defaultGateOptions: SendGateOptions = {
  minIntervalMs: DEFAULT_MIN_INTERVAL_MS,
  // Slot spacing is elapsed time, independent of wall-clock adjustments.
  now: () => performance.now(),
  sleep: realSleep,
};
let gateOptions: SendGateOptions = defaultGateOptions;
let sendGate: SendGate = createSendGate(gateOptions);

// The per-send timeout timer. Unref'd: the send it races keeps the process alive.
const realTimeoutSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    (timer as { unref?: () => void }).unref?.();
  });
let timeoutSleep: (ms: number) => Promise<void> = realTimeoutSleep;

/** Test seam: a gate with a fake clock and sleep. `null` restores the real one. */
export function setEmailRateLimitForTests(
  options: (Partial<SendGateOptions> & { timeoutSleep?: (ms: number) => Promise<void> }) | null
): void {
  const { timeoutSleep: fakeTimeout, ...gate } = options ?? {};
  gateOptions = options ? { ...defaultGateOptions, ...gate } : defaultGateOptions;
  sendGate = createSendGate(gateOptions);
  timeoutSleep = fakeTimeout ?? realTimeoutSleep;
}

function resolveClient(explicit?: EmailClient): EmailClient | EmailFailure {
  if (explicit) return explicit;
  if (clientOverride) return clientOverride;
  const key = checkResendApiKey(process.env.RESEND_API_KEY);
  if (!key.ok) {
    return { kind: key.problem === "missing" ? "missing_key" : "malformed_key", message: key.message! };
  }
  return new Resend(process.env.RESEND_API_KEY!.trim()) as unknown as EmailClient;
}

/** Best-guess remediation hint, keyed off the Resend error code. */
function likelyCause(name: string, message: string): string {
  if (/domain is not verified/i.test(message)) {
    return `the sending domain in FROM (${FROM}) is not verified in Resend — add and verify it, or send from a verified subdomain`;
  }
  switch (name) {
    case "missing_api_key":
    case "invalid_api_key":
      return "RESEND_API_KEY is not a key Resend recognises — check the value in the Vercel project env";
    case "restricted_api_key":
      return "the API key exists but lacks sending permission — issue a full-access or sending key";
    case "invalid_from_address":
      return `the FROM address (${FROM}) is not usable with this account`;
    case "rate_limit_exceeded":
      return "Resend kept refusing at its per-second rate limit — this send was dropped";
    case "daily_quota_exceeded":
    case "monthly_quota_exceeded":
      return "the Resend account is over quota / rate limited — this send was dropped";
    case "validation_error":
      return "Resend rejected the request payload (address or fields)";
    default:
      return "see the Resend error message above";
  }
}

/**
 * Send one email and classify the outcome. Never throws for delivery problems —
 * it returns them, and always logs them under the stable `[email]` prefix so a
 * broken key is greppable in Vercel logs even if a caller ignores the result.
 */
export async function sendEmail(
  opts: {
    emailType: string;
    to: string;
    payload: Omit<CreateEmailOptions, "from" | "to">;
    /** Log-line prefix, so each subsystem's failures stay greppable. */
    logPrefix?: string;
    /**
     * Resend Idempotency-Key (kept 24 h). A rerun with the same key gets the
     * first answer back instead of a second email, so a crashed or
     * overlapping run cannot mail anyone twice.
     */
    idempotencyKey?: string;
    budget?: MailBudget;
  },
  client?: EmailClient
): Promise<EmailResult> {
  const tag = `[${opts.logPrefix ?? "email"}]`;
  const resolved = resolveClient(client);
  if (!("emails" in resolved)) {
    console.error(`${tag} ${opts.emailType} to ${opts.to} not sent — ${resolved.message}`);
    return { ok: false, error: resolved };
  }

  let response: CreateEmailResponse;
  for (let attempt = 0; ; attempt++) {
    const admitted = await sendGate.acquire(opts.budget?.remaining());
    const timeout = Math.min(SEND_TIMEOUT_MS, opts.budget?.remaining() ?? Infinity);
    if (!admitted || timeout <= 0) {
      return { ok: false, error: { kind: "api_error", name: "deadline_deferred", message: "Mail budget expired" } };
    }
    try {
      // The SDK has no request timeout; a call that never answers would hold
      // the cron until the platform kills it.
      response = await Promise.race([
        resolved.emails.send(
          { ...opts.payload, from: FROM, to: opts.to } as CreateEmailOptions,
          opts.idempotencyKey ? { idempotencyKey: opts.idempotencyKey } : undefined,
        ),
        timeoutSleep(timeout).then((): never => {
          throw new Error(`no answer from Resend in ${timeout} ms`);
        }),
      ]);
    } catch (err) {
      // Network/transport failure — the SDK does throw for these. Not
      // retried: the request may have been accepted, and a retry could
      // mail the subscriber twice.
      const message = err instanceof Error ? err.message : String(err);
      console.error(`${tag} ${opts.emailType} to ${opts.to} failed (transport): ${message}`);
      return { ok: false, error: { kind: "api_error", name: "transport_error", message } };
    }

    if (!response.error || attempt >= MAX_RATE_LIMIT_RETRIES) break;
    const headers = (response as { headers?: Record<string, string> | null }).headers;
    const delay = rateLimitRetryDelayMs(attempt, headers);
    if (isRetryableRateLimit(response.error)) {
      if (opts.budget && !opts.budget.reserveRetry(delay)) break;
      // A 429 means Resend did not take the email, so sending it again is
      // safe. Hold every send back for the wait, not just this one.
      console.warn(
        `${tag} ${opts.emailType} to ${opts.to} rate limited by Resend — retry ${attempt + 1} of ${MAX_RATE_LIMIT_RETRIES} in ${delay} ms`
      );
      sendGate.pause(delay);
    } else if (opts.idempotencyKey && response.error.name === "concurrent_idempotent_requests") {
      // Most duplicate workers finish their first send in a fraction of a second.
      const conflictDelay = opts.budget && attempt === 0 && !headers?.["retry-after"] && !headers?.["Retry-After"]
        ? 200 : delay;
      if (opts.budget && !opts.budget.reserveRetry(conflictDelay)) break;
      // Another run is sending this same email right now. Wait and ask again:
      // Resend then replays that send's answer instead of sending a second
      // email, or, if that send failed, takes this one.
      console.warn(
        `${tag} ${opts.emailType} to ${opts.to} is being sent under ${opts.idempotencyKey} by another run — asking again in ${conflictDelay} ms`
      );
      await gateOptions.sleep(conflictDelay);
    } else {
      break;
    }
  }

  // 409 invalid_idempotent_request on a keyed send: an email under this key
  // already went out today with a different body (a rerun whose snow numbers
  // moved). It was sent, so this is not a failure and not a second email.
  if (opts.idempotencyKey && response.error?.name === "invalid_idempotent_request") {
    console.log(`${tag} ${opts.emailType} to ${opts.to} already sent under ${opts.idempotencyKey} — not sent again`);
    return { ok: true, id: undefined };
  }

  if (response.error) {
    const { name, message, statusCode } = response.error;
    console.error(
      `${tag} ${opts.emailType} to ${opts.to} FAILED — ${name}` +
        `${statusCode ? ` (HTTP ${statusCode})` : ""}: ${message} — likely cause: ${likelyCause(name, message)}`
    );
    return { ok: false, error: { kind: "api_error", name, message, statusCode } };
  }

  return { ok: true, id: response.data?.id };
}

async function sendOrThrow(
  emailType: string,
  to: string,
  payload: Omit<CreateEmailOptions, "from" | "to">,
  client?: EmailClient,
  idempotencyKey?: string,
  budget?: MailBudget
): Promise<void> {
  const result = await sendEmail({ emailType, to, payload, idempotencyKey, budget }, client);
  if (!result.ok) throw new EmailSendError(emailType, to, result.error);
}

// ─── Welcome email ────────────────────────────────────────────────────────────

/** Throws {@link EmailSendError} if the mail was not accepted by Resend. */
export async function sendWelcomeEmail(
  params: {
    email: string;
    confirmationToken: string;
    idempotencyKey?: string;
    resortNames: string[];
  },
  client?: EmailClient
) {
  const confirmationUrl = `${SITE_URL}/alerts/manage?token=${params.confirmationToken}`;
  const resortList = params.resortNames.map((n) => `<li>${escapeHtml(n)}</li>`).join("");

  await sendOrThrow("welcome", params.email, {
    subject: "Confirm your PeakCam powder alerts",
    html: buildEmailHtml({
      preheader: `Confirm your request within 24 hours.`,
      title: "Confirm your powder alerts",
      body: `
        <p>Someone requested powder alerts for:</p>
        <ul style="margin: 16px 0; padding-left: 20px; color: #94a3b8;">${resortList}</ul>
        <p>Open the link and confirm within 24 hours to start receiving alerts. If this wasn't you, ignore this message.</p>
      `,
      ctaUrl: confirmationUrl,
      ctaLabel: "Review and confirm alerts",
    }),
  }, client, params.idempotencyKey);
}

// ─── Existing-subscriber manage link ──────────────────────────────────────────
// Sent when /api/alerts/subscribe is called with an address that is already
// subscribed. The endpoint has no proof the caller owns that address, so it
// must not apply the requested changes; mailing the manage link puts the edit
// in the hands of whoever actually reads the inbox. The copy deliberately does
// not echo back the resorts the caller asked for — that request may not have
// come from the subscriber.

/** Throws {@link EmailSendError} if the mail was not accepted by Resend. */
export async function sendManageLinkEmail(
  params: {
    email: string;
    manageToken: string;
    idempotencyKey?: string;
  },
  client?: EmailClient
) {
  const manageUrl = `${SITE_URL}/alerts/manage?token=${params.manageToken}`;

  await sendOrThrow("manage_link", params.email, {
    subject: "Your PeakCam powder alerts",
    html: buildEmailHtml({
      preheader: "You're already subscribed — here's your link to change what you follow.",
      title: "You're already on the list.",
      body: `
        <p>Someone just used this address to sign up for powder alerts on PeakCam,
        and it's already subscribed — so nothing has been changed.</p>
        <p>Use the link below to add resorts, adjust your snow thresholds, turn
        opening-day emails on or off, or unsubscribe. If this wasn't you, you can
        ignore this email; your alerts are exactly as you left them.</p>
      `,
      ctaUrl: manageUrl,
      ctaLabel: "Manage your alerts",
      manageUrl,
    }),
  }, client, params.idempotencyKey);
}

// ─── Powder alert email ───────────────────────────────────────────────────────

/** Throws {@link EmailSendError} if the mail was not accepted by Resend. */
export async function sendPowderAlertEmail(
  params: {
    email: string;
    manageToken: string;
    /** `modelEstimate`: a report alert whose number is a weather-model estimate (snow_reports.source = 'open_meteo'), not a station reading. */
    alerts: Array<{ resortName: string; slug: string; newSnow: number; threshold: number; forecastLeadDays?: number; forecastDays?: number; modelEstimate?: boolean }>;
    idempotencyKey?: string;
    budget?: MailBudget;
  },
  client?: EmailClient
) {
  const manageUrl = `${SITE_URL}/alerts/manage?token=${params.manageToken}`;

  const topResort = params.alerts[0];
  const hasForecast = params.alerts.some(a => a.forecastLeadDays != null);
  const allForecast = params.alerts.every(a => a.forecastLeadDays != null);
  // A report alert can rest on a weather-model estimate (resorts with no
  // station). Those rows say so, and an email made only of them does not
  // claim powder "dropped". A measured row reads exactly as before.
  const isModel = (a: (typeof params.alerts)[number]) => a.forecastLeadDays == null && a.modelEstimate === true;
  const reportAlerts = params.alerts.filter(a => a.forecastLeadDays == null);
  const anyModel = reportAlerts.some(isModel);
  const allModel = reportAlerts.length > 0 && reportAlerts.every(isModel);
  const subject = params.alerts.length === 1
    ? topResort.forecastLeadDays != null
      ? `${topResort.newSnow}" over ${topResort.forecastDays ?? 3} days at ${topResort.resortName} in ${topResort.forecastLeadDays} day${topResort.forecastLeadDays === 1 ? "" : "s"} — PeakCam`
      : isModel(topResort)
        ? `About ${topResort.newSnow}" of new snow at ${topResort.resortName} (model estimate) — PeakCam`
        : `${topResort.newSnow}" of new snow at ${topResort.resortName} — PeakCam`
    : `${allForecast ? "Snow forecast" : hasForecast ? "Fresh snow and forecasts" : "Powder"} at ${params.alerts.length} resorts — PeakCam`;

  const alertRows = params.alerts
    .map(
      (a) => `
      <tr>
        <td style="padding: 12px 0; border-bottom: 1px solid #1e293b;">
          <a href="${SITE_URL}/resorts/${a.slug}"
             style="color: #22d3ee; font-weight: 600; text-decoration: none;">
            ${escapeHtml(a.resortName)}
          </a>
        </td>
        <td style="padding: 12px 0; border-bottom: 1px solid #1e293b; text-align: right;">
          <span style="color: #a78bfa; font-family: monospace; font-size: 20px; font-weight: 700;">
            +${a.newSnow}"
          </span>
          <span style="color: #64748b; font-size: 12px; display: block;">${a.forecastLeadDays ? `forecast in ${a.forecastLeadDays} day${a.forecastLeadDays === 1 ? "" : "s"}` : isModel(a) ? "in 24h · model estimate" : "in 24h"}</span>
        </td>
      </tr>`
    )
    .join("");

  await sendOrThrow("powder_alert", params.email, {
    subject,
    html: buildEmailHtml({
      preheader: isModel(topResort)
        ? `About ${topResort.newSnow}" of new snow at ${escapeHtml(topResort.resortName)} (model estimate)${params.alerts.length > 1 ? ` and ${params.alerts.length - 1} more` : ""}.`
        : `${topResort.newSnow}" of ${topResort.forecastLeadDays ? "forecast" : "fresh"} snow at ${escapeHtml(topResort.resortName)}${params.alerts.length > 1 ? ` and ${params.alerts.length - 1} more` : ""}.`,
      title: allForecast ? "Storm inbound." : hasForecast ? "Fresh snow and storms ahead." : allModel ? "The model says fresh snow." : "Fresh powder dropped.",
      body: `
        <table style="width: 100%; border-collapse: collapse; margin: 24px 0;">
          <tbody>${alertRows}</tbody>
        </table>${anyModel ? `
        <p style="color: #64748b; font-size: 12px;">Model estimate: no snow sensor sits near the resort, so the number comes from a weather model, not a measurement. Check the cams before you drive.</p>` : ""}
      `,
      ctaUrl: `${SITE_URL}/resorts/${topResort.slug}`,
      ctaLabel: `Check conditions at ${escapeHtml(topResort.resortName)}`,
      manageUrl,
    }),
  }, client, params.idempotencyKey, params.budget);
}

// ─── Opening-day email ────────────────────────────────────────────────────────
// Sent by the /api/alerts/trigger cron on the morning a resort's confirmed
// opening date arrives, to subscribers who ticked "email me the morning a
// selected resort opens" (alert_preferences.opening_day). One email per
// subscriber per day listing every resort of theirs that opens.

export interface OpeningDayEmailResort {
  resortName: string;
  slug: string;
  /** Active cams on the resort page; 0 renders the link without a count. */
  camCount: number;
}

/** Throws {@link EmailSendError} if the mail was not accepted by Resend. */
export async function sendOpeningDayEmail(
  params: {
    email: string;
    manageToken: string;
    /** Opening day, already formatted for people ("Friday, November 13, 2026"). */
    dateLabel: string;
    resorts: OpeningDayEmailResort[];
    idempotencyKey?: string;
    budget?: MailBudget;
  },
  client?: EmailClient
) {
  const manageUrl = `${SITE_URL}/alerts/manage?token=${params.manageToken}`;
  const first = params.resorts[0];
  const others = params.resorts.length - 1;

  const subject = params.resorts.length === 1
    ? `${first.resortName} opens today — PeakCam`
    : `${params.resorts.length} of your resorts open today — PeakCam`;

  const rows = params.resorts
    .map(
      (r) => `
      <tr>
        <td style="padding: 12px 0; border-bottom: 1px solid #1e293b;">
          <a href="${SITE_URL}/resorts/${r.slug}"
             style="color: #22d3ee; font-weight: 600; text-decoration: none;">
            ${escapeHtml(r.resortName)}
          </a>
          <span style="color: #64748b; font-size: 12px; display: block;">Opening day</span>
        </td>
        <td style="padding: 12px 0; border-bottom: 1px solid #1e293b; text-align: right;">
          <a href="${SITE_URL}/resorts/${r.slug}"
             style="color: #a78bfa; font-weight: 600; font-size: 13px; text-decoration: none;">
            ${r.camCount > 0 ? `Watch ${r.camCount} cam${r.camCount === 1 ? "" : "s"} →` : "Watch the cams →"}
          </a>
        </td>
      </tr>`
    )
    .join("");

  await sendOrThrow("opening_day", params.email, {
    subject,
    html: buildEmailHtml({
      preheader: `${escapeHtml(first.resortName)}${others > 0 ? ` and ${others} more` : ""} open${params.resorts.length === 1 ? "s" : ""} for the season today, ${escapeHtml(params.dateLabel)}.`,
      title: params.resorts.length === 1 ? "Opening day." : `${params.resorts.length} of your mountains open today.`,
      body: `
        <p>It's ${escapeHtml(params.dateLabel)} — lifts turn today at:</p>
        <table style="width: 100%; border-collapse: collapse; margin: 24px 0;">
          <tbody>${rows}</tbody>
        </table>
        <p>The live cams and today's snow report are on each resort page. Your powder
        alerts for these mountains stay on; this is a one-time opening-day note.</p>
      `,
      ctaUrl: `${SITE_URL}/resorts/${first.slug}`,
      ctaLabel: `Watch ${escapeHtml(first.resortName)} live`,
      manageUrl,
    }),
  }, client, params.idempotencyKey, params.budget);
}

// ─── HTML shell ───────────────────────────────────────────────────────────────

function buildEmailHtml(params: {
  preheader: string;
  title: string;
  body: string;
  ctaUrl: string;
  ctaLabel: string;
  manageUrl?: string;
}): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>PeakCam</title>
</head>
<body style="margin:0; padding:0; background:#0a0f1a; font-family:'Inter',system-ui,sans-serif; color:#e2e8f0;">

  <!-- Preheader -->
  <span style="display:none; max-height:0; overflow:hidden; mso-hide:all;">
    ${params.preheader}&nbsp;&#847;&nbsp;
  </span>

  <table width="100%" cellpadding="0" cellspacing="0" style="background:#0a0f1a;">
    <tr>
      <td align="center" style="padding: 40px 16px;">
        <table width="600" cellpadding="0" cellspacing="0"
               style="background:#0f172a; border-radius:12px; border:1px solid #1e293b; overflow:hidden; max-width:600px;">

          <!-- Header bar -->
          <tr>
            <td style="background:linear-gradient(90deg,#7c3aed,#22d3ee,#7c3aed); height:3px;"></td>
          </tr>

          <!-- Logo + nav -->
          <tr>
            <td style="padding: 24px 32px 0;">
              <a href="${SITE_URL}" style="color:#22d3ee; font-size:18px; font-weight:700; text-decoration:none; letter-spacing:0.05em;">
                PEAKCAM
              </a>
            </td>
          </tr>

          <!-- Body -->
          <tr>
            <td style="padding: 32px 32px 24px;">
              <h1 style="margin:0 0 16px; font-size:28px; font-weight:700; color:#f8fafc; line-height:1.2;">
                ${params.title}
              </h1>
              <div style="color:#94a3b8; font-size:15px; line-height:1.6;">
                ${params.body}
              </div>

              <!-- CTA -->
              <a href="${params.ctaUrl}"
                 style="display:inline-block; margin-top:24px; padding:12px 28px;
                        background:#22d3ee; color:#0a0f1a; border-radius:8px;
                        font-weight:700; font-size:14px; text-decoration:none;
                        letter-spacing:0.03em;">
                ${params.ctaLabel}
              </a>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 20px 32px; border-top: 1px solid #1e293b;">
              <p style="margin:0; color:#475569; font-size:12px; line-height:1.6;">
                ${params.manageUrl ? `You're receiving this because you subscribed to powder alerts on PeakCam.
                <a href="${params.manageUrl}" style="color:#22d3ee; text-decoration:none;">
                  Manage or unsubscribe
                </a>` : "No alerts will be sent without confirmation."}
              </p>
            </td>
          </tr>

        </table>
      </td>
    </tr>
  </table>

</body>
</html>`;
}
