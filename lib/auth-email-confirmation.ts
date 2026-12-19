import { createClient } from "@supabase/supabase-js";

/**
 * A signup hash proves control of a mailbox, not the identity of the browser.
 * Use a fresh client without browser storage or SSR cookie callbacks. Never
 * return the session, even to a caller already signed into this application.
 */
export async function confirmSignup(tokenHash: string, request: typeof fetch = fetch) {
  const client = createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!,
    {
      auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
      global: { fetch: request },
    },
  );
  const { data, error } = await client.auth.verifyOtp({ token_hash: tokenHash, type: "signup" });
  if (error || !data.user) return null;
  return { confirmedAt: data.user.email_confirmed_at ?? data.user.confirmed_at };
}
