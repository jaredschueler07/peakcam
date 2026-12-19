import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { AlertManagePage } from "@/components/alerts/AlertManagePage";
import { isConfirmationToken } from "@/lib/alerts/capabilities";
import { confirmMail } from "@/lib/alerts/mail-admission";
import { getManageState } from "@/lib/alerts/manage";

interface PageProps {
  searchParams: Promise<{ token?: string; expired?: string }>;
}

// Capability-token URL for a specific subscriber — never indexable.
export const metadata: Metadata = {
  robots: { index: false, follow: false },
  referrer: "no-referrer",
};

export default async function AlertsManagePage({ searchParams }: PageProps) {
  const { token, expired } = await searchParams;
  if (expired || (typeof token === "string" && /^[a-f0-9]{64}$/.test(token))) {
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
