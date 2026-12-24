// Signup hashes only confirm an address, and only on POST: GET shows a page
// with a button, so a mail scanner opening the link cannot spend it. Session
// issuance requires a browser-bound PKCE code (Google, recovery, invite or
// email change).
import { NextResponse, type NextRequest } from "next/server";
import { confirmPageHtml, isTokenHash } from "@/lib/auth-confirm-page";
import { confirmSignup } from "@/lib/auth-email-confirmation";
import { createSupabaseServerClient } from "@/lib/supabase-server";
import { safeNext } from "@/lib/safe-redirect";
import { WELCOME_METHOD_GOOGLE, WELCOME_METHOD_PARAM, WELCOME_PARAM, WELCOME_SIGNUP, isFreshSignup } from "@/lib/auth-signup-welcome";

type CallbackFailure = "missing_code" | "missing_code_verifier" | "exchange_failed" | "verify_failed";

/**
 * Supabase reports an OAuth failure by redirecting here with `error` (an
 * OAuth 2 error string such as access_denied / server_error) and usually a
 * more specific `error_code` from its own catalogue (provider_disabled,
 * email_exists, flow_state_expired …). The code is the better key for a
 * message, the generic string the fallback. Both are user-controlled query
 * input, so the result is reduced to a short identifier and only ever used as
 * a lookup key in lib/auth-errors.ts — `error_description` is never echoed.
 */
function oauthFailureReason(searchParams: URLSearchParams): string | null {
  const error = searchParams.get("error");
  if (!error) return null;
  const candidate = searchParams.get("error_code") || error;
  return /^[a-z0-9_]{1,64}$/i.test(candidate) ? candidate.toLowerCase() : "unknown";
}

function hasCodeVerifierCookie(request: NextRequest): boolean {
  // @supabase/ssr stores it as `sb-<ref>-auth-token-code-verifier`.
  return request.cookies.getAll().some((c) => c.name.includes("-code-verifier"));
}

/**
 * `next` arrives in two shapes. In-app flows pass a relative path
 * ("/favorites"). The token_hash email templates pass `{{ .RedirectTo }}`,
 * which Supabase fills with the absolute `emailRedirectTo` the form sent —
 * "https://www.peakcam.io/auth/callback?next=%2Ffavorites" — or with the bare
 * Site URL when that redirect was not on the allowlist. Unwrap a same-origin
 * absolute URL to the `next` it carries (or to its own path) and run every
 * shape through safeNext(); anything off-origin collapses to "/".
 */
function resolveNext(raw: string | null, origin: string): string {
  if (raw && /^https?:\/\//i.test(raw)) {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      return "/";
    }
    if (url.origin !== origin) return "/";
    if (url.pathname === "/auth/callback") return safeNext(url.searchParams.get("next"));
    return safeNext(`${url.pathname}${url.search}`);
  }
  return safeNext(raw);
}

/** For answers whose address holds a one-time hash. */
const PRIVATE_HEADERS = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" };

/**
 * The visitor pressed "Confirm my email" on the page GET returned. 303 so the
 * browser follows with a GET. No origin check: no session is read or written,
 * and whoever holds the hash could confirm the address from anywhere.
 */
export async function POST(request: NextRequest) {
  const { origin } = new URL(request.url);
  const form = await request.formData().catch(() => null);
  const field = (name: string) => {
    const value = form?.get(name);
    return typeof value === "string" ? value : null;
  };
  const tokenHash = field("token_hash");
  const next = resolveNext(field("next"), origin);
  const target = new URL("/auth", origin);
  const result = isTokenHash(tokenHash) && field("type") === "signup" ? await confirmSignup(tokenHash) : null;
  if (result) {
    target.searchParams.set("confirmed", "1");
    if (isFreshSignup(result.confirmedAt)) target.searchParams.set(WELCOME_PARAM, WELCOME_SIGNUP);
  } else {
    target.searchParams.set("error", "auth_failed");
    target.searchParams.set("reason", "verify_failed");
  }
  if (next !== "/") target.searchParams.set("next", next);
  return NextResponse.redirect(target, { status: 303, headers: PRIVATE_HEADERS });
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = new URL(request.url);
  const code = searchParams.get("code");
  const tokenHash = searchParams.get("token_hash");
  const type = searchParams.get("type");
  const next = resolveNext(searchParams.get("next"), origin);
  let failure: CallbackFailure = "missing_code";
  let signedIn = false;
  let confirmedAt: string | null | undefined;
  let provider: string | undefined;

  const oauthFailure = oauthFailureReason(searchParams);
  if (oauthFailure) {
    // Google round trip came back without a code: cancelled at the account
    // chooser, provider switched off, identity conflict, expired flow state.
    // Keep `next` so a retry from /auth still lands where the visitor meant to.
    const fallback = new URL("/auth", origin);
    fallback.searchParams.set("error", "oauth_failed");
    fallback.searchParams.set("reason", oauthFailure);
    if (next !== "/") fallback.searchParams.set("next", next);
    return NextResponse.redirect(fallback);
  }

  if (searchParams.has("token_hash")) {
    // Never fall through to the cookie-writing path for mixed credentials.
    failure = "verify_failed";
    if (isTokenHash(tokenHash) && type === "signup" && !searchParams.has("code")) {
      return new NextResponse(confirmPageHtml(tokenHash, next), {
        headers: { "Content-Type": "text/html; charset=utf-8", ...PRIVATE_HEADERS },
      });
    }
  } else if (code && !hasCodeVerifierCookie(request)) {
    failure = "missing_code_verifier";
  } else if (code) {
    // Supabase validates the PKCE verifier against the original challenge.
    const supabase = await createSupabaseServerClient();
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    if (!error) {
      signedIn = true;
      confirmedAt = data.user?.email_confirmed_at ?? data.user?.confirmed_at;
      const appProvider = data.user?.app_metadata?.provider;
      provider = typeof appProvider === "string" ? appProvider : undefined;
    } else {
      failure = "exchange_failed";
    }
  }

  if (signedIn) {
    // resolveNext() already guarantees a same-origin relative path; re-check
    // the resolved target here so the invariant is enforced at the sink that
    // depends on it, not twenty lines away. The URL parser strips characters
    // (tab/LF/CR) that a purely lexical check can miss.
    const resolved = new URL(next, origin);
    const target = resolved.origin === origin ? resolved : new URL("/", origin);
    // Marker for SignupWelcomeTracker: a fresh account has just confirmed its
    // email, which is the real AUTH_SIGNUP_COMPLETED. Keyed on the
    // confirmation timestamp — stamped by verification seconds before this
    // redirect — not on created_at, which is as old as the sign-up form
    // submit. Appended after the origin check so it can never widen the
    // redirect target.
    if (isFreshSignup(confirmedAt)) {
      target.searchParams.set(WELCOME_PARAM, WELCOME_SIGNUP);
      // A brand-new Google account is confirmed at creation, seconds before
      // this redirect, so it passes the same freshness test; tag the method
      // so AUTH_SIGNUP_COMPLETED can be split by sign-up path.
      if (provider === WELCOME_METHOD_GOOGLE) target.searchParams.set(WELCOME_METHOD_PARAM, WELCOME_METHOD_GOOGLE);
    }
    return NextResponse.redirect(target);
  }

  // Auth failed — redirect to auth page with error param. `reason` is for
  // analytics only (app/auth/page.tsx); the user-facing message keys off
  // `error` alone.
  const fallback = new URL("/auth", origin);
  fallback.searchParams.set("error", "auth_failed");
  fallback.searchParams.set("reason", failure);
  return NextResponse.redirect(fallback);
}
