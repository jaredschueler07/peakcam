-- Apply after deploying the server-only aggregate reader. The 15 minute
-- cache and single flight remain in lib/public-api/data.ts.
begin;
set local lock_timeout = '3s';
create or replace function public.season_stats(
  powder_in numeric default 8, season_start date default null, week_start date default null
)
returns table (
  resort_id uuid, station_id text, season_total_in numeric, snow_days integer,
  powder_days integer, days_measured integer, deepest_base_in numeric,
  deepest_base_date date, week_total_in numeric, last_date date, latest_depth_in numeric
)
language sql stable security invoker set search_path = '' as $$
  with params as (
    select coalesce(season_start, make_date(extract(year from current_date)::int -
      case when extract(month from current_date) < 10 then 1 else 0 end, 10, 1)) as s0,
      coalesce(week_start, current_date - 6) as w0
  ), agg as (
    select d.resort_id,
      coalesce(sum(d.new_snow_in), 0) as season_total_in,
      (count(*) filter (where d.new_snow_in >= 1))::int as snow_days,
      (count(*) filter (where d.new_snow_in >= powder_in))::int as powder_days,
      count(d.snow_depth_in)::int as days_measured,
      max(d.snow_depth_in) as deepest_base_in,
      (array_agg(d.date order by d.snow_depth_in desc, d.date)
        filter (where d.snow_depth_in is not null))[1] as deepest_base_date,
      coalesce(sum(d.new_snow_in) filter (where d.date >= p.w0), 0) as week_total_in,
      max(d.date) as last_date
    from public.snowpack_daily d cross join params p
    -- Bound even internal calls. Allow a cached UTC date across midnight.
    where p.s0 between current_date - 367 and current_date
      and p.w0 between current_date - 8 and current_date
      and powder_in between 1 and 48
      and d.date between p.s0 and current_date
    group by d.resort_id
  )
  select a.resort_id, l.station_id, a.season_total_in, a.snow_days, a.powder_days,
    a.days_measured, a.deepest_base_in, a.deepest_base_date, a.week_total_in,
    a.last_date, l.snow_depth_in
  from agg a join public.snowpack_daily l on l.resort_id = a.resort_id and l.date = a.last_date;
$$;
revoke all on function public.season_stats(numeric,date,date) from public, anon, authenticated;
grant execute on function public.season_stats(numeric,date,date) to service_role;
commit;
