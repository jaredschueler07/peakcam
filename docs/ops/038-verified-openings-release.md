# Releasing verified openings (PR #191, migration 038)

Status: **in review, not applied.** Nothing in this PR has been run against production.

Three things change together: the database (migration 038 and its backfill), the site (Vercel, from `main`) and the
Mac mini (scripts/operator-sync.ts and scripts/seed-resort-openings.mjs). Each part tolerates the others being on the old
version, so no step breaks the site, but the feature only works once all three are on the new version.

## What each half does on its own

| Database | Site | Mac mini | Result |
|---|---|---|---|
| old | old | old | Today. |
| old | new | any | Site reads `verified_open`, gets a 400 (column missing) and keeps today's rules. Same for the two mail routes. |
| new | old | old | Old code never selects the new columns. Nothing changes for visitors. |
| new | new | old | Backfilled resorts stay open. **A resort that opens after the migration is never verified**: the old operator-sync does not write `verified_open`, so it shows open only while its live lift feed shows public lifts, its season stays "date passed, not verified" and **no opening email goes**. Do not stay here. |
| new | new | new | Intended state. |
| new | any | new, old DB | n/a (new operator-sync against an old database falls back on the 400 and writes nothing new). |

## Release order

1. **Same day, before applying:** run `docs/ops/038-precheck.sql` read-only in the Supabase SQL editor. Every class
   must show `matched = listed` and `changed_since` empty. If not, a row moved since 2026-12-15 15:41 UTC (for example
   an openings-audit edit): rebuild the backfill list (`replay/backfill.mjs`, `replay/gen-sql.mjs`) and re-review it.
   Applying anyway is safe: the migration aborts and rolls back, naming the rows.
2. **Apply migration 038** (one transaction). It adds four columns and three constraints, backfills 61 rows with
   `verified_open_source = 'backfill'`, then checks that every listed row got its day and that no 2026-27 date on file
   before Dec 15 was left without one (outside the explicit unverified list, empty today). Any failed check rolls the
   whole migration back.
3. **Update the Mac mini** to the merged code (through the Studio), the same day. Confirm the next operator-sync run
   logs no `resort_openings read failed`.
4. **Merge PR #191** so Vercel deploys the site. Steps 3 and 4 can swap; neither should wait a day after step 2.
5. **Check:** a resort page that was open before (for example Vail) still reads open; Mammoth shows opened Nov 5;
   Nakiska shows "open since at least Nov 21"; `/api/alerts/feed-openings` dry run lists no backfilled resort.

## Email safety

- Backfilled rows (`verified_open_source = 'backfill'`) and open-by rows (`verified_open_basis = 'open_by'`) are never
  selected by either mail path (`lib/alerts/trigger.ts`, `app/api/alerts/feed-openings/route.ts`): both filter on
  `verified_open_basis = first_day` and `verified_open_source in (operator_feed, day_of_check)`, and the verdict
  function rejects the rest again.
- Mail goes only on the verified day itself, resort-local, before the lift day ends; dedupe is season-wide
  (`powder_alert_log.kind = 'opening'`). The offline migration test confirms no backfilled row matches the mail filter.

## No-feed resorts after release

A person records the day-of check: put the day in the CSV's `verified_open` column (and `open_by` in the new
`verified_open_basis` column only when the first day is not known), then run the seed. The seed writes
`verified_open_source = 'day_of_check'`; only a `first_day` row recorded on the day itself is mailed.

## Rollback

1. Put the site and the Mac mini back on code from before #191 (revert the merge; update the Mini).
2. Run `docs/ops/038-verified-openings-rollback.sql`. It drops the constraints and the four columns, backfill
   included, and leaves projected, confirmed, feed and closing dates untouched. It is idempotent.

Rolling back the database while new code still runs is also safe (the code falls back on the 400), but do it in the
order above so nothing reads a column mid-drop.

## Tested offline

PostgreSQL 16 with the 2026-12-15 15:41 UTC snapshot (`run.sh`, log in the PR's review folder): apply, re-apply
(no row changes), constraint rejections, rollback and re-apply, abort on a changed listed row, abort on a passed date
with no evidence, abort on a missing row, and a row already verified by the feed kept as is.
