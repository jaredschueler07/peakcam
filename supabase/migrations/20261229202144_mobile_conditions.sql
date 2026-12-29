-- Requires the reviewed, time-bounded views from 039. The API exposes one
-- read by active resort UUID. Never grant view or raw table access to clients.
begin;
set local lock_timeout = '3s';
set local statement_timeout = '15s';

-- Keep the definer outside every PostgREST schema. Neither client role has
-- schema usage. The SQL-standard wrapper binds its reference at definition.
create schema peakcam_mobile_private;
revoke all on schema peakcam_mobile_private from public, anon, authenticated, service_role;

create function peakcam_mobile_private.conditions(p_resort_id uuid)
returns jsonb
language sql stable strict security definer
set search_path = ''
return (
  select pg_catalog.jsonb_build_object(
    'live', (
      select pg_catalog.jsonb_build_object(
        'resort_id', v.resort_id,
        'top_snow_quality', v.top_snow_quality,
        'snow_quality_votes', v.snow_quality_votes,
        'snow_quality_score', v.snow_quality_score,
        'top_comfort', v.top_comfort,
        'comfort_votes', v.comfort_votes,
        'comfort_score', v.comfort_score,
        'total_votes_12h', v.total_votes_12h
      )
      from public.resort_conditions_live as v
      where v.resort_id = r.id
    ),
    'reports', coalesce((
      select pg_catalog.jsonb_agg(pg_catalog.to_jsonb(report) order by report.created_at desc, report.id)
      from (
        select u.id, u.resort_id, u.snow_quality, u.visibility, u.wind,
               u.trail_conditions, u.notes, u.created_at
        from public.public_user_conditions as u
        where u.resort_id = r.id
        order by u.created_at desc, u.id
        limit 10
      ) as report
    ), '[]'::jsonb)
  )
  from public.resorts as r
  where r.id = p_resort_id and r.is_active is true
);

create function public.mobile_conditions(p_resort_id uuid)
returns jsonb
language sql stable strict security invoker
set search_path = ''
return peakcam_mobile_private.conditions(p_resort_id);

-- Override Supabase's default function grants in the same transaction.
revoke all on function peakcam_mobile_private.conditions(uuid) from public, anon, authenticated, service_role;
revoke all on function public.mobile_conditions(uuid) from public, anon, authenticated, service_role;
grant execute on function peakcam_mobile_private.conditions(uuid) to anon;
grant execute on function public.mobile_conditions(uuid) to anon;
notify pgrst, 'reload schema';
commit;
