# PeakCam mobile clients

## Conditions

`GET /api/mobile/conditions?resort_id=<uuid>` uses the site's anonymous client, without cookies or a server key. A quiet active resort returns 200 with an empty list. Invalid input returns 400. An inactive or unknown ID returns 404. An unavailable reader returns 503. The route never caches the reply.

The separate [mobile conditions migration](../supabase/migrations/20261229202144_mobile_conditions.sql) requires the two moderated views from 039. The anonymous role can call `public.mobile_conditions(uuid)` for one active resort. It receives the existing 12-hour vote summary and up to ten recent, unflagged reports from the 48-hour view. It cannot select the views or the underlying tables. The definer is bound at creation inside a private schema. Keep this schema outside the Data API's exposed schemas. The public function uses invoker privileges and has no write path.

Check both an active and an unknown UUID after applying the migration. Verify that the raw views still deny anonymous reads. To suspend this read with owner approval, revoke the anonymous execute grant on the public function. The endpoint will return 503. The deletion queue and its policy are independent.

## Verified app links

The two dynamic endpoints are disabled by default. On both `www.peakcam.io` and `peakcam.io`, a missing or malformed setting returns 404 without caching. Other hosts, including preview deployments, never claim the app. Set only the public identifiers after signing has been verified.

| Path under `/.well-known/` | Server setting | Public value |
| --- | --- | --- |
| `apple-app-site-association` | `PEAKCAM_APPLE_APP_ID_PREFIX` | The ten-character prefix from the profile for `io.peakcam.app`. It can differ from the Team ID. |
| `assetlinks.json` | `PEAKCAM_PLAY_APP_SIGNING_SHA256` | Colon-separated Play app-signing SHA-256 certificate fingerprints, separated by commas during rotation. Exclude debug and upload keys. |

The current Vercel project redirects all of `peakcam.io` to `www.peakcam.io` before the app can serve these files. The Next.js rule preserves that 307 for ordinary apex paths and leaves the two association files on the requested host.

1. Confirm both public signing values. After deployment approval, release the handlers and redirect rule together. Keep the domain redirect in place until the canonical files are correct.
2. With separate production approval, keep the apex connected to the project and remove its host-wide redirect. Leave DNS and the canonical domain alone. Check the homepage, a resort, a callback with synthetic query parameters and an unrelated well-known path for a 307 to the same path on `www`.
3. Check that both files on both origins return the expected JSON with a direct HTTP 200. If ordinary paths stop redirecting, restore the Vercel domain redirect and defer apex verification.

Only the canonical host associates the iOS signup callback with a nonempty token hash. Check [Apple's associated domain setup](https://developer.apple.com/documentation/xcode/supporting-associated-domains) and [Android's asset links requirements](https://developer.android.com/training/app-links/configure-assetlinks) on signed devices. Test a resort detail and a signup link, then verify that the account deletion instructions remain in the browser.

## Camera status

The camera endpoint uses the active catalog entry and queries only recognized Brownrice and IPCamLive players. An explicit missing stream shows retry and operator controls. Timeouts and unrecognized responses leave the player available. A retry can override the one-minute cached outage.

Mountain High rotated Upper Chisholm, Borderline and East Summit on December 17. The updated seed IDs were verified against [the resort's live listings](https://www.youtube.com/@MountainHighResort/streams) and the watch pages. This branch changes only the seed data. The operator should recheck the IDs immediately before any separate, approved catalog update. Preserve the existing camera IDs and favorites. A blanket reimport can overwrite unrelated operator changes.

## Account deletion

`/account/delete` explains what is removed, the separate alert subscription and the email option. It is reachable from Account and the privacy section. A visitor can sign in and return here. Neither opening the page nor reviewing a request submits anything.

Both mobile clients use the site's Supabase SSR cookie format. They keep their rotating refresh tokens on the device. Only the authenticated account may read or submit a request. A POST is restricted to the two canonical HTTPS origins and must confirm the account and processing window shown by the prior GET. A retry returns the first receipt. The preview does not accept POSTs from preview origins.

### Before enabling intake

1. Review migration `20261223165524_account_deletion_requests.sql` and exercise it in an isolated database. It adds two RLS-protected tables with no default processing time. Deploying the website alone does not apply this migration.
2. Assign an operator and agree on a processing window. Verify the account cleanup procedure for auth, profile, favorites, dashboard, signed-in reports and any retained data. Confirm how to send completion notices and handle separate alert subscriptions.
3. Only with database-owner approval, apply the reviewed migration and add the single policy row with the agreed number of days. Empty policy disables new intake. Previously submitted receipts remain readable. Check signed-out access, stale confirmations, duplicate submissions and cross-account isolation with test data.
4. Monitor pending requests by original request time. Verify each request and complete the established deletion process. The receipt is removed by the foreign key when the auth account is deleted. The endpoint only queues a request. It never deletes accounts or sends email.

When the migration or processing policy is unavailable, keep the email option visible. To pause new requests, remove the policy row with owner approval and continue processing pending requests. Preserve the queue on rollback.

### Local checks

Run `npx tsc --noEmit`, `npm run lint`, `npm test` and `npx playwright test -c playwright.auth.config.ts`. The browser tests use isolated fixtures. Never pass personal sessions or production keys to the fixture server.
