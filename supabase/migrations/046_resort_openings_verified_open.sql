-- ─────────────────────────────────────────────────────────────
-- Migration 046 — verified public openings. (Drafted as 038; renumbered
-- Dec 25 because 039-045 were applied on Dec 23. No other migration touches
-- resort_openings, and nothing here depends on 039-045.)
-- IN REVIEW (draft PR #191). Not applied. Apply only with the coordinated
-- release in docs/ops/046-verified-openings-release.md.
--
-- WHY. A saved date alone turned a resort "open" on the site and could send
-- its opening-day email:
--   * a confirmed_open reaching today read OPEN and the trigger cron mailed
--     "opens today", even when the resort postponed (Whitewater kept Dec 4
--     and Revelstoke Dec 5 on file while opening Dec 11; Blue Mountain read
--     open on Dec 10 with no feed or check behind it);
--   * feed_open counted any lift, so Telluride's free town gondola set its
--     season open on Dec 5 (it opened Dec 11), and a passholder-only day
--     (Mt. Bachelor, Dec 12; public Dec 14) would read as the opening.
--
-- WHAT. Four nullable columns on resort_openings, set together or not at all:
--   verified_open           resort-local day public skiing was verified.
--   verified_open_basis     'first_day': that day is the first day of public
--                           skiing; 'open_by': public skiing is shown on that
--                           day, the first day is not known. The site shows an
--                           open_by day as "open since at least", never as the
--                           opening day.
--   verified_open_source    'operator_feed': scripts/operator-sync.ts saw
--                           public ski lifts running (town gondolas, tubing,
--                           sightseeing, uphill routes and ski-school lifts
--                           excluded, lib/lift-access.ts) on or after the
--                           announced public date, through lib/feed-opening.ts
--                           detectVerifiedOpening;
--                           'day_of_check': a person's same-day check, entered
--                           through data/resort-openings.csv and
--                           scripts/seed-resort-openings.mjs;
--                           'backfill': this migration, from evidence below.
--   verified_open_evidence  what verified it, for a person to check.
-- scripts/operator-sync.ts writes only while verified_open is null, so a
-- stored day is never moved by the feed.
--
-- EFFECT once applied together with the site and Mini code (before then the
-- code reads the columns softly and nothing changes):
--   * only verified_open starts the season (lib/openings.ts seasonStartDay);
--     confirmed_open and feed_open stay on file but never open a resort;
--   * a confirmed date that has passed without verification reads UNKNOWN
--     ("Opening unconfirmed" / "Not verified"), never OPEN;
--   * lifts running before a confirmed public date, or before the projection
--     when no date is confirmed, read PRE_SEASON and are logged for review.
--
-- EMAIL. Opening-day email goes only for a row whose basis is 'first_day' and
-- whose source is 'operator_feed' or 'day_of_check', on that resort-local day
-- itself, before 16:00 local (app/api/alerts/feed-openings, lib/alerts/
-- trigger.ts, scripts/seed-resort-openings.mjs). A 'backfill' row and an
-- 'open_by' row never mail, so this migration sends nothing, now or later.
--
-- BACKFILL (same transaction). Without it every resort open today would drop
-- to "not verified" the moment the columns exist. It is an explicit list, not
-- a rule over current_date, built from the reconciled database of 2026-12-15
-- 15:41 UTC (main with #186):
--   * 43 confirmed_open days that the Dec 15 openings audit records as the
--     first public lift day (data/resort-openings.csv notes);
--   * 18 rows the PR #191 review flagged, each checked against dated operator
--     posts, archived pages and stored lift history, with its evidence below:
--     17 exact first days and Nakiska open by Nov 21 (first day unknown).
--     Mammoth's first day is Nov 5 though confirmed_open on file is Nov 13;
--     confirmed_open is left as it is (the openings audit owns that data).
--   No row is backfilled from an advance announcement or an any-lift feed day
--   alone. Each row is guarded on the confirmed_open (or, with no confirmed
--   date, feed_open) it was built from, and on verified_open being null. The
--   checks at the end abort the whole migration if a listed row changed since,
--   or if any 2026-27 date on or before 2026-12-14 was left unverified
--   without being named in the unverified list (empty today), rather than
--   demoting a resort silently. Run docs/ops/046-precheck.sql (read-only)
--   first.
--
-- SEED. scripts/seed-resort-openings.mjs upserts with merge-duplicates and
-- sends only the CSV's columns, so a re-seed leaves these columns alone.
--
-- APPLY. By hand (SQL Editor / MCP apply_migration); idempotent. Rollback:
-- docs/ops/046-verified-openings-rollback.sql.
-- ─────────────────────────────────────────────────────────────

alter table public.resort_openings
  add column if not exists verified_open date,
  add column if not exists verified_open_evidence text,
  add column if not exists verified_open_basis text,
  add column if not exists verified_open_source text;

alter table public.resort_openings drop constraint if exists resort_openings_verified_open_basis_check;
alter table public.resort_openings add constraint resort_openings_verified_open_basis_check
  check (verified_open_basis in ('first_day', 'open_by'));
alter table public.resort_openings drop constraint if exists resort_openings_verified_open_source_check;
alter table public.resort_openings add constraint resort_openings_verified_open_source_check
  check (verified_open_source in ('operator_feed', 'day_of_check', 'backfill'));
alter table public.resort_openings drop constraint if exists resort_openings_verified_open_complete;
alter table public.resort_openings add constraint resort_openings_verified_open_complete
  check ((verified_open is null) = (verified_open_basis is null)
     and (verified_open is null) = (verified_open_source is null));

comment on column public.resort_openings.verified_open is
  'Resort-local day public skiing was verified. The only thing that starts the season once present. See verified_open_basis and verified_open_source.';
comment on column public.resort_openings.verified_open_basis is
  'first_day: verified_open is the first day of public skiing. open_by: public skiing shown that day, first day unknown (never mailed, shown as "open since at least").';
comment on column public.resort_openings.verified_open_source is
  'operator_feed (scripts/operator-sync.ts), day_of_check (a person, same day, via seed-resort-openings) or backfill (migration 046). Only operator_feed and day_of_check first_day rows are mailed, on the day itself.';
comment on column public.resort_openings.verified_open_evidence is
  'What verified verified_open: the feed readings, the person''s source, or the backfill''s evidence.';

-- ── Backfill ─────────────────────────────────────────────────

-- 61 rows: 43 day-of-record confirmed dates, 17 evidenced first days and
-- 1 evidenced open-by day. Guarded on confirmed_open (and feed_open where no confirmed date)
-- exactly as read 2026-12-15 15:41 UTC.
drop table if exists pg_temp.migration_038_backfill;
create temporary table migration_038_backfill (slug text primary key, day date not null, basis text not null, confirmed date, feed date, evidence text not null);
insert into migration_038_backfill (slug, day, basis, confirmed, feed, evidence) values
    ('alta', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('alyeska', date '2026-11-28', 'first_day', date '2026-11-28', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('arapahoe-basin', date '2026-10-28', 'first_day', date '2026-10-28', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('aspen-mountain', date '2026-11-26', 'first_day', date '2026-11-26', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('aspen-snowmass', date '2026-11-26', 'first_day', date '2026-11-26', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('big-sky', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('breckenridge', date '2026-11-11', 'first_day', date '2026-11-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('bromont', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('castle-mountain', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('copper-mountain', date '2026-11-08', 'first_day', date '2026-11-08', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('crested-butte', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('eldora', date '2026-11-24', 'first_day', date '2026-11-24', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('giants-ridge', date '2026-12-04', 'first_day', date '2026-12-04', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('granby-ranch', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('grand-targhee', date '2026-11-22', 'first_day', date '2026-11-22', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('great-divide', date '2026-11-22', 'first_day', date '2026-11-22', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('heavenly', date '2026-11-20', 'first_day', date '2026-11-20', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('killington', date '2026-11-17', 'first_day', date '2026-11-17', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('lake-louise', date '2026-11-01', 'first_day', date '2026-11-01', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('le-massif', date '2026-12-05', 'first_day', date '2026-12-05', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('monarch-mountain', date '2026-11-28', 'first_day', date '2026-11-28', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('mount-norquay', date '2026-11-06', 'first_day', date '2026-11-06', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('mount-washington-alpine', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('mt-bachelor', date '2026-12-14', 'first_day', date '2026-12-14', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('mt-rose', date '2026-11-06', 'first_day', date '2026-11-06', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('palisades-tahoe', date '2026-11-21', 'first_day', date '2026-11-21', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('park-city', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('powderhorn', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('purgatory', date '2026-11-20', 'first_day', date '2026-11-20', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('revelstoke', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('schweitzer', date '2026-11-27', 'first_day', date '2026-11-27', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('silverstar', date '2026-12-12', 'first_day', date '2026-12-12', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('ski-brule', date '2026-11-26', 'first_day', date '2026-11-26', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('snowbird', date '2026-11-25', 'first_day', date '2026-11-25', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('snowy-range', date '2026-12-04', 'first_day', date '2026-12-04', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('solitude', date '2026-11-19', 'first_day', date '2026-11-19', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('sun-valley', date '2026-11-26', 'first_day', date '2026-11-26', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('taos', date '2026-11-27', 'first_day', date '2026-11-27', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('telluride', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('vail', date '2026-11-13', 'first_day', date '2026-11-13', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('whistler-blackcomb', date '2026-11-20', 'first_day', date '2026-11-20', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('whitewater', date '2026-12-11', 'first_day', date '2026-12-11', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('winter-park', date '2026-11-13', 'first_day', date '2026-11-13', null::date,
     'confirmed_open as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'),
    ('aspen-highlands', date '2026-12-12', 'first_day', null::date, date '2026-12-12',
     'Lift feed: 0 of 5 public lifts Dec 9-11; Loge Peak, Cloud Nine, Exhibition and Thunderbowl open from first reading Dec 12. Aspen Snowmass Instagram post of Dec 12: Highlands and Buttermilk open today.'),
    ('beaver-creek', date '2026-11-28', 'first_day', null::date, date '2026-11-28',
     'Beaver Creek Instagram reel dated Nov 28 2026: Happy Opening Day. Lift feed Nov 28: four chairs open from 09:35 MT. Nov 24 had 4 of 25 lifts for three hours, unexplained and before the opening; Nov 25-27 zero.'),
    ('bogus-basin', date '2026-11-21', 'first_day', date '2026-11-21', null::date,
     'Lift feed: 0 on Nov 20; Showcase, Coach and Deer Point Express open from first reading Nov 21. Bogus Basin operations update: opened the frontside on Nov 21 and 22.'),
    ('brundage', date '2026-11-28', 'first_day', date '2026-11-28', null::date,
     'Brundage Instagram post on the evening of Nov 28: thanks for an incredible first day of the season. No lift feed.'),
    ('buttermilk', date '2026-12-12', 'first_day', null::date, date '2026-12-12',
     'Lift feed: a single reading Dec 11, then 0; 5 of 5 public lifts all day Dec 12. Aspen Snowmass Instagram post of Dec 12: Highlands and Buttermilk open today.'),
    ('china-peak', date '2026-11-21', 'first_day', date '2026-11-21', null::date,
     'Lift feed: 0 on Nov 20; Chairs 1, 2 and 6 open from 08:05 PT Nov 21. China Peak Facebook: open Nov 21-25.'),
    ('deer-valley', date '2026-12-05', 'first_day', date '2026-12-05', null::date,
     'Deer Valley release of Nov 24: passholder early access on three lifts, public opening day Saturday Dec 5. Lift feed: 3 chairs Dec 1-4 (passholder days), 6 chairs from first reading Dec 5.'),
    ('jackson-hole', date '2026-11-27', 'first_day', null::date, date '2026-11-27',
     'Lift feed: lifts scheduled but none open Nov 24-25; Teewinot, Apres Vous and Sweetwater Gondola open from 09:05 MT Nov 27, then the Tram. Resort pages: opening day Nov 27 2026.'),
    ('keystone', date '2026-10-30', 'first_day', date '2026-10-30', null::date,
     'Summit Daily, Oct 30: Keystone officially opened Friday Oct 30. Lift feed begins Nov 20, already open. Mid-Station Ski School is a ski-school lift and is not counted as public skiing.'),
    ('loveland', date '2026-11-07', 'first_day', date '2026-11-07', null::date,
     'Loveland post of Nov 8: thanks to everyone who came out yesterday for opening day. No lift feed.'),
    ('mammoth', date '2026-11-05', 'first_day', date '2026-11-13', null::date,
     'Visit Mammoth blog and Mammoth Mountain''s opening page: opened for skiing and snowboarding Thursday Nov 5, eight days ahead of the planned Nov 13. confirmed_open on file is Nov 13 (raised with the openings audit). No lift feed.'),
    ('marmot-basin', date '2026-11-21', 'first_day', date '2026-11-21', null::date,
     'Marmot Basin Instagram post of Nov 21: a beautiful opening day. No lift feed.'),
    ('mont-tremblant', date '2026-11-26', 'first_day', date '2026-11-26', null::date,
     'Tremblant Instagram post of Nov 26: we''re open. No lift feed.'),
    ('nakiska', date '2026-11-21', 'open_by', date '2026-11-07', null::date,
     'Open by Nov 21, first day unknown: a Powder article of Nov 23 reports a ski day at Nakiska on Saturday Nov 21. Nothing found for the planned Nov 7. No lift feed.'),
    ('panorama', date '2026-12-04', 'first_day', date '2026-12-04', null::date,
     'Panorama Instagram post of Dec 4: the 65th season is officially here, thanks to everyone who came out. Earlier race training was closed to the public. No lift feed.'),
    ('steamboat', date '2026-11-27', 'first_day', null::date, date '2026-11-27',
     'Lift feed: zero through Nov 26; Wild Blue Gondola, Bonanza and Two Whoops open from 07:35 MT Nov 27. Steamboat event page and Instagram: opening day Nov 27 (moved from Nov 21).'),
    ('stowe', date '2026-11-28', 'first_day', null::date, date '2026-11-28',
     'Lift feed: zero through Nov 27; FourRunner Quad and Adventure Triple open from 10:05 ET Nov 28 (the Over Easy gondola is transport). Stowe Facebook: opens Nov 28 at 10am.'),
    ('wolf-creek', date '2026-10-31', 'first_day', date '2026-10-31', null::date,
     'Wolf Creek snow report of Oct 31, posted 08:13 MT: groomed runs for opening day, three lifts. No lift feed.');

update public.resort_openings o
   set verified_open = v.day,
       verified_open_basis = v.basis,
       verified_open_source = 'backfill',
       verified_open_evidence = 'Migration 046 backfill: ' || v.evidence
  from migration_038_backfill v
  join public.resorts r on r.slug = v.slug
 where o.resort_id = r.id
   and o.season = '2026-27'
   and o.verified_open is null
   and o.confirmed_open is not distinct from v.confirmed
   and (v.confirmed is not null or o.feed_open is not distinct from v.feed);

-- Dates on file before 2026-12-15 that the evidence does not support: left unverified on purpose (UNKNOWN until a
-- feed or day-of check verifies them) and listed in REVIEW.md. 0 today.
drop table if exists pg_temp.migration_038_unverified;
create temporary table migration_038_unverified (slug text primary key);
-- (none)

-- ── Checks: abort rather than leave a resort silently demoted ──
do $$
declare
  changed text;
  left_out text;
begin
  select string_agg(v.slug, ', ' order by v.slug) into changed
    from migration_038_backfill v
    join public.resorts r on r.slug = v.slug
    left join public.resort_openings o on o.resort_id = r.id and o.season = '2026-27'
   where o.verified_open is distinct from v.day;
  if changed is not null then
    raise exception 'migration 046: these rows changed since 2026-12-15 15:41 UTC and were not backfilled: %. Re-run the precheck and rebuild the list.', changed;
  end if;

  select string_agg(r.slug, ', ' order by r.slug) into left_out
    from public.resort_openings o
    join public.resorts r on r.id = o.resort_id
   where o.season = '2026-27'
     and o.verified_open is null
     and coalesce(o.confirmed_open, o.feed_open) <= date '2026-12-14'
     and r.slug not in (select slug from migration_038_unverified);
  if left_out is not null then
    raise exception 'migration 046: opening dates on file before 2026-12-15 with no verified day: %. Check them, then add them to the backfill list or to the unverified list.', left_out;
  end if;
end $$;

drop table if exists pg_temp.migration_038_backfill;
drop table if exists pg_temp.migration_038_unverified;
