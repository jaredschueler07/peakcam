# Cam still archive policy

> Status: in force from 2026-10-18 (migration 024, Sprint 8 of the 2026-10-18 execution plan);
> cadence and retention tiers revised the same day by parity block P8 (15-min captures, 48 h / 6 h / 30 d).
> Owner: PeakCam ops. Takedown contact: see "Takedown and opt-out" below.
> Code: `scripts/cam-capture-stills.ts` (writes), `lib/cam-timeline.ts` (rules),
> `lib/supabase.ts` `getCamTimeline()` (reads), `supabase/migrations/024_cam_still_history.sql`.
> Clips (section 8): `scripts/cam-timelapse.ts`, `lib/cam-timelapse.ts`, migrations 025 + 031.

PeakCam links to and embeds webcams that resorts and their camera providers publish.
Until October 2026 it kept nothing from any of them beyond a single "latest frame" for
the 25 cams whose players expose no still of their own. This document says which cams
PeakCam now keeps a short history for, which it does not, for how long, and how to turn
a cam off.

## 1. What is archived

A cam is archived only when `cams.archive_allowed = true`. The default is **false**; the
column is the single switch, and the public read view (`cam_still_timeline`) joins
through it, so flipping a cam off hides its history from the site at once.

Migration 024 set `archive_allowed = true` once, for cams that fall in one of these
groups. The TypeScript mirror of the rule is `archiveAllowedByDefault()` in
`lib/cam-timeline.ts`; the SQL is the one `UPDATE` at the end of the migration.

| Group | Why it is allowed | Rows flagged 2026-10-18 |
| --- | --- | --- |
| PeakCam-captured (`cams.still_url` set) | PeakCam already captures and stores a frame for these cams every run; the archive only stops throwing the old frames away. | 25 |
| Operator image feeds (`embed_type = 'image'`) | The operator publishes a plain, unauthenticated JPEG URL that refreshes in place. Archiving is a copy of what every visitor's browser already downloads. | 125 |
| Brownrice snapshot (`player.brownrice.com`, `liveN.brownrice.com`, `tsvweather.brownrice.com`) | The player's own `og:image` is a public `/snapshot/<stream>` endpoint. | 91 |
| ipcamlive snapshot (`www.ipcamlive.com`, `gN.ipcamlive.com`) | Public `player/snapshot.php?alias=` next to every player. | 26 |
| Ozolio poster (`relay.ozolio.com`) | Public `pub.api?cmd=poster` the player itself fetches. | 2 |
| **Total** | | **269 of 442 cams (249 active)** |

The run-time predicate, verified against production before the update was applied:

```sql
embed_type <> 'link'
and coalesce(split_part(embed_url,'/',3),'') !~ '(^|\.)(roundshot\.com|windy\.com|opensnow\.com)$'
and (
  still_url is not null
  or embed_type = 'image'
  or (embed_type = 'iframe' and host ~ '^(player|live[0-9]{1,3}|tsvweather)\.brownrice\.com$')
  or (embed_type = 'iframe' and host ~ '^(www|g[0-9]{1,2})\.ipcamlive\.com$')
  or (embed_type = 'iframe' and host = 'relay.ozolio.com')
)
```

## 2. What is linked only (never archived)

| Group | Rows | Reason |
| --- | --- | --- |
| YouTube streams | 124 | Player-only. YouTube's terms do not allow frame capture; the card uses YouTube's own poster, which is fetched live, never stored. |
| Roundshot (any `*.roundshot.com` host, including the two `backend.roundshot.com` image rows) | 15 | Named player-only in the plan's default decision. Roundshot sells its own archive product; PeakCam links. |
| Aggregator re-publishers (`windy.com`, `opensnow.com` image URLs) | 6 | The image URL is a third party's copy, not the operator's endpoint. PeakCam's permission to show it does not extend to re-archiving it. |
| Generic iframes without a PeakCam capture (Verkada, livespotting, timecam, earthcam and others that the capture job cannot read) | 26 | No frame exists to archive. |
| Link-outs (`embed_type = 'link'`) | 21 | Nothing is embedded at all. |

New cams imported from `data/cams.csv` default to `archive_allowed = false`. The
importer does not set the column; run the migration's `UPDATE` again (it is additive)
or flip rows by hand after checking the provider against the table above.

## 3. What a frame is

- One JPEG per cam per run, at most 1280 px wide, quality 4, about 40 KB.
- Captured every 15 min (`com.peakcam.cam-stills.plist`, `StartInterval` 900 s,
  `CAPTURE_INTERVAL_S` in `lib/cam-timeline.ts`). The 24 h number stamped on the
  frame is whatever `latest_snow_reports` holds at capture; the SNOTEL sync
  refreshes it every 6 h. Cams that only need a "latest frame" (not
  `archive_allowed`) are still captured once per 6 h: the job skips them while
  `cams.still_captured_at` is fresher than that, so the heavy HLS grabs keep their
  old rhythm (`--force-latest` overrides).
- Stored in the public bucket `cam-stills` under `archive/<cam_id>/<iso>.jpg`,
  immutable path, one-year cache headers. The existing "latest frame" objects under
  `<cam_id>/` are untouched and keep their own 7-day retention.
- A row in `cam_stills`: `captured_at`, `path`, capture `source`, dimensions and size,
  blank-frame stats, `snow_24h_at_capture` (the resort's `latest_snow_reports.new_snow_24h`
  at capture time, null when the resort has no report), and `keeper`.
- Blank frames (near-uniform or near-black, the same check the latest-frame job
  uses) are never archived. A dark night is a gap, not a black square.

## 4. Retention

Three tiers, judged per cam by the age of the frame at prune time:

| Age of frame | Kept | Why |
| --- | --- | --- |
| 0 to 48 h | Every frame (96 a day at 15 min) | "Last 24 h on tape" at full density; the source for the P8 block-2 timelapses. |
| 48 h to 30 days | One frame per 6 h bucket per cam: the earliest keeper in the bucket if there is one, otherwise the earliest frame | "Same time last week" and the month's storm days without an open-ended archive. |
| Over 30 days | Keepers (`snow_24h_at_capture >= 6` in.) only, to 365 days | The "last storm on tape" frame. One season's worth of storm days per cam. |

Buckets are 6 h slots aligned to the UTC epoch, so a bucket is the same slot on
every run. The selection is pure and idempotent (`selectPrune()` in
`lib/cam-timeline.ts`, unit-tested in `lib/cam-timeline.test.ts`): the survivor of
a bucket is always its oldest keeper-preferred frame, which is also the first frame
of that bucket to age past 48 h, so a second pass over the survivors deletes
nothing. Thresholds: `FULL_RETENTION_HOURS`, `THIN_BUCKET_HOURS`,
`ARCHIVE_RETENTION_DAYS`, `KEEPER_RETENTION_DAYS`, `KEEPER_MIN_SNOW_24H_IN`.

The capture job prunes at the end of every run (`pruneArchive()` in
`scripts/cam-capture-stills.ts`): storage object first, then the row. A frame whose
object delete fails keeps its row and is retried next run, so storage is never
orphaned. Each run reads two bounded candidate sets: rows past their expiry cutoff
(at most 1,000 per run; the rest follow next run) and the thinning band behind the
48 h edge, `PRUNE_LOOKBACK_DAYS` (7) deep, snapped to whole buckets
(`pruneWindow()`). After downtime longer than a week run
`npx tsx scripts/cam-capture-stills.ts --prune-only --prune-lookback-days 30` once
for a full pass; `--dry-run` reports what would go.

### Storage estimate

| | |
| --- | --- |
| Archive-allowed active cams | 249 today; about 405 once the P8 cam additions are flagged |
| Frames per cam per day (first 48 h) | 96 |
| Bytes per frame | about 30 to 40 KB |
| Written per day at 250 cams | about 700 MB to 1 GB (the plan's 96 × 30 KB × 250 estimate) |
| Held in the 48 h tier at 250 cams | about 1.4 to 2 GB |
| Held in the 6 h tier (28 days × 4 frames × 250 cams) | about 1 GB |
| Keepers | about 40 KB × 4 per storm day per cam; a 30-storm-day season across 405 cams adds about 2 GB at most |
| Steady state at 405 cams | about 6 GB, well inside the Pro plan's 100 GB |

Per-run work is bounded by the cam count: one capture, one upload and one row per
archive-allowed cam, plus the prune queries above. Production use before the
archive (2026-10-18): 1,170 objects, 106 MB.

## 5. Where it shows

- Resort page: a "Last 24 h" strip of up to four frames for one cam (the page's lead
  cam when it has frames, otherwise the first cam that does), each labelled with the
  capture time and the 24 h number at capture, and a "Last storm on tape" frame when a
  keeper exists. The strip renders nothing when there are no rows.
- Open Graph image: the newest archived frame for the resort is the share-card
  background when one exists.
- Read path: `cam_still_timeline` (public view, `security_invoker`, filtered to
  `archive_allowed and is_active and not auto_disabled`), through `getCamTimeline(camId, hours)`
  in `lib/supabase.ts`. The MCP `get_cam_timeline(slug, camId, hours<=48)` tool
  (Sprint 5's server) should call the same function and `shapeTimeline()` from
  `lib/cam-timeline.ts`; `hours` is clamped to 48 by `clampHours()`.

## 6. Takedown and opt-out

A resort or camera provider that does not want PeakCam to keep frames can use the
"Report this cam" button on any cam tile (it emails the cam-report admin address,
`CAM_REPORT_ADMIN_EMAIL`, see `lib/cam-reports/email.ts`) or write to the contact
address on the About page. PeakCam will:

1. Set `archive_allowed = false` for the cam(s) the same working day. The history
   disappears from the site immediately (view filter) and from the API on its next
   fetch.
2. Delete the archived objects and rows for those cams by hand, without waiting for
   retention:

   ```sql
   -- after setting archive_allowed = false
   select path from cam_stills where cam_id in (...);  -- delete these objects from bucket cam-stills
   delete from cam_stills where cam_id in (...);
   ```

3. Reply confirming the removal.

Written outreach to providers ahead of time is not part of this sprint (plan section
1, item 3); the groups in section 1 were chosen because their endpoints are already
public and already fetched by every visitor's browser.

## 7. How to flip a cam off (or on)

```sql
-- off: history vanishes from the site now; objects are pruned by retention, or by hand as above
update cams set archive_allowed = false where id = '<cam uuid>';

-- on: only for providers in section 1's table
update cams set archive_allowed = true where id = '<cam uuid>';
```

The capture job reads the column on every run; no restart is needed. The timelapse
renderer (section 8) reads it too, and the clip view hides a switched-off cam's clips
at once; delete its objects from bucket `cam-timelapses` and its `cam_timelapses` rows by
hand the same way as the frames above.

## 8. Timelapse clips (P8 block 2, from 2026-10-20)

A clip is made only of frames this archive already holds, so **clips inherit
`archive_allowed`**: no clip is ever rendered for a cam outside section 1, and the public
read view `cam_timelapse_current` (migration 031) joins through `archive_allowed and
is_active and not auto_disabled` exactly like `cam_still_timeline`. Flipping a cam off
hides its clips from the site, the API and the MCP tool immediately.

| | |
| --- | --- |
| Renderer | `scripts/cam-timelapse.ts` on the Mac mini, `com.peakcam.cam-timelapse`, every 6 h (`StartInterval` 21600). ffmpeg (libx264). |
| 24 h clip | Every archived frame of the last 24 h (at least `MIN_FRAMES_24H` = 12, at most `MAX_FRAMES` = 240, subsampled evenly beyond that), 7 fps, H.264 yuv420p, 720p max, **at most 3 MB** (`encodeAttempt` ladder: crf 26 → 30 → 34 → 480p), faststart, no audio. One object per cam, `{resortSlug}/{camId}/24h.mp4`, replaced in place every run; its poster `24h.jpg` is the last frame. A cam whose newest frame is older than its last render is skipped. |
| Storm reel | Rendered while the resort's measured new snow is at or past `STORM_TRIGGER_IN` = 8 in (`POWDER_DAY_IN`, the alert threshold: `latest_snow_reports.new_snow_24h` or the newest `snowpack_daily.new_snow_in`). Window: from the first frame after the last dry day (a day under `DRY_DAY_MAX_IN` = 1 in, walking back over `snowpack_daily`) to now, capped at 72 h. One row per (cam, `storm_date`), re-rendered while the storm goes on, `storm-YYYY-MM-DD.mp4` + `.jpg`. |
| Retention | 24 h clips never accumulate (replaced). Storm clips: 365 days (`STORM_RETENTION_DAYS`), pruned by the renderer, object first, then row. |
| Rows | `cam_timelapses` (025) + `poster_url`, `starts_at`, `ends_at`, `bytes` (031). Public read through `cam_timelapse_current`. |
| Where it shows | `/resorts/{slug}/webcams` "Last 24 hours" strip (poster + play; the MP4 is requested only on press, `<video preload="none">`) and "Last storm on tape" tile; the resort overview's "Last 24 h on tape" tile; `GET /api/v1/resorts/{slug}/timelapses` and `Cam.timelapses` on `/cams`; MCP `get_timelapses`; the markdown alternates list clip URLs under each cam. Links only, never inline media. |
| Frame cache | The renderer keeps each downloaded frame once under `~/.cache/peakcam/cam-timelapse/frames/` on the mini (pruned past 80 h), so a frame costs one storage egress in its life rather than one per render. |

### Storage estimate (clips)

| | |
| --- | --- |
| 24 h clips, 374 archive-allowed cams | about 1 MB each at crf 26 (hard cap 3 MB): about 0.4 GB held, at most 1.1 GB; rewritten 4 × a day, about 1.5 to 4.5 GB written a day (not retained) |
| Posters | about 80 KB × 374, negligible |
| Storm reels | at most 3 MB per cam per storm day; 30 storm days across 374 cams is at most 34 GB a season, about 10 GB in practice; kept a year |
| Frame egress for rendering | with the cache, each frame once: about 374 × 96 × 35 KB ≈ 1.3 GB a day (≈ 40 GB a month) |
| Steady state | stills (about 6 GB, section 4) + clips (about 1 GB rolling + up to 34 GB of storm reels a year) stays inside the Pro plan's 100 GB |

## 9. Media worker and private clip rollout (migration 042)

Pause both jobs while upgrading. Use an unprivileged account with a local Docker
daemon. Build from an empty context to keep the checkout and credentials out of
the image. Review the base and package versions, then pin the resulting image ID.

```sh
docker build --iidfile /tmp/peakcam-media-id - < scripts/media.Dockerfile
export PEAKCAM_MEDIA_IMAGE="$(cat /tmp/peakcam-media-id)"
node --import tsx --test scripts/media-sandbox.test.ts
```

Persist that exact ID in the worker's environment or private local env file.
Rebuild and retest when updating packages. Docker needs access to the OS temp
directory. Only the local input and one output file are mounted per invocation,
with the input read-only. The worker refuses to fall back to host FFmpeg.
The decoder has no network, a 512 MiB memory limit and a hard timeout.

Camera requests use validated public HTTPS addresses on fresh sockets. Only
snapshot requests can follow a single 301/302 between reviewed paths on exact
hosts (IPCamLive, Skaping, Ski Castle and Webcam.io). See
`scripts/camera-media.ts`. The second request repeats DNS checks, shares the
original deadline and byte limit, and sends no player headers or cookies.
Two players can supply metadata in the Location header. Other redirects fail.

HLS capture accepts a master and one unencrypted media playlist. The worker
downloads one MPEG-TS segment (only the first 4 MiB for Bryce), or one matched
Ski Cooper init/fragment pair in the same camera directory and session. The
decoder gets one local file. Encryption, byte-range manifests, other fragmented
MP4 sources, oversized responses and unrecognized DOT paths leave gaps.
WetMet's shared placeholder video is never a camera frame. Only the reviewed
camera thumbnail can be used in its place.

For a targeted check, pass `--dry-run --only slug,cam-id --force-latest` to
the capture script. A scoped run skips the global archive prune. Review the
capture log, including dark frames and rejected sources, before a refresh.

1. Deploy the dynamic media route with the existing server-only service key and
   public Supabase configuration. Keep the renderer paused.
2. Apply migration 042 after 031. It restricts table reads, makes the bucket
   private and updates existing URLs. Do not rerun 031, which reopens the bucket.
3. Clear cached old public clip and poster URLs at the storage CDN and refresh
   cached site pages. Confirm anonymous storage reads fail, a permitted clip
   returns a byte range through the new route, and a disabled fixture returns
   404 through the same route. Previously downloaded copies cannot be revoked.
4. Resume jobs. Complete takedowns by deleting the private clip and poster objects
   and rows along with the archived frames under section 6. Check again after
   any in-progress jobs finish. New requests to the route recheck rights even
   when an old page still displays the link.

The capture job accepts exact HTTPS origins from `lib/cam-frame-origins.json`
and `scripts/data/camera-previews/media-origins.json`. Shared cloud storage
and Caltrans have additional path restrictions in `approvedMedia`. Before
onboarding a new provider, review its feed, poster and segment origins individually.
A provider changing CDN hosts can stop captures until review. Keep DNS checks
in place even for listed origins. Camera diagnostics require a Muse CLI supporting
`--disable-shell` and `--no-foreign-personal-context`.
