-- Only on a disposable fixture after migrations 005, 030 and 044.
begin;
insert into public.resorts(id) values
  ('00000000-0000-4000-8000-000000000001'),
  ('00000000-0000-4000-8000-000000000002');
insert into public.snowpack_daily(resort_id,station_id,date,snow_depth_in,new_snow_in)
select '00000000-0000-4000-8000-000000000001'::uuid,'fixture',current_date - n,depth,snow
from (values (400,100,4),(7,30,8),(5,30,2),(0,15,0),(-1,50,22)) as v(n,depth,snow);
insert into public.snowpack_daily(resort_id,station_id,date)
values ('00000000-0000-4000-8000-000000000002','missing',current_date);
set local role service_role;
do $$
declare
  rec record;
begin
  if has_function_privilege('anon','public.season_stats(numeric,date,date)','execute')
     or has_function_privilege('authenticated','public.season_stats(numeric,date,date)','execute')
  then raise exception 'unexpected public execution'; end if;
  select * into strict rec from public.season_stats(8,current_date-10,current_date-6) where station_id='fixture';
  if row(rec.season_total_in, rec.days_measured, rec.deepest_base_date, rec.powder_days,
         rec.snow_days, rec.week_total_in, rec.latest_depth_in, rec.deepest_base_in, rec.last_date)
    is distinct from row(10::numeric,3,current_date-7,1,2,2::numeric,15::numeric,30::numeric,current_date)
  then raise exception 'season aggregation mismatch'; end if;
  if not exists (select from public.season_stats() where station_id='missing'
    and deepest_base_date is null and days_measured=0)
  then raise exception 'invalid null handling'; end if;
  if exists (select from public.season_stats(8,current_date-500,current_date-6))
    or exists (select from public.season_stats(8,current_date-10,current_date-10))
    or exists (select from public.season_stats(0,current_date-10,current_date-6))
  then raise exception 'window or threshold guard failed'; end if;
end $$;
rollback;
