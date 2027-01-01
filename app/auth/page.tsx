"use client";

import { Suspense, useEffect } from "react";
import { useSearchParams } from "next/navigation";
import Link from "next/link";
import { Check } from "lucide-react";
import { AuthForm, AuthFormFallback } from "@/components/auth/AuthForm";
import { track, EVENTS } from "@/lib/analytics-events";
import { authErrorMessage } from "@/lib/auth-errors";
import { useHydrated } from "@/lib/use-hydrated";

const ACCOUNT_PERKS = ["Favorites synced across devices", "My Peak dashboard", "Post full condition reports"];

function SignIn() {
  const params = useSearchParams();
  const hydrated = useHydrated();
  const errorKind = params?.get("error");
  const failed = errorKind === "auth_failed";
  // Google sign-in came back through /auth/callback with an OAuth error;
  // `reason` is Supabase's error code, mapped to copy in lib/auth-errors.ts.
  const oauthFailed = errorKind === "oauth_failed";
  const reason = params?.get("reason") ?? "unknown";
  useEffect(() => {
    // /auth/callback redirects here when the code exchange fails and tags the
    // cause in `reason`. Recording it makes the different-browser cohort —
    // confirmed accounts that never reach the ?welcome=signup landing —
    // visible next to AUTH_SIGNUP_COMPLETED instead of silently missing.
    if (failed) track(EVENTS.AUTH_CALLBACK_FAILED, { reason });
    else if (oauthFailed) track(EVENTS.AUTH_CALLBACK_FAILED, { reason, method: "google" });
  }, [failed, oauthFailed, reason]);
  // A request-rendered page can skip Suspense's static fallback. Keep the
  // controls disabled in either case until the first tap can change modes.
  if (!hydrated) return <AuthFormFallback />;
  // Supabase gives a used link and an expired one the same answer, so the copy
  // covers both. Most people here have confirmed already and only need to sign in.
  const initialError = failed && reason === "verify_failed"
    ? "That confirmation link was already used or has expired. If you’ve confirmed your email, sign in below. If not, resend the confirmation."
    : failed
    ? "That sign-in link expired or couldn’t be opened in this browser. Please request a new link."
    : oauthFailed ? authErrorMessage({ code: reason }) : null;
  return <>
    {params?.get("confirmed") === "1" && <p role="status" className="mb-4 text-sm text-forest">Email confirmed. Sign in to continue.</p>}
    <AuthForm redirectTo={params?.get("next") ?? "/"} initialMode={params?.get("mode") === "signup" ? "signup" : "signin"} initialError={initialError} />
  </>;
}
export default function AuthPage() {
  return <main id="main-content" className="mx-auto min-h-dvh w-full max-w-md px-4 py-8">
    <Link href="/" className="mb-6 inline-flex min-h-11 items-center font-display text-2xl font-black">PeakCam</Link>
    <section className="rounded-2xl border border-ink bg-cream-50 p-5 shadow-stamp">
      <h1 className="mb-3 font-display text-3xl font-black [overflow-wrap:anywhere]">Keep your mountains in one place.</h1>
      <ul className="mb-5 space-y-1 text-sm text-bark">
        {ACCOUNT_PERKS.map(perk => <li key={perk} className="flex items-start gap-2"><Check size={16} strokeWidth={3} aria-hidden className="mt-0.5 shrink-0 text-forest" /><span>{perk}</span></li>)}
      </ul>
      <noscript><p className="mb-4 text-sm font-bold">Turn on JavaScript to sign in or create an account.</p></noscript>
      <Suspense fallback={<AuthFormFallback />}><SignIn /></Suspense>
    </section>
    <p className="mt-5 text-sm text-bark">Just want snow emails? <Link href="/alerts" className="inline-flex min-h-11 items-center font-bold text-ink underline">Powder alerts don’t need an account →</Link></p>
    <Link href="/" className="mt-2 inline-flex min-h-11 items-center text-sm underline">Back to resorts</Link>
  </main>;
}
