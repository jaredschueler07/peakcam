-- Apply after 035. The public routes have no direct INSERT fallback.
begin;
set local lock_timeout = '3s';

create index if not exists ask_log_created_idx on public.agent_memory (created_at desc)
  where entity = 'ask:unmatched';

create or replace function public.record_unmatched_question(p_question text, p_source text, p_via text)
returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  ts timestamptz;
  subject text;
  recent integer;
begin
  if p_question is null or length(p_question) > 200 or
     p_source is null or p_source !~ '^[a-f0-9]{32}$' or
     p_via is null or p_via not in ('api', 'mcp') then return false; end if;
  subject := btrim(regexp_replace(p_question, '[[:space:]]+', ' ', 'g'));
  if subject = '' then return false; end if;

  -- One non-blocking writer across both public endpoints and all instances.
  -- Drop samples under contention instead of queuing work.
  if not pg_try_advisory_xact_lock(21419, 41) then return false; end if;
  ts := clock_timestamp();
  delete from public.agent_memory where id in (
    select id from public.agent_memory where entity = 'ask:unmatched'
    and (expires_at <= ts or created_at <= ts - interval '30 days')
    order by created_at limit 100
  );

  -- Bound retention even if historical rows have a missing/bad TTL.
  if exists (select 1 from public.agent_memory where entity = 'ask:unmatched' offset 3599 limit 1)
    then return false; end if;
  select count(*) into recent from public.agent_memory
    where entity = 'ask:unmatched' and created_at > ts - interval '24 hours';
  if recent >= 120 or (recent >= 60 and random() >= 0.1) then return false; end if;

  if exists (select 1 from public.agent_memory where entity = 'ask:unmatched'
      and created_at > ts - interval '24 hours' and lower(fact) = lower(subject))
    or (select count(*) from public.agent_memory where entity = 'ask:unmatched'
      and created_at > ts - interval '1 hour') >= 20
    or (select count(*) from public.agent_memory where entity = 'ask:unmatched'
      and source_thread = p_source and created_at > ts - interval '1 hour') >= 3
    then return false; end if;

  insert into public.agent_memory(entity, fact, source_agent, source_thread, confidence, created_at, expires_at)
    values ('ask:unmatched', subject, 'ask-' || p_via, p_source, 0.5, ts, ts + interval '30 days');
  return true;
end;
$$;
revoke all on function public.record_unmatched_question(text,text,text) from public, anon, authenticated;
grant execute on function public.record_unmatched_question(text,text,text) to service_role;
commit;
