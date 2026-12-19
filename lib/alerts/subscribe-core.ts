// New signups are pending until the mailbox holder confirms. Existing
// addresses receive a manage link and are never edited by this endpoint.
// Suppressed deliveries and both kinds of accepted mail share one response.
import { clampThreshold, MAX_RESORTS_PER_REQUEST, parseOptionalBoolean } from "./validate";
import type { Preference, Reservation } from "./mail-admission";

type Mail = { email: string; idempotencyKey: string };
export interface SubscribeDeps {
  findActiveResorts(resortIds: string[]): Promise<Array<{ id: string; name: string }>>;
  reserve(email: string, prefs: Preference[]): Promise<Reservation | null>;
  sendWelcomeEmail(params: Mail & { confirmationToken: string; resortNames: string[] }): Promise<void>;
  sendManageLinkEmail(params: Mail & { manageToken: string }): Promise<void>;
  logError(message: string): void;
}

export interface SubscribeResult {
  status: number;
  body: Record<string, unknown>;
}

const EMAIL_RE = /^[^\s@,;<>"]+@[a-z0-9.-]+\.[a-z]{2,}$/;

/**
 * The single success response. Deliberately carries no information about
 * whether the address was new, how many resorts were stored, or what the
 * subscriber's existing preferences are.
 */
const SUCCESS: SubscribeResult = {
  status: 200,
  body: {
    ok: true,
    message: "Check your inbox for an email to confirm or manage your alerts.",
  },
};

export async function handleSubscribe(
  body: unknown,
  deps: SubscribeDeps
): Promise<SubscribeResult> {
  const input = (body ?? {}) as {
    email?: unknown;
    resort_ids?: unknown;
    thresholds?: unknown;
    opening_alerts?: unknown;
  };

  if (typeof input.email !== "string" || !Array.isArray(input.resort_ids) || input.resort_ids.length === 0) {
    return {
      status: 400,
      body: { error: "email and at least one resort_id are required" },
    };
  }

  // Opening-day mail is opt-in per preference row; absent means off.
  const openingAlerts = parseOptionalBoolean(input.opening_alerts, "opening_alerts");
  if (!openingAlerts.ok) {
    return { status: 400, body: { error: openingAlerts.error } };
  }
  const openingDay = openingAlerts.value ?? false;

  const email = input.email.toLowerCase().trim();
  if (email.length > 254 || !EMAIL_RE.test(email)) {
    return { status: 400, body: { error: "Invalid email address" } };
  }

  const resortIds = input.resort_ids
    .filter((id): id is string => typeof id === "string")
    .slice(0, MAX_RESORTS_PER_REQUEST);
  if (resortIds.length === 0) {
    return { status: 400, body: { error: "No valid resort IDs provided" } };
  }

  const thresholds: Record<string, unknown> =
    input.thresholds && typeof input.thresholds === "object"
      ? (input.thresholds as Record<string, unknown>)
      : {};

  // Resort validation happens before the subscriber lookup so that a malformed
  // request fails the same way regardless of whether the address is already
  // subscribed.
  const validResorts = await deps.findActiveResorts(resortIds);
  if (validResorts.length === 0) {
    return { status: 400, body: { error: "No valid resort IDs provided" } };
  }

  const prefs = validResorts.map((r) => ({
    resort_id: r.id, threshold_inches: clampThreshold(thresholds[r.id]), opening_day: openingDay,
  }));
  const reservation = await deps.reserve(email, prefs);
  if (!reservation) return SUCCESS;
  const params = { email, idempotencyKey: reservation.idempotencyKey };
  try {
    if (reservation.existing) await deps.sendManageLinkEmail({ ...params, manageToken: reservation.token });
    else await deps.sendWelcomeEmail({
      ...params, confirmationToken: reservation.token, resortNames: validResorts.map((r) => r.name),
    });
  } catch {
    deps.logError("[alerts/subscribe] email delivery failed");
  }
  return SUCCESS;
}
