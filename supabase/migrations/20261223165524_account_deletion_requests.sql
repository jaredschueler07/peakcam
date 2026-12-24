-- Companion for the existing account-deletion channel in app/about/page.tsx.
-- No default turnaround promise. An operator enables intake by adding the policy row.
begin;
create table public.account_deletion_policy (
    enabled boolean primary key default true check (enabled),
    processing_days smallint not null check (processing_days > 0)
);

-- One pending request per account. A retry never moves its timestamp or changes
-- the agreed window. The receipt disappears with the account on fulfillment.
create table public.account_deletion_requests (
    user_id uuid primary key references auth.users(id) on delete cascade,
    processing_days smallint not null check (processing_days > 0),
    requested_at timestamptz not null default now()
);
create index account_deletion_requested_at_idx on public.account_deletion_requests (requested_at);

alter table public.account_deletion_policy enable row level security;
alter table public.account_deletion_requests enable row level security;
revoke all on public.account_deletion_policy, public.account_deletion_requests from public, anon, authenticated;
grant select (processing_days) on public.account_deletion_policy to authenticated;
grant select, insert (user_id, processing_days) on public.account_deletion_requests to authenticated;

create policy deletion_policy_read on public.account_deletion_policy
    for select to authenticated using (true);
create policy deletion_receipt_read on public.account_deletion_requests
    for select to authenticated using ((select auth.uid()) = user_id);
create policy deletion_request_own_account on public.account_deletion_requests
    for insert to authenticated with check (
        (select auth.uid()) = user_id
        and processing_days = (select p.processing_days from public.account_deletion_policy p)
    );
commit;
