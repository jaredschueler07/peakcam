// Ported from app/account/page.tsx and the deletion channel in app/about/page.tsx.
import { createSupabaseServerClient } from "@/lib/supabase-server";
import Link from "next/link";
import { Header } from "@/components/layout/Header";
import DeletionForm from "./DeletionForm";

export const dynamic = "force-dynamic";
export const metadata = {
  title: "Delete your PeakCam account",
  robots: { index: false, follow: false },
};

async function currentAccount() {
  try {
    const db = await createSupabaseServerClient();
    const { data, error } = await db.auth.getUser();
    if (error || !data.user) return null;
    return { id: data.user.id, email: data.user.email };
  } catch { return null; }
}

export default async function DeleteAccountPage() {
  const account = await currentAccount();
  return (
    <>
      <Header showSearch={false} />
      <main id="main-content" className="mx-auto max-w-xl px-5 py-12 text-ink">
        <h1 className="font-display text-3xl font-black">Delete your PeakCam account</h1>
        <p className="mt-4">Deletion is permanent. It removes your sign-in and profile, synced favorites,
          My Peak dashboard and condition reports you submitted while signed in.</p>
        <p className="mt-3">Powder alerts use a separate email subscription. To stop them as well,
          use the unsubscribe link in a PeakCam alert.</p>
        <section className="my-7 rounded-xl border-2 border-ink bg-cream-50 p-5">
          {account ? (
            <>
              <p className="mb-4 break-words">Signed in{account.email ? " as " + account.email : ""}.</p>
              <DeletionForm accountId={account.id} />
            </>
          ) : (
            <>
              <p>Sign in to review the processing time and confirm your request.</p>
              <Link className="mt-3 inline-flex min-h-12 items-center font-bold text-alpen-dk underline"
                 href="/auth?next=%2Faccount%2Fdelete">Sign in to PeakCam</Link>
            </>
          )}
        </section>
        <p>If you can’t sign in or want help deleting other data, email{" "}
          <a className="underline" href="mailto:hello@peakcam.io">hello@peakcam.io</a>.</p>
        <Link className="mt-3 inline-flex min-h-12 items-center text-alpen-dk underline" href="/about#privacy">
          How PeakCam handles your data
        </Link>
      </main>
    </>
  );
}
