// ─────────────────────────────────────────────────────────────
// Unsubscribe-only grace period for alert emails sent before migration 040.
//
// 040 replaced every manage token and kept SHA-256(old token) as the feed
// token hash, so an old email link can still be recognized. Those links get
// one capability until the grace period ends: removing the subscriber. They
// never show or change preferences, because the same token also sat in feed
// URLs that may live in third-party readers. Unsubscribing is the one action
// that is safe to allow from such a link, and old emails must keep a working
// unsubscribe for at least 30 days after they were sent.
// ─────────────────────────────────────────────────────────────

import { hashToken } from "./capabilities";
import { serviceFetch } from "./service-fetch";

/** End of Thu Jan 22 2027, Central time: 30 days after the Dec 22 cutover, plus a day. */
export const LEGACY_UNSUBSCRIBE_UNTIL = Date.parse("2027-01-23T06:00:00Z");

/** The pre-040 manage token format: 64 hex characters with no scope prefix. */
export const isLegacyManageToken = (token: unknown): token is string =>
  typeof token === "string" && /^[a-f0-9]{64}$/.test(token);

export const legacyUnsubscribeOpen = (now = Date.now()) => now < LEGACY_UNSUBSCRIBE_UNTIL;

/** j***@example.com: enough for the owner to recognize, little for a feed reader to learn. */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf("@");
  if (at < 1) return "your address";
  return email[0] + "***" + email.slice(at);
}

/**
 * The subscriber an old email link belongs to, or null when the link is not a
 * legacy token, the grace period is over, or the feed token was rotated since.
 * A database failure throws, so the page shows an error, not "expired".
 */
export async function findLegacySubscriber(token: unknown, now = Date.now()) {
  if (!isLegacyManageToken(token) || !legacyUnsubscribeOpen(now)) return null;
  const resp = await serviceFetch(
    `/alert_subscribers?feed_token_hash=eq.${hashToken(token)}&select=id,email&limit=1`,
  );
  if (!resp.ok) throw new Error(`[alerts/legacy-unsubscribe] lookup failed: HTTP ${resp.status}`);
  const [row] = (await resp.json()) as { id: string; email: string }[];
  return row ? { id: row.id, maskedEmail: maskEmail(row.email) } : null;
}

/**
 * Removes the subscriber an old link belongs to (cascades to preferences and
 * the alert log, as the regular unsubscribe does). Returns false when the link
 * no longer matches anyone or the grace period is over.
 */
export async function unsubscribeLegacy(token: unknown, now = Date.now()): Promise<boolean> {
  if (!isLegacyManageToken(token) || !legacyUnsubscribeOpen(now)) return false;
  const resp = await serviceFetch(
    `/alert_subscribers?feed_token_hash=eq.${hashToken(token)}&select=id`,
    { method: "DELETE", headers: { Prefer: "return=representation" } },
  );
  if (!resp.ok) throw new Error(`[alerts/legacy-unsubscribe] delete failed: HTTP ${resp.status}`);
  return ((await resp.json()) as unknown[]).length > 0;
}
