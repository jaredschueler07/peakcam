-- Pause the renderer and deploy the media route before applying. Never rerun
-- 031 after this migration: it resets the bucket's visibility.
begin;
alter table public.cam_timelapses enable row level security;
drop policy if exists "Public cam_timelapses read" on public.cam_timelapses;
create policy "Public cam_timelapses read" on public.cam_timelapses for select to anon, authenticated
using (exists (
  select 1 from public.cams c where c.id = cam_timelapses.cam_id
    and c.archive_allowed and c.is_active and not c.auto_disabled
));

-- Block direct downloads and signing via any broader storage read policy.
update storage.buckets set public = false where id = 'cam-timelapses';
drop policy if exists "Timelapse private originals" on storage.objects;
create policy "Timelapse private originals" on storage.objects as restrictive
for select to anon, authenticated using (bucket_id <> 'cam-timelapses');

update public.cam_timelapses
set url = regexp_replace(url, '^https://[^/]+/storage/v1/object/public/cam-timelapses/', 'https://www.peakcam.io/media/timelapses/'),
    poster_url = regexp_replace(poster_url, '^https://[^/]+/storage/v1/object/public/cam-timelapses/', 'https://www.peakcam.io/media/timelapses/')
where url like '%/storage/v1/object/public/cam-timelapses/%'
   or poster_url like '%/storage/v1/object/public/cam-timelapses/%';
commit;
