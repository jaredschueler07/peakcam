-- Rollback for supabase/migrations/038_resort_openings_verified_open.sql.
-- Run only after the site and the Mac Mini are back on code from before PR #191
-- (that code never reads these columns); see docs/ops/038-verified-openings-release.md.
-- Drops the verified-opening columns and everything stored in them, backfill included.
-- confirmed_open, feed_open and projected_open are untouched. Idempotent.
alter table public.resort_openings
  drop constraint if exists resort_openings_verified_open_complete,
  drop constraint if exists resort_openings_verified_open_source_check,
  drop constraint if exists resort_openings_verified_open_basis_check,
  drop column if exists verified_open_source,
  drop column if exists verified_open_basis,
  drop column if exists verified_open_evidence,
  drop column if exists verified_open;
