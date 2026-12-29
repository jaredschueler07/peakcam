-- Read-only smoke check after 039 and 20261229202144 in a disposable fixture.
-- Seed at least one active resort before running with ON_ERROR_STOP.
begin read only;
set local role anon;
do $$
declare
  sample uuid;
  payload jsonb;
begin
  if has_schema_privilege('anon','peakcam_mobile_private','usage')
    or has_function_privilege('authenticated','public.mobile_conditions(uuid)','execute')
    or has_table_privilege('anon','public.public_user_conditions','select')
    or has_table_privilege('anon','public.resort_conditions_live','select')
    or has_table_privilege('anon','public.user_conditions','select')
    or has_table_privilege('anon','public.condition_votes','select')
  then raise exception 'unexpected conditions grant'; end if;
  select id into strict sample from public.resorts where is_active is true limit 1;
  payload := public.mobile_conditions(sample);
  if payload is null or jsonb_typeof(payload->'reports') is distinct from 'array'
     or jsonb_array_length(payload->'reports') > 10 or not payload ? 'live'
     or payload - 'reports' - 'live' <> '{}'::jsonb
     or exists (
       select 1 from jsonb_array_elements(payload->'reports') as report
       where report->>'resort_id' is distinct from sample::text
         or report - array['id','resort_id','snow_quality','visibility','wind',
                           'trail_conditions','notes','created_at'] <> '{}'::jsonb
     )
     or (payload->'live' <> 'null'::jsonb and (
       payload->'live'->>'resort_id' is distinct from sample::text
       or (payload->'live') - array['resort_id','top_snow_quality','snow_quality_votes',
         'snow_quality_score','top_comfort','comfort_votes','comfort_score','total_votes_12h'] <> '{}'::jsonb
     ))
  then raise exception 'unexpected mobile projection'; end if;
  if public.mobile_conditions(null) is not null
    or exists (select 1 from public.resorts where is_active is not true and public.mobile_conditions(id) is not null)
  then raise exception 'inactive resort returned data'; end if;
end $$;
rollback;
