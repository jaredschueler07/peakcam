-- Apply once in a coordinated deployment. Old calendar/Atom links keep read
-- access, but old management links must be replaced through the signup form.
begin;

alter table public.alert_subscribers add column if not exists feed_token_hash text;
create unique index if not exists alert_subscribers_feed_token_hash_idx
  on public.alert_subscribers (feed_token_hash) where feed_token_hash is not null;

-- The previous 64-character token might already be in a third-party reader.
-- Never accept it for management again, including on subsequent migrations.
alter table public.alert_subscribers alter column manage_token
  set default ('m_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''));
update public.alert_subscribers
set feed_token_hash = encode(sha256(convert_to(manage_token, 'UTF8')), 'hex'),
    manage_token = default
where manage_token !~ '^m_[a-f0-9]{64}$';

-- All accepted requests count against the rolling budgets, even when a
-- provider refuses delivery. Only unconfirmed new requests have inbox data.
create table if not exists public.alert_mail_requests (
  created_at timestamptz not null default clock_timestamp(),
  recipient_hash text not null,
  source_hash text not null,
  confirmation_hash text unique,
  pending_email text,
  pending_prefs jsonb
);
alter table public.alert_mail_requests enable row level security;
revoke all on table public.alert_mail_requests from public, anon, authenticated;
grant select, insert, update, delete on public.alert_mail_requests to service_role;

-- A single transaction gate serializes the small global quota across workers.
-- No lock is held during provider I/O. Suppression returns zero rows.
create or replace function public.reserve_alert_mail(
  p_email text, p_recipient_hash text, p_source_hash text,
  p_confirmation_hash text, p_prefs jsonb
) returns table (existing_token text)
language plpgsql security invoker set search_path = '' as $$
declare
  at_time timestamptz;
  active_token text;
begin
  perform pg_advisory_xact_lock(194032, 40);
  at_time := clock_timestamp();
  delete from public.alert_mail_requests where created_at <= at_time - interval '24 hours';
  if (select count(*) >= 150
      or count(*) filter (where created_at > at_time - interval '1 hour') >= 30
      or count(*) filter (where created_at > at_time - interval '1 second') >= 1
      or count(*) filter (where source_hash = p_source_hash) >= 12
      or count(*) filter (where source_hash = p_source_hash and created_at > at_time - interval '1 hour') >= 5
      or count(*) filter (where recipient_hash = p_recipient_hash) >= 3
      or count(*) filter (where recipient_hash = p_recipient_hash and created_at > at_time - interval '1 hour') >= 1
      from public.alert_mail_requests) then
    return;
  end if;

  select s.manage_token into active_token from public.alert_subscribers s where s.email = p_email;
  insert into public.alert_mail_requests
      (created_at, recipient_hash, source_hash, confirmation_hash, pending_email, pending_prefs)
    values (at_time, p_recipient_hash, p_source_hash,
            case when active_token is null then p_confirmation_hash end,
            case when active_token is null then p_email end,
            case when active_token is null then p_prefs end);
  return query select active_token;
end;
$$;

-- Only an explicit mailbox confirmation POST can activate saved preferences.
-- Keep quota rows until expiry, but clear pending data on success. Never give
-- a stale link authority over an account created after the request.
create or replace function public.confirm_alert_mail(p_confirmation_hash text)
returns text language plpgsql security invoker set search_path = '' as $$
declare
  pending public.alert_mail_requests%rowtype;
  created_id uuid;
  new_token text;
begin
  perform pg_advisory_xact_lock(194032, 40);
  select * into pending from public.alert_mail_requests
    where confirmation_hash = p_confirmation_hash and created_at > clock_timestamp() - interval '24 hours'
    for update;
  if not found then return null; end if;
  update public.alert_mail_requests
    set confirmation_hash = null, pending_email = null, pending_prefs = null
    where pending_email = pending.pending_email;
  insert into public.alert_subscribers(email) values (pending.pending_email)
    on conflict (email) do nothing returning id, manage_token into created_id, new_token;
  if created_id is null then return null; end if;
  insert into public.alert_preferences(subscriber_id, resort_id, threshold_inches, opening_day)
    select created_id, p.resort_id, p.threshold_inches, p.opening_day
    from jsonb_to_recordset(pending.pending_prefs) as p(resort_id uuid, threshold_inches integer, opening_day boolean)
    join public.resorts r on r.id = p.resort_id and r.is_active
    on conflict (subscriber_id, resort_id) do nothing;
  if not found then
    delete from public.alert_subscribers where id = created_id;
    return null;
  end if;
  return new_token;
end;
$$;

revoke all on function public.reserve_alert_mail(text,text,text,text,jsonb) from public, anon, authenticated;
revoke all on function public.confirm_alert_mail(text) from public, anon, authenticated;
grant execute on function public.reserve_alert_mail(text,text,text,text,jsonb) to service_role;
grant execute on function public.confirm_alert_mail(text) to service_role;
commit;
