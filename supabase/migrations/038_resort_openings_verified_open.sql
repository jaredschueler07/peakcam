-- ─────────────────────────────────────────────────────────────
-- Migration 038 — verified public openings.
--
-- WHY. A saved date alone turned a resort "open" on the site and could send
-- its opening-day email:
--   * a confirmed_open reaching today read OPEN and the trigger cron mailed
--     "opens today", even when the resort postponed (Whitewater kept Dec 4
--     and Revelstoke Dec 5 on file while opening later; Blue Mountain read
--     open on Dec 10 with no feed or check behind it);
--   * feed_open counted any lift, so Telluride's free town gondola set its
--     season open on Dec 5 (it opened Dec 11), and a passholder-only day
--     (Mt. Bachelor, Dec 12; public Dec 14) would read as the opening.
--
-- WHAT. Two nullable columns on resort_openings:
--   verified_open           the resort-local day public skiing was verified:
--                           the operator lift feed showed public ski lifts
--                           running (town gondolas, tubing, sightseeing and
--                           ski-school-only lifts excluded, lib/lift-access.ts)
--                           on or after the announced public opening, through
--                           lib/feed-opening.ts detectVerifiedOpening; or a
--                           person's day-of check, written by hand.
--   verified_open_evidence  what verified it, for a person to check.
-- scripts/operator-sync.ts writes verified_open only while it is null, so a
-- stored day is never moved by the feed.
--
-- EFFECT once applied (the code reads the column softly; before this runs,
-- nothing changes):
--   * only verified_open starts the season (lib/openings.ts seasonStartDay);
--     confirmed_open and feed_open stay on file but never open a resort;
--   * a confirmed date that has passed without verification reads UNKNOWN
--     ("Opening unconfirmed" / "Not verified"), never OPEN;
--   * lifts running before a confirmed public date read PRE_SEASON
--     (passholder, early-access or staff day) and are logged for review;
--   * opening-day emails go only on the verified day itself, same day,
--     before 16:00 local (app/api/alerts/feed-openings); the trigger cron's
--     confirmed-date branch mails nobody.
--
-- BACKFILL (in this file, same transaction). Without it, every resort that
-- is open today would drop to "not verified" the moment the columns exist:
-- 46 of the 79 resorts reading OPEN on 2026-12-15 (replayed offline on the
-- reconciled database of 2026-12-15 15:41 UTC, main ab3a91c with #186). So the
-- statements below carry every 2026-27 opening already on file into
-- verified_open, as an explicit list, not a rule over current_date:
--   (a) 43 confirmed_open days the Dec 15 audit records as the first public
--       lift day;
--   (b)  6 confirmed_open days for resorts seen open later, where the day
--       itself comes from an advance announcement (REVIEW in the evidence);
--   (c)  6 feed_open days with no confirmed date (pre-038 any-lift rule);
--   (d)  6 confirmed_open days that were only announced in advance (REVIEW).
--       Kept so these resorts do not drop out mid-season; delete statement
--       (d) and its names from the check to leave them unverified instead.
-- Each row is guarded on the value it was built from (confirmed_open /
-- feed_open as read 2026-12-15) and on verified_open being null, so a row
-- that changed since is left alone, and the check at the end aborts the
-- whole migration rather than demoting it silently. With the backfill the
-- replay shows 0 status changes on 2026-12-15 and 2026-12-19.
--
-- EMAIL. The backfill sends nothing: every day in it is 2026-12-14 or
-- earlier, the trigger cron mails only verified_open = today, and
-- app/api/alerts/feed-openings is called only when operator-sync stores a
-- new day. Afterwards a resort with no lift feed is mailed only when a person
-- records its verified day on that day (data/resort-openings.csv column
-- verified_open, scripts/seed-resort-openings.mjs), not on an announced date.
--
-- SEED. scripts/seed-resort-openings.mjs upserts with merge-duplicates and
-- sends only the CSV's columns, so a re-seed leaves verified_open alone.
--
-- APPLY. By hand (SQL Editor / MCP apply_migration); idempotent.
-- ─────────────────────────────────────────────────────────────

alter table public.resort_openings
  add column if not exists verified_open date,
  add column if not exists verified_open_evidence text;

comment on column public.resort_openings.verified_open is
  'Resort-local day public skiing was verified (lift feed via lib/feed-opening.ts detectVerifiedOpening, or a person''s day-of check). The only thing that starts the season once present; opening-day email goes on this day only.';
comment on column public.resort_openings.verified_open_evidence is
  'What verified verified_open: the feed readings (scripts/operator-sync.ts) or the person''s source.';

-- ── Backfill ─────────────────────────────────────────────────

-- (a) 43 resorts whose confirmed_open is the first public lift day on record.
update public.resort_openings o
   set verified_open = v.day,
       verified_open_evidence = 'Backfilled with migration 038 from confirmed_open, as reconciled by the 2026-12-15 openings audit (#186): data/resort-openings.csv notes record public lifts running that day.'
  from (values
    ('alta', date '2026-11-25', date '2026-11-25', null::date),
    ('alyeska', date '2026-11-28', date '2026-11-28', null::date),
    ('arapahoe-basin', date '2026-10-28', date '2026-10-28', null::date),
    ('aspen-mountain', date '2026-11-26', date '2026-11-26', null::date),
    ('aspen-snowmass', date '2026-11-26', date '2026-11-26', null::date),
    ('big-sky', date '2026-11-25', date '2026-11-25', null::date),
    ('breckenridge', date '2026-11-11', date '2026-11-11', null::date),
    ('bromont', date '2026-12-11', date '2026-12-11', null::date),
    ('castle-mountain', date '2026-12-11', date '2026-12-11', null::date),
    ('copper-mountain', date '2026-11-08', date '2026-11-08', null::date),
    ('crested-butte', date '2026-11-25', date '2026-11-25', null::date),
    ('eldora', date '2026-11-24', date '2026-11-24', null::date),
    ('giants-ridge', date '2026-12-04', date '2026-12-04', null::date),
    ('granby-ranch', date '2026-11-25', date '2026-11-25', null::date),
    ('grand-targhee', date '2026-11-22', date '2026-11-22', null::date),
    ('great-divide', date '2026-11-22', date '2026-11-22', null::date),
    ('heavenly', date '2026-11-20', date '2026-11-20', null::date),
    ('killington', date '2026-11-17', date '2026-11-17', null::date),
    ('lake-louise', date '2026-11-01', date '2026-11-01', null::date),
    ('le-massif', date '2026-12-05', date '2026-12-05', null::date),
    ('monarch-mountain', date '2026-11-28', date '2026-11-28', null::date),
    ('mount-norquay', date '2026-11-06', date '2026-11-06', null::date),
    ('mount-washington-alpine', date '2026-12-11', date '2026-12-11', null::date),
    ('mt-bachelor', date '2026-12-14', date '2026-12-14', null::date),
    ('mt-rose', date '2026-11-06', date '2026-11-06', null::date),
    ('palisades-tahoe', date '2026-11-21', date '2026-11-21', null::date),
    ('park-city', date '2026-11-25', date '2026-11-25', null::date),
    ('powderhorn', date '2026-12-11', date '2026-12-11', null::date),
    ('purgatory', date '2026-11-20', date '2026-11-20', null::date),
    ('revelstoke', date '2026-12-11', date '2026-12-11', null::date),
    ('schweitzer', date '2026-11-27', date '2026-11-27', null::date),
    ('silverstar', date '2026-12-12', date '2026-12-12', null::date),
    ('ski-brule', date '2026-11-26', date '2026-11-26', null::date),
    ('snowbird', date '2026-11-25', date '2026-11-25', null::date),
    ('snowy-range', date '2026-12-04', date '2026-12-04', null::date),
    ('solitude', date '2026-11-19', date '2026-11-19', null::date),
    ('sun-valley', date '2026-11-26', date '2026-11-26', null::date),
    ('taos', date '2026-11-27', date '2026-11-27', null::date),
    ('telluride', date '2026-12-11', date '2026-12-11', null::date),
    ('vail', date '2026-11-13', date '2026-11-13', null::date),
    ('whistler-blackcomb', date '2026-11-20', date '2026-11-20', null::date),
    ('whitewater', date '2026-12-11', date '2026-12-11', null::date),
    ('winter-park', date '2026-11-13', date '2026-11-13', null::date)
  ) as v(slug, day, confirmed, feed)
  join public.resorts r on r.slug = v.slug
 where o.resort_id = r.id
   and o.season = '2026-27'
   and o.verified_open is null
   and o.confirmed_open is not distinct from v.confirmed
   and (v.feed is null or o.feed_open = v.feed);

-- (b) 6 resorts seen open later whose day comes from an advance announcement.
update public.resort_openings o
   set verified_open = v.day,
       verified_open_evidence = 'Backfilled with migration 038 from confirmed_open (2026-12-15 audit, #186). REVIEW: the resort was seen open later, but this day comes from an advance announcement or a report on a later day.'
  from (values
    ('bogus-basin', date '2026-11-21', date '2026-11-21', null::date),
    ('deer-valley', date '2026-12-05', date '2026-12-05', null::date),
    ('keystone', date '2026-10-30', date '2026-10-30', null::date),
    ('loveland', date '2026-11-07', date '2026-11-07', null::date),
    ('marmot-basin', date '2026-11-21', date '2026-11-21', null::date),
    ('wolf-creek', date '2026-10-31', date '2026-10-31', null::date)
  ) as v(slug, day, confirmed, feed)
  join public.resorts r on r.slug = v.slug
 where o.resort_id = r.id
   and o.season = '2026-27'
   and o.verified_open is null
   and o.confirmed_open is not distinct from v.confirmed
   and (v.feed is null or o.feed_open = v.feed);

-- (c) 6 resorts with no confirmed date whose season the lift feed started (pre-038 any-lift rule).
update public.resort_openings o
   set verified_open = v.day,
       verified_open_evidence = 'Backfilled with migration 038 from feed_open: the lift feed showed lifts running that day under the pre-038 rule, which counted any lift. No confirmed date on file.'
  from (values
    ('aspen-highlands', date '2026-12-12', null::date, date '2026-12-12'),
    ('beaver-creek', date '2026-11-28', null::date, date '2026-11-28'),
    ('buttermilk', date '2026-12-12', null::date, date '2026-12-12'),
    ('jackson-hole', date '2026-11-27', null::date, date '2026-11-27'),
    ('steamboat', date '2026-11-27', null::date, date '2026-11-27'),
    ('stowe', date '2026-11-28', null::date, date '2026-11-28')
  ) as v(slug, day, confirmed, feed)
  join public.resorts r on r.slug = v.slug
 where o.resort_id = r.id
   and o.season = '2026-27'
   and o.verified_open is null
   and o.confirmed_open is not distinct from v.confirmed
   and (v.feed is null or o.feed_open = v.feed);

-- (d) 6 resorts whose day was only announced in advance. Kept so they do not drop to
--     "not verified" in mid-season; remove this statement to leave them unverified until a person checks them.
update public.resort_openings o
   set verified_open = v.day,
       verified_open_evidence = 'Backfilled with migration 038 from confirmed_open (2026-12-15 audit, #186). REVIEW: this day was announced in advance; nothing on file shows public lifts running that day.'
  from (values
    ('brundage', date '2026-11-28', date '2026-11-28', null::date),
    ('china-peak', date '2026-11-21', date '2026-11-21', null::date),
    ('mammoth', date '2026-11-13', date '2026-11-13', null::date),
    ('mont-tremblant', date '2026-11-26', date '2026-11-26', null::date),
    ('nakiska', date '2026-11-07', date '2026-11-07', null::date),
    ('panorama', date '2026-12-04', date '2026-12-04', null::date)
  ) as v(slug, day, confirmed, feed)
  join public.resorts r on r.slug = v.slug
 where o.resort_id = r.id
   and o.season = '2026-27'
   and o.verified_open is null
   and o.confirmed_open is not distinct from v.confirmed
   and (v.feed is null or o.feed_open = v.feed);

-- Nothing on file before 2026-12-15 may be left unverified by this migration.
do $$
declare
  left_out text;
begin
  select string_agg(r.slug, ', ' order by r.slug) into left_out
    from public.resort_openings o
    join public.resorts r on r.id = o.resort_id
   where o.season = '2026-27'
     and o.verified_open is null
     and coalesce(o.confirmed_open, o.feed_open) <= date '2026-12-14'
     and r.slug not in ('brundage', 'china-peak', 'mammoth', 'mont-tremblant', 'nakiska', 'panorama');
  if left_out is not null then
    raise exception 'migration 038: opening rows changed since 2026-12-15 and were not backfilled: %. Review them and update the lists above.', left_out;
  end if;
end $$;
