# PeakCam mobile clients

## Conditions

`GET /api/mobile/conditions?resort_id=<uuid>` uses the site's anonymous client, without cookies or a server key. A quiet active resort returns 200 with an empty list. Invalid input returns 400. An inactive or unknown ID returns 404. An unavailable reader returns 503. The route never caches the reply.

The separate [mobile conditions migration](../supabase/migrations/20261229202144_mobile_conditions.sql) requires the two moderated views from 039. The anonymous role can call `public.mobile_conditions(uuid)` for one active resort. It receives the existing 12-hour vote summary and up to ten recent, unflagged reports from the 48-hour view. It cannot select the views or the underlying tables. The definer is bound at creation inside a private schema. Keep this schema outside the Data API's exposed schemas. The public function uses invoker privileges and has no write path.

Check both an active and an unknown UUID after applying the migration. Verify that the raw views still deny anonymous reads. To suspend this read with owner approval, revoke the anonymous execute grant on the public function. The endpoint will return 503. The deletion queue and its policy are independent.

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
