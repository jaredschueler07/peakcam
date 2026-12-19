-- Apply after 035 and before deploying the new report routes. The old
-- anonymous readers stop working at commit, so coordinate the rollout.
begin;

-- Client reads go through the existing server-rendered conditions pages and
-- /api/drop-in/leaderboard + /ghosts, which only serve accepted runs.
revoke all on public.drop_in_runs, public.condition_votes, public.cam_reports,
  public.user_conditions from public, anon, authenticated;
grant select, insert on public.drop_in_runs, public.condition_votes,
  public.cam_reports, public.user_conditions to service_role;
drop policy if exists "Public accepted leaderboard runs" on public.drop_in_runs;
drop policy if exists "Users can read accepted or own runs" on public.drop_in_runs;
drop policy if exists "Users can read their own rejected runs" on public.drop_in_runs;
drop policy if exists "Public condition_votes read" on public.condition_votes;
drop policy if exists "Public condition_votes insert" on public.condition_votes;
drop policy if exists "Public user_conditions read" on public.user_conditions;
drop policy if exists "Anyone can read non-flagged conditions" on public.user_conditions;
-- Preserve the existing owner-only delete operation without exposing user_id.
drop policy if exists "Own condition ids" on public.user_conditions;
create policy "Own condition ids" on public.user_conditions for select to authenticated
  using ((select auth.uid()) = user_id);
grant select (id), delete on public.user_conditions to authenticated;

create or replace view public.public_user_conditions with (security_invoker = true) as
select id, resort_id, snow_quality, visibility, wind, trail_conditions, notes, created_at
from public.user_conditions
where not is_flagged and created_at between now() - interval '48 hours' and now();

-- Keep suspicious legacy rows for review but exclude them permanently, even
-- after wall time catches up with a previously supplied future timestamp.
alter table public.condition_votes add column if not exists ip_hash text;
alter table public.condition_votes add column if not exists invalid_time boolean not null default false;
update public.condition_votes set invalid_time = true where created_at > clock_timestamp();
create index if not exists condition_votes_recent_idx on public.condition_votes (resort_id, created_at desc);
create index if not exists cam_reports_recent_idx on public.cam_reports (created_at desc);

create or replace view public.resort_conditions_live with (security_invoker = true) as
  with recent_votes as (
    select
      resort_id,
      snow_quality,
      comfort,
      created_at,
      -- Weight: votes decay linearly over 12 hours (1.0 → 0.0)
      least(1, greatest(0, 1.0 - extract(epoch from (now() - created_at)) / 43200.0)) as weight
    from public.condition_votes
    where not invalid_time and created_at <= now() and created_at > now() - interval '12 hours'
  ),
  quality_ranked as (
    select
      resort_id,
      snow_quality,
      count(*) as vote_count,
      sum(weight) as weighted_score,
      row_number() over (
        partition by resort_id
        order by sum(weight) desc
      ) as rn
    from recent_votes
    where snow_quality is not null
    group by resort_id, snow_quality
  ),
  comfort_ranked as (
    select
      resort_id,
      comfort,
      count(*) as vote_count,
      sum(weight) as weighted_score,
      row_number() over (
        partition by resort_id
        order by sum(weight) desc
      ) as rn
    from recent_votes
    where comfort is not null
    group by resort_id, comfort
  )
  select
    r.resort_id,
    q.snow_quality as top_snow_quality,
    q.vote_count as snow_quality_votes,
    round(q.weighted_score::numeric, 2) as snow_quality_score,
    c.comfort as top_comfort,
    c.vote_count as comfort_votes,
    round(c.weighted_score::numeric, 2) as comfort_score,
    (select count(*) from recent_votes rv where rv.resort_id = r.resort_id) as total_votes_12h
  from (select distinct resort_id from recent_votes) r
  left join quality_ranked q on q.resort_id = r.resort_id and q.rn = 1
  left join comfort_ranked c on c.resort_id = r.resort_id and c.rn = 1;

revoke all on public.public_user_conditions, public.resort_conditions_live from public, anon, authenticated;
grant select on public.public_user_conditions, public.resort_conditions_live to service_role;

-- One row per account + resort, including moderated reports. A user's
-- deletion of their report cannot reset the one-hour clock. The conditional
-- upsert serializes concurrent submissions. A failed insert rolls it back.
create table if not exists public.user_condition_cooldowns (
  user_id uuid not null references auth.users(id) on delete cascade,
  resort_id uuid not null references public.resorts(id) on delete cascade,
  submitted_at timestamptz not null,
  primary key (user_id, resort_id)
);
alter table public.user_condition_cooldowns enable row level security;
revoke all on public.user_condition_cooldowns from public, anon, authenticated;
grant select, insert, update on public.user_condition_cooldowns to service_role;
insert into public.user_condition_cooldowns (user_id, resort_id, submitted_at)
  select user_id, resort_id, max(created_at) from public.user_conditions
  where created_at > now() - interval '1 hour'
  group by user_id, resort_id
on conflict (user_id, resort_id) do update set submitted_at = greatest(
  user_condition_cooldowns.submitted_at, excluded.submitted_at
);

create or replace function public.record_user_condition(
  p_resort uuid, p_user uuid, p_snow text, p_visibility text,
  p_wind text, p_trail text, p_notes text, p_flagged boolean
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  submitted timestamptz;
begin
  if length(p_notes) > 500 then raise exception 'invalid notes'; end if;
  insert into public.user_condition_cooldowns (user_id, resort_id, submitted_at)
  values (p_user, p_resort, clock_timestamp())
  on conflict (user_id, resort_id) do update set submitted_at = clock_timestamp()
    where user_condition_cooldowns.submitted_at <= clock_timestamp() - interval '1 hour'
  returning submitted_at into submitted;
  if not found then return false; end if;
  insert into public.user_conditions
    (user_id, resort_id, snow_quality, visibility, wind, trail_conditions, notes, is_flagged, created_at)
  values (p_user, p_resort, p_snow, p_visibility, p_wind, p_trail, p_notes, p_flagged, submitted);
  return true;
end;
$$;

create or replace function public.record_condition_vote(
  p_resort uuid, p_session uuid, p_ip text, p_previous_ip text,
  p_snow text, p_comfort text, p_comment text
) returns boolean language plpgsql security invoker set search_path = '' as $$
declare
  submitted timestamptz;
begin
  if p_session is null or p_ip is null or p_ip !~ '^[0-9a-f]{64}$'
    or p_previous_ip is null or p_previous_ip !~ '^[0-9a-f]{64}$'
    or (p_snow is null and p_comfort is null)
    or p_snow not in ('powder','packed','crud','ice','spring')
    or p_comfort not in ('warm','perfect','cold','freezing')
    or length(p_comment) > 280 then raise exception 'invalid vote'; end if;

  -- Serialize both the IP and the signed-cookie check for this resort.
  perform pg_advisory_xact_lock(3901, hashtext(p_resort::text));
  submitted := clock_timestamp();
  if exists (
    select 1 from public.condition_votes
    where resort_id = p_resort and not invalid_time
      and created_at > submitted - interval '1 hour'
      and (session_id = p_session::text or ip_hash in (p_ip, p_previous_ip))
  ) then return false; end if;
  insert into public.condition_votes
    (resort_id, session_id, ip_hash, snow_quality, comfort, comment, created_at)
  values (p_resort, p_session::text, p_ip, p_snow, p_comfort, p_comment, submitted);
  return true;
end;
$$;

create or replace function public.record_cam_report(
  p_cam uuid, p_session uuid, p_ip text, p_previous_ip text, p_reason text,
  p_resort_link_dead boolean, p_suggested_url text, p_agent text
) returns jsonb language plpgsql security invoker set search_path = '' as $$
declare
  submitted timestamptz;
  report_id uuid;
  should_notify boolean;
begin
  if p_session is null or p_ip is null or p_ip !~ '^[0-9a-f]{64}$'
    or p_previous_ip is null or p_previous_ip !~ '^[0-9a-f]{64}$'
    or length(p_suggested_url) > 500 or length(p_agent) > 500
    then raise exception 'invalid report'; end if;

  -- One transaction lock covers the global rolling burst limit and all
  -- narrower gates. No external calls happen while it is held.
  perform pg_advisory_xact_lock(3902, 0);
  submitted := clock_timestamp();
  if exists (select 1 from public.cam_reports where cam_id = p_cam
             and created_at > submitted - interval '24 hours'
             and (session_id = p_session or ip_hash in (p_ip, p_previous_ip)))
    or exists (select 1 from public.cam_reports where created_at > submitted - interval '10 minutes'
               and (session_id = p_session or ip_hash in (p_ip, p_previous_ip)) offset 4)
    or exists (select 1 from public.cam_reports where created_at > submitted - interval '10 minutes'
               and cam_id = p_cam offset 4)
    or exists (select 1 from public.cam_reports where created_at > submitted - interval '10 minutes'
               offset 19)
    then return jsonb_build_object('limited', true); end if;

  should_notify := not exists (select 1 from public.cam_reports where cam_id = p_cam
                               and created_at > submitted - interval '1 hour');
  insert into public.cam_reports
    (cam_id, session_id, ip_hash, reason, resort_link_dead, suggested_url, user_agent, created_at)
  values (p_cam, p_session, p_ip, p_reason, p_resort_link_dead, p_suggested_url, p_agent, submitted)
  returning id into report_id;
  return jsonb_build_object('id', report_id, 'created_at', submitted, 'notify', should_notify);
end;
$$;

revoke all on function public.record_user_condition(uuid,uuid,text,text,text,text,text,boolean),
  public.record_condition_vote(uuid,uuid,text,text,text,text,text),
  public.record_cam_report(uuid,uuid,text,text,text,boolean,text,text)
  from public, anon, authenticated;
grant execute on function public.record_user_condition(uuid,uuid,text,text,text,text,text,boolean),
  public.record_condition_vote(uuid,uuid,text,text,text,text,text),
  public.record_cam_report(uuid,uuid,text,text,text,boolean,text,text)
  to service_role;
commit;
