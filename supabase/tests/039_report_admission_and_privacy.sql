-- Disposable local database only. Fixtures: one resort, user and cam with the
-- UUIDs below, plus a future-dated 'ice' vote inserted before migration 039.
begin;
set local role anon;
do $$
begin
  if has_table_privilege('public.condition_votes', 'select')
     or has_table_privilege('public.condition_votes', 'insert')
     or has_table_privilege('public.user_conditions', 'select')
     or has_table_privilege('public.drop_in_runs', 'select')
     or has_table_privilege('public.cam_reports', 'insert')
     or has_function_privilege('public.record_condition_vote(uuid,uuid,text,text,text,text,text)','execute')
     or has_function_privilege('public.record_user_condition(uuid,uuid,text,text,text,text,text,boolean)','execute')
     or has_function_privilege('public.record_cam_report(uuid,uuid,text,text,text,boolean,text,text)','execute')
  then raise exception 'anon role has access'; end if;
end $$;
set local role authenticated;
do $$
begin
  if has_table_privilege('public.drop_in_runs', 'select')
     or has_column_privilege('public.user_conditions', 'user_id','select')
     or has_table_privilege('public.user_conditions','insert')
     or has_table_privilege('public.condition_votes','select')
     or has_table_privilege('public.condition_votes','insert')
     or has_function_privilege('public.record_condition_vote(uuid,uuid,text,text,text,text,text)','execute')
     or has_function_privilege('public.record_user_condition(uuid,uuid,text,text,text,text,text,boolean)','execute')
     or has_function_privilege('public.record_cam_report(uuid,uuid,text,text,text,boolean,text,text)','execute')
  then raise exception 'authenticated role has excess access'; end if;
end $$;
set local role service_role;
do $$
declare
  r uuid := 'abcdabcd-0000-4000-8000-000000000001';
  u uuid := 'abcdabcd-0000-4000-8000-000000000002';
  s uuid := 'abcdabcd-0000-4000-8000-000000000003';
  c uuid := 'abcdabcd-0000-4000-8000-000000000004';
  ip text := repeat('a',64);
  prev text := repeat('b',64);
  other text := repeat('c',64);
  result jsonb;
begin
  if not public.record_user_condition(r,u,'packed','clear','calm','groomed',null,true)
     then raise exception 'valid report rejected'; end if;
  if public.record_user_condition(r,u,'powder','clear','calm','groomed',null,false)
     then raise exception 'flagged report did not count'; end if;
  if exists (select from public.public_user_conditions where resort_id = r)
     then raise exception 'flagged report leaked'; end if;
  if not public.record_condition_vote(r,s,ip,prev,'powder',null,null)
     then raise exception 'valid vote rejected'; end if;
  if public.record_condition_vote(r,s,other,prev,'ice',null,null)
     or public.record_condition_vote(r,gen_random_uuid(),other,ip,'ice',null,null)
     then raise exception 'duplicate vote accepted'; end if;
  result := public.record_cam_report(c,s,ip,prev,'broken',false,null,null);
  if (result->>'notify')::boolean is distinct from true then raise exception 'first notification missing'; end if;
  result := public.record_cam_report(c,gen_random_uuid(),ip,prev,'broken',false,null,null);
  if (result->>'limited')::boolean is distinct from true then raise exception 'duplicate report accepted'; end if;
  result := public.record_cam_report(c,gen_random_uuid(),other,prev,'broken',false,null,null);
  if (result->>'notify')::boolean is distinct from false then raise exception 'duplicate notification'; end if;
  for i in 1..4 loop
    result := public.record_cam_report(c,gen_random_uuid(),lpad(i::text,64,'0'),prev,'broken',false,null,null);
    if (result ? 'limited') is distinct from (i = 4) then raise exception 'camera burst cap'; end if;
  end loop;
  if not exists (select 1 from public.condition_votes where invalid_time and session_id = 'old')
    then raise exception 'future vote was not quarantined'; end if;
end $$;
-- now() is the transaction start. Move only the fixture's valid vote into
-- this snapshot to test the aggregate before rolling the transaction back.
reset role;
update public.condition_votes set created_at = now()
 where session_id = 'abcdabcd-0000-4000-8000-000000000003';
set local role service_role;
do $$
begin
  if not exists (select from public.resort_conditions_live
    where resort_id = 'abcdabcd-0000-4000-8000-000000000001'
    and total_votes_12h = 1 and top_snow_quality = 'powder' and snow_quality_score = 1)
    then raise exception 'vote aggregate unsafe'; end if;
end $$;
rollback;
