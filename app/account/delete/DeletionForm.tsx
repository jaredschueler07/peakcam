"use client";

import { useRef, useState } from "react";
import { useHydrated } from "@/lib/use-hydrated";
import { isRequestDate } from "./receipt";

type Receipt = { days: number; stamp: string | null };
const path = "/api/account/deletion";
const button = "min-h-12 rounded-full bg-ink px-5 py-2 font-bold text-white disabled:opacity-60";

export default function DeletionForm({ accountId }: { accountId: string }) {
  const hydrated = useHydrated();
  const [status, setStatus] = useState<Receipt | null>(null);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const locked = useRef(false);

  async function check(confirmation?: Receipt) {
    if (locked.current || confirmation?.stamp) return;
    locked.current = true;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch(path, {
        cache: "no-store", redirect: "error", credentials: "same-origin", signal: AbortSignal.timeout(15_000),
        ...(confirmation ? {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account_id: accountId, processing_days: confirmation.days, confirm: true }),
        } : { method: "GET" }),
      });
      if (response.status === 401 || response.status === 409) {
        setStatus(null);
        setMessage("Your account or the processing time changed. Reload this page to review your request.");
        return;
      }
      if (response.status !== 200) throw new Error();
      const data = await response.json();
      if (data.account_id !== accountId || !Number.isSafeInteger(data.processing_days) ||
          data.processing_days < 1 || data.processing_days > 32767) throw new Error();
      const stamp = data.requested_at;
      if (stamp === null && confirmation) throw new Error();
      if (stamp !== null && !isRequestDate(stamp)) throw new Error();
      setStatus({ days: data.processing_days, stamp });
    } catch {
      setStatus(null);
      setMessage(confirmation ? "We couldn’t confirm your request. Check its status before trying again."
        : "Online requests are unavailable. Try again later or email hello@peakcam.io.");
    } finally {
      setBusy(false);
      locked.current = false;
    }
  }

  const duration = status?.days === 1 ? "1 day" : status?.days + " days";
  return (
    <div aria-live="polite" aria-busy={!hydrated || busy}>
      {message && <p className="mb-4">{message}</p>}
      {status?.stamp ? (
        <p>Request received on {new Date(status.stamp).toLocaleDateString("en-US")}. Allow up to {duration} from
          that request. We’ll email you when deletion is complete.</p>
      ) : status ? (
        <>
          <p>Allow up to {duration} for permanent deletion. We’ll email you when it’s complete.</p>
          <div className="mt-4 flex flex-wrap gap-3">
            <button type="button" disabled={busy} className={button} onClick={() => check(status)}>
              {busy ? "Sending…" : "Request deletion"}
            </button>
            <button type="button" className="min-h-12 px-4 underline" disabled={busy} onClick={() => setStatus(null)}>
              Cancel
            </button>
          </div>
        </>
      ) : (
        <button type="button" disabled={!hydrated || busy} className={button} onClick={() => check()}>
          {busy ? "Checking…" : message ? "Check request status" : "Review deletion request"}
        </button>
      )}
    </div>
  );
}
