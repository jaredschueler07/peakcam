# Known gap: sign-up confirmations opened in a different browser

Status: open, documented in December 2026 with the last paid touch change (`lib/utm-attribution.ts`).
Regression tests: `lib/utm-attribution.test.ts`, under "Known gap".

## What happens today

1. A visitor lands from an ad, for example `/ski-cams/colorado?utm_source=facebook&utm_campaign=co-test-w51&utm_content=v1-livecams`.
   `PageViewTracker` stores that paid touch for 7 days in this browser's localStorage (`peakcam_last_paid_touch_v1`).
2. They sign up with email. The confirmation email links to
   `/auth/callback?token_hash=…&type=signup&next=…` (`supabase/email-templates/confirmation.html`).
3. They open the email on a phone, or in the mail app's built-in browser. That is a **different browser**:
   - The `token_hash` path verifies server-side, so the sign-in works and the redirect carries `?welcome=signup`.
     `SignupWelcomeTracker` fires `auth_signup_completed`, the Meta `CompleteRegistration` mirror and the Google signup conversion **in the second browser**.
   - That browser has no stored paid touch, no PostHog identity from the first visit and no Meta or Google ad cookies.
     So the completion is counted but **not attributed**: no `last_paid_touch_*` properties, and the ad platforms can't tie it to the click.
4. Links that still use the PKCE `code` flow (invites, email change, any confirmation email sent before the templates switched)
   fail outright in a second browser with `auth_callback_failed { reason: "missing_code_verifier" }`, and no completion event fires.
   That cohort is already counted through `AUTH_CALLBACK_FAILED`.

Effect on a paid test: account sign-ups from ads are under-credited by the share of people who confirm on another device or in a mail webview.
Alert sign-ups are not affected: they complete in the same browser, with no email round trip.

## How to read it until it is fixed

- Treat `auth_signup_completed` without `last_paid_touch_*` as "unknown source", not "organic".
- For a paid test, judge on alert sign-ups (`alert_signup_succeeded`, same-browser) first, and on account sign-ups second.
- `auth_signup_submitted` fires in the first browser, so it carries the campaign through PostHog's own properties: compare submitted vs completed per campaign to size the gap.

## Proposed fix (privacy-preserving)

Carry only the already-sanitized campaign tags through the confirmation link, so the second browser can re-create the touch.

1. In `AuthForm`, when building `emailRedirectTo`, append the stored touch's `utm_source`, `utm_medium`, `utm_campaign` and `utm_content` to the `next` path
   (for example `next=/favorites?utm_source=facebook&utm_campaign=co-test-w51&utm_content=v1-livecams`).
   Use the values from `readLastPaidTouch()`, which have already passed the allowlist: only the four campaign fields, at most 80 characters each, letters, digits and a few separators, never `@`. Only a live paid touch (under 7 days) is carried.
2. `resolveNext()` and `safeNext()` already keep a same-origin path with its query, so the redirect after verification lands on that URL with the tags.
3. `SignupWelcomeTracker` calls `notePageForAttribution(window.location.href)` before it fires `AUTH_SIGNUP_COMPLETED`.
   The touch is still written only once posthog-js is ready and reports no opt-out, and the conversion is stamped at capture time, so it carries `last_paid_touch_*` without waiting for `PageViewTracker`. Add `last_paid_touch_carried: true` so carried touches can be told apart.
4. Update the "known gap" test so the second browser gets the touch, and add a test that the carried URL holds nothing beyond the four tags.

What this deliberately does not do:

- No click ID values (`fbclid`, `gclid`), email address, user ID, `utm_term` or free text goes into the link or the email.
- Nothing is written to the Supabase user record or any server-side store.
- No server-to-server conversion upload (Meta Conversions API, Google enhanced conversions). Those need a hashed email sent to the ad platform, which is a separate privacy decision.
- Do Not Track, GPC and a PostHog opt-out still win: nothing is appended to the link and nothing is stored, and unknown consent (SDK not yet loaded) counts as no.

Remaining limit after the fix: the ad platforms still can't credit the second-browser completion, because their cookies stay in the first browser.
PostHog's last-touch view becomes complete. Meta and Google numbers stay a lower bound.
