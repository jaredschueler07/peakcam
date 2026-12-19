# Report admission and public reads

## Rollout

1. Confirm that server builds and handlers have `SUPABASE_SERVICE_ROLE_KEY` and a random, high-entropy, server-only `CAM_REPORT_SALT` on the target deployment. Ensure Vercel system environment variables are enabled. Anonymous reports fail closed with HTTP 503 if the signing key or trusted Vercel IP header is missing. Self-hosting requires a trusted ingress adapter. Development uses a single loopback bucket.
2. Test on a disposable local PostgreSQL database using `supabase/tests/run-039.psql`. This fixture creates roles and tables and must never target Supabase. Review production schema differences, especially existing grants and the `created_at` timestamp introduced in migration 019. Migration 035 must already be applied.
3. With owner approval, apply migration 039 and immediately deploy the matching app. Plan a brief maintenance window. The old raw readers lose access at migration time, and new submissions require the new RPCs. Refresh cached resort HTML and React Server Component payloads so older responses with user IDs expire.
4. Check the unflagged report list, condition summaries, accepted leaderboard and replay routes. Verify role privileges in a staging environment. If a problem occurs, leave the restrictive grants in place and roll forward. Reverting to a client that reads the raw tables will break those features.

## Limits and privacy

Quick votes allow one per resort per hour. Camera reports allow one per camera per day. Either a matching signed cookie or a matching IP hash counts, so people on a shared network may share a cooldown. Camera reports are also capped at five per camera, five per IP or cookie, and twenty globally per rolling ten minutes. Only the first report after an hour without a report for that camera triggers a notification. A failed email does not undo the report.

Signed-in reports are limited to one per account and resort per rolling hour. Flagged and deleted reports count. The cooldown table holds one timestamp per account and resort and cascades on account or resort deletion. Future-dated legacy votes are quarantined. Public pages read only the aggregate and an unflagged report projection. The Drop In leaderboard and accepted replay routes use the service role to perform filtered reads. No direct client run-history query is used by the app.
