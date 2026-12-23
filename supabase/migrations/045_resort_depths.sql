-- ─────────────────────────────────────────────────────────────
-- Migration 045 — operator-reported base depth ranges (`public.resort_depths`)
-- and optional `official_depth` JSONB field on `public.latest_snow_reports`.
--
-- Additive only: no backfill, defaults, or indexes on `public.snow_reports`, and no
-- DDL/DML on `public.operator_status`. Adds nullable `public.snow_reports.model_valid_at`
-- (`timestamptz`); updated `model-sync` must follow this migration.
-- Matches migration 029's `latest_snow_reports` column order, `security_invoker`,
-- and `r.id as resort_id` lateral pushdown; appends one nullable `official_depth`
-- column via a primary-key LEFT JOIN to `public.resort_depths`, then `l.model_valid_at`.
--
-- APPLY. By hand (SQL Editor / MCP apply_migration). Idempotent; safe to re-run.
-- ─────────────────────────────────────────────────────────────

begin;

set local lock_timeout = '3s';

create table if not exists public.resort_depths (
  resort_id   uuid primary key references public.resorts(id) on delete cascade,
  min_in      integer not null,
  max_in      integer not null,
  observed_at timestamptz not null,
  fetched_at  timestamptz not null,
  label       text not null,
  source_url  text not null,
  constraint resort_depths_range_check
    check (
      min_in between 0 and 600
      and max_in between 0 and 600
      and max_in >= min_in
    ),
  constraint resort_depths_label_check
    check (
      char_length(label) between 1 and 80
      and btrim(label) <> ''
      and label !~ '[[:cntrl:]]'
    ),
  constraint resort_depths_source_url_check
    check (
      char_length(source_url) between 1 and 2048
      and source_url ~ '^https://([A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?\.)+([A-Za-z]{2,}|xn--[A-Za-z0-9-]+)(:[0-9]{1,5})?([/?#][^[:space:][:cntrl:]]*)?$'
      and source_url !~* '^https://([^/?#]+\.)?(localhost|local|internal|home\.arpa)(:|/|\?|#|$)'
    ),
  constraint resort_depths_time_check
    check (
      isfinite(observed_at)
      and isfinite(fetched_at)
      and observed_at <= fetched_at + interval '15 minutes'
    )
);

comment on table public.resort_depths is
  'Latest operator-reported base depth range per resort (one row per resort; upserted on resort_id). Separate from telemetry snow_reports.';

-- Keep the fresher observation when a late retry upserts an older row
-- without failing the surrounding PostgREST upsert batch.
create or replace function public.resort_depths_keep_fresher()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.observed_at < old.observed_at
     or (new.observed_at = old.observed_at and new.fetched_at < old.fetched_at) then
    return old;
  end if;
  return new;
end;
$$;

revoke all on function public.resort_depths_keep_fresher() from public, anon, authenticated;
grant execute on function public.resort_depths_keep_fresher() to service_role;

drop trigger if exists resort_depths_keep_fresher on public.resort_depths;
create trigger resort_depths_keep_fresher
  before update on public.resort_depths
  for each row
  execute function public.resort_depths_keep_fresher();

-- RLS: public read only; writes are service_role only.
alter table public.resort_depths enable row level security;

drop policy if exists "resort_depths public read" on public.resort_depths;
create policy "resort_depths public read"
  on public.resort_depths
  for select
  to anon, authenticated
  using (true);

revoke all on table public.resort_depths from public, anon, authenticated;
grant select on table public.resort_depths to anon, authenticated;
grant select, insert, update, delete on table public.resort_depths to service_role;

-- Additive nullable model source time (no backfill, default, or index);
-- updated model-sync must follow this migration.
alter table public.snow_reports
  add column if not exists model_valid_at timestamptz;

-- Retain migration 029's exact columns, order, types, security_invoker = true,
-- and indexed per-resort pushdown (`r.id as resort_id`); append optional JSONB
-- `official_depth` from a PK LEFT JOIN when fresh (within 36h, <= +15m), then
-- nullable `l.model_valid_at`.
create or replace view public.latest_snow_reports
with (security_invoker = true) as
select
  l.id,
  r.id as resort_id,
  l.base_depth,
  l.new_snow_24h,
  l.new_snow_48h,
  l.trails_open,
  l.trails_total,
  l.lifts_open,
  l.lifts_total,
  l.conditions,
  l.source,
  l.updated_at,
  l.swe_in,
  l.pct_of_normal,
  l.trend_7d,
  l.outlook,
  l.auto_cond_rating,
  l.snowing_now,
  l.confidence,
  l.source_count,
  l.sources_used,
  case
    when d.resort_id is not null
      and isfinite(d.observed_at)
      and isfinite(d.fetched_at)
      and d.observed_at >= now() - interval '36 hours'
      and d.observed_at <= now() + interval '15 minutes'
      and d.observed_at <= d.fetched_at + interval '15 minutes'
    then jsonb_build_object(
      'minIn', d.min_in,
      'maxIn', d.max_in,
      'observedAt', d.observed_at,
      'label', d.label,
      'url', d.source_url
    )
    else null
  end as official_depth,
  l.model_valid_at
from public.resorts r
cross join lateral (
  select s.*
  from public.snow_reports s
  where s.resort_id = r.id
  order by s.updated_at desc
  limit 1
) l
left join public.resort_depths d
  on d.resort_id = r.id;

comment on view public.latest_snow_reports is
  'Latest snow_reports row per resort. resort_id comes from resorts.id so a per-resort filter pushes down to one index probe (migration 029); appends nullable official_depth JSONB when public.resort_depths is fresh and nullable l.model_valid_at (migration 045).';

commit;
