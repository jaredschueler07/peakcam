-- Use an isolated local database with 003 and 041. Leave no test data.
begin;
do $$
declare
  source text := repeat('a', 32);
  spare uuid;
begin
  if has_function_privilege('anon', 'public.record_unmatched_question(text,text,text)', 'execute')
     or has_function_privilege('authenticated', 'public.record_unmatched_question(text,text,text)', 'execute')
     or not has_function_privilege('service_role', 'public.record_unmatched_question(text,text,text)', 'execute')
  then raise exception 'invalid RPC grants'; end if;
  insert into public.agent_memory(entity, fact, source_agent, expires_at)
    values ('unrelated', 'keep me', 'fixture', now() - interval '1 day') returning id into spare;
  insert into public.agent_memory(entity, fact, source_agent, expires_at)
    values ('ask:unmatched', 'expired', 'fixture', now() - interval '1 day');
  if public.record_unmatched_question('empty', null, 'api') or
    not public.record_unmatched_question('  Some   question ', source, 'api') or
    public.record_unmatched_question('some question', repeat('b',32), 'mcp')
  then raise exception 'invalid admission or duplicate'; end if;
  if exists (select 1 from public.agent_memory where entity = 'ask:unmatched' and fact = 'expired')
    or not exists(select 1 from public.agent_memory where id = spare)
  then raise exception 'wrong cleanup scope'; end if;
  perform public.record_unmatched_question('two', source, 'api');
  perform public.record_unmatched_question('three', source, 'mcp');
  if public.record_unmatched_question('four', source, 'api') then raise exception 'source limit failed'; end if;
  for i in 1..25 loop
    perform public.record_unmatched_question('other ' || i, lpad(to_hex(i), 32, '0'), 'api');
  end loop;
  if (select count(*) from public.agent_memory where entity='ask:unmatched') <> 20
  then raise exception 'hourly cap failed'; end if;
  insert into public.agent_memory(entity, fact, source_agent, created_at)
    select 'ask:unmatched', 'recent', 'fixture', now() - interval '2 hours' from generate_series(1,100);
  if public.record_unmatched_question('daily', repeat('b',32), 'api')
  then raise exception 'daily cap failed'; end if;
  insert into public.agent_memory(entity, fact, source_agent, created_at)
    select 'ask:unmatched', 'older', 'fixture', now() - interval '2 days' from generate_series(1,3600);
  if public.record_unmatched_question('physical', repeat('b',32), 'api')
  then raise exception 'storage cap failed'; end if;
end $$;
rollback;
