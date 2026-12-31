import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertManagePage } from "@/components/alerts/AlertManagePage";
import { isConfirmationToken } from "@/lib/alerts/capabilities";
import { confirmMail } from "@/lib/alerts/mail-admission";
import { getManageState } from "@/lib/alerts/manage";
import { findLegacySubscriber, isLegacyManageToken, unsubscribeLegacy } from "@/lib/alerts/legacy-unsubscribe";

interface PageProps {
  searchParams: Promise<{ token?: string; expired?: string; unsubscribed?: string }>;
}

// Capability-token URL for a specific subscriber — never indexable.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function AlertsManagePage({ searchParams }: PageProps) {
  const { token, expired, unsubscribed } = await searchParams;
  if (unsubscribed) {
    return <main className="mx-auto max-w-lg p-8 text-ink">
      <h1 className="text-2xl font-bold">You’re unsubscribed</h1>
      <p className="mt-4">PeakCam won’t send you any more alerts. You can <a className="underline" href="/alerts">sign up again</a> any time.</p>
    </main>;
  }
  // Links in emails sent before migration 040 may only unsubscribe, and only
  // during the grace period (lib/alerts/legacy-unsubscribe.ts). GET stays
  // read-only, so a mail scanner following the link changes nothing.
  const legacy = isLegacyManageToken(token) ? await findLegacySubscriber(token) : null;
  if (legacy) {
    async function leave() {
      "use server";
      const removed = await unsubscribeLegacy(token);
      redirect(removed ? "/alerts/manage?unsubscribed=1" : "/alerts/manage?expired=1");
    }
    return <main className="mx-auto max-w-lg p-8 text-ink">
      <h1 className="text-2xl font-bold">Unsubscribe from PeakCam alerts</h1>
      <p className="my-4">This older link can only unsubscribe {legacy.maskedEmail}. To change your mountains or alert settings, <a className="underline" href="/alerts">request a new link</a>.</p>
      <form action={leave}>
        <button type="submit" className="min-h-11 rounded-full bg-forest px-5 py-3 font-bold text-cream-50">Unsubscribe</button>
      </form>
    </main>;
  }
  if (expired || isLegacyManageToken(token)) {
    return <main className="mx-auto max-w-lg p-8 text-ink">
      <h1 className="text-2xl font-bold">This alert link has expired</h1>
      <p className="mt-4"><a className="underline" href="/alerts">Request a new link</a> with the same email address and a mountain. Existing preferences stay unchanged.</p>
    </main>;
  }
  // GET is read-only, including when a mail scanner follows the URL.
  if (typeof token === "string" && isConfirmationToken(token)) {
    async function activate() {
      "use server";
      const manageToken = token && await confirmMail(token);
      redirect(manageToken ? "/alerts/manage?token=" + manageToken : "/alerts/manage?expired=1");
    }
    return <main className="mx-auto max-w-lg p-8 text-ink">
      <h1 className="text-2xl font-bold">Confirm your powder alerts</h1>
      <p className="my-4">Confirm to start receiving PeakCam alerts for the mountains in your email. If you didn’t request them, close this page.</p>
      <form action={activate}>
        <button type="submit" className="min-h-11 rounded-full bg-forest px-5 py-3 font-bold text-cream-50">Confirm alerts</button>
      </form>
    </main>;
  }

  // No capability token means the visitor followed a nav/footer link rather than
  // an alert email — send them to the public signup page instead of a 404.
  if (!token || typeof token !== "string") redirect("/alerts");

  // Read the subscriber directly rather than fetching our own API over HTTP:
  // the self-fetch depended on NEXT_PUBLIC_SITE_URL (localhost fallback), so a
  // missing or apex-valued env var broke the most-clicked link in every email.
  // A token that matches no subscriber (revoked, or already unsubscribed)
  // lands on the signup page too, where a fresh subscription is one form away.
  const state = await getManageState(token);
  if (!state) redirect("/alerts");

  return (
    <AlertManagePage
      token={token}
      email={state.subscriber.email}
      preferences={state.preferences}
      resorts={state.resorts}
      destinations={state.destinations}
      feedEnabled={state.feedEnabled}
    />
  );
}

// Every render reads live subscriber state with a per-request token; never cache.
export const dynamic = "force-dynamic";
