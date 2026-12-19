import { createHmac } from "node:crypto";
import { isIP } from "node:net";
import { hashToken, isConfirmationToken, isManageToken, issueToken } from "./capabilities";
import { serviceFetch } from "./service-fetch";

export type Preference = { resort_id: string; threshold_inches: number; opening_day: boolean };
export type Reservation = { token: string; idempotencyKey: string; existing: boolean };

// Normalize aliases for limits only. The address used for delivery and
// account lookup must always be the exact requested address.
export function recipientBucket(email: string) {
  const [local, domain] = email.trim().toLowerCase().split("@");
  const primary = local.split("+")[0];
  return domain === "gmail.com" || domain === "googlemail.com"
    ? primary.replaceAll(".", "") + "@gmail.com"
    : primary + "@" + domain;
}

export function sourceBucket(headers: Headers, onVercel = process.env.VERCEL === "1") {
  // Never trust a browser-supplied forwarding chain off platform. Missing
  // identities all share a limited bucket rather than bypassing admission.
  const address = onVercel && headers.get("x-vercel-forwarded-for")?.trim();
  if (!address || !isIP(address)) return "unknown";
  return isIP(address) === 6 ? new URL("http://[" + address + "]/").hostname : address;
}

export async function reserveMail(email: string, prefs: Preference[], headers: Headers): Promise<Reservation | null> {
  const secret = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!secret) throw new Error("Missing alert service configuration");
  const digest = (identity: string) => createHmac("sha256", secret).update("alert-mail:" + identity).digest("hex");
  const recipient = digest("recipient:" + recipientBucket(email));
  const token = issueToken("c");
  const resp = await serviceFetch("/rpc/reserve_alert_mail", {
    method: "POST",
    body: JSON.stringify({
      p_email: email, p_prefs: prefs, p_confirmation_hash: hashToken(token),
      p_source_hash: digest("source:" + sourceBucket(headers)), p_recipient_hash: recipient,
    }),
  });
  if (!resp.ok) throw new Error("Alert mail admission unavailable");
  const rows = await resp.json();
  if (Array.isArray(rows) && rows.length === 0) return null;
  const existing = rows?.[0]?.existing_token;
  if (existing !== null && (typeof existing !== "string" || !isManageToken(existing))) {
    throw new Error("Invalid alert mail reservation");
  }
  return {
    token: existing ?? token, existing: existing !== null,
    idempotencyKey: "alert-mail/" + recipient + "/" + Math.floor(Date.now() / 3_600_000),
  };
}

export async function confirmMail(token: string): Promise<string | null> {
  if (!isConfirmationToken(token)) return null;
  const resp = await serviceFetch("/rpc/confirm_alert_mail", {
    method: "POST", body: JSON.stringify({ p_confirmation_hash: hashToken(token) }),
  });
  if (!resp.ok) throw new Error("Cannot confirm alerts right now");
  const value = await resp.json();
  return typeof value === "string" && isManageToken(value) ? value : null;
}
