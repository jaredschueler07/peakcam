-- Apply before deploying the updated camera health job. Existing camera rows
-- keep the legacy fallback until their next probe. No historical data deleted.
alter table public.cams add column if not exists last_probe_ok boolean;

-- Reject future-dated provider observations on new writes. NOT VALID keeps
-- historical outliers available for review without blocking rollout.
alter table public.operator_status drop constraint if exists operator_observation_time;
alter table public.operator_status add constraint operator_observation_time
  check (isfinite(observed_at) and isfinite(fetched_at) and observed_at <= fetched_at) not valid;

-- Filter before choosing the latest row so valid reports remain visible.
create or replace view public.latest_operator_status
with (security_invoker = true) as
select
  r.id as resort_id,
  l.id,
  l.source,
  l.source_id,
  l.observed_at,
  l.fetched_at,
  l.lifts_open,
  l.lifts_hold,
  l.lifts_scheduled,
  l.lifts_closed,
  l.lifts_total,
  l.trails_open,
  l.trails_total,
  l.base_depth_in,
  l.surface,
  l.opening_date,
  l.source_url,
  l.verified
from public.resorts r
cross join lateral (
  select s.*
  from public.operator_status s
  where s.resort_id = r.id
    and s.observed_at <= now()
    and s.observed_at <= s.fetched_at
    and isfinite(s.observed_at)
    and isfinite(s.fetched_at)
  order by s.observed_at desc
  limit 1
) l;
