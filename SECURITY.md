# PeakCam Security and Data Integrity

Daybreak reviews of PeakCam include the camera, weather, snow and forecast pipelines alongside the rest of the application.

## Trust Boundaries

PeakCam serves public data through `app/api/v1/` and `app/api/cams/[id]/status/route.ts`. Camera reports enter through `app/api/cam-reports/submit/route.ts`. A public report must never authorize a change to a camera source.

Scheduled capture and sync jobs write to the database. Their credentials must stay out of client bundles, logs, redirects and third-party media requests. Treat provider responses, agency feeds, resort reports and downloaded media as untrusted input.

## Cameras

- Label refreshing images and archives separately from live video players.
- Leave capture timestamps unknown for provider-hosted images in `lib/cam-preview.ts`, recording them solely for PeakCam-saved stills.
- Treat passing checks in `lib/cam-health.ts` as the last probe result, clearing live labels after failed still loads as newer evidence.
- Retain prior valid stills after blank, dark, or failed captures in `scripts/cam-capture-stills.ts`, bounding archive retention.
- Check public HTTPS destinations, DNS, TLS and each redirect in `lib/public-https.ts` and `scripts/camera-media.ts`. Keep credentials off redirects and constrain playlists in `lib/cam-status/brownrice.ts`.
- For rotating Big White images, require the reviewed camera, matching panel and fixed HTTPS host in `lib/big-white.mjs` and `app/cam-frames/big-white/[camera]/route.ts`. If the listing is unavailable, `scripts/cam-health-check.mjs` must leave the last probe and failure count unchanged.
- Cap response bytes, encodings, and timeouts, decoding media in the networkless sandbox in `scripts/media-sandbox.ts`.
- Restrict WetMet UID checks to the approved player and playlist origins. Bound response size and duration. Reject redirects and skip media segments. Only a playlist 404 or 410 establishes a missing stream. Preserve prior results on ambiguous responses.
- For Las Leñas, require both a reachable player and a frame decoded in the sandbox within the past two hours. Leave status unchanged when the frame time is absent, invalid, stale or in the future.

## Weather and Snow

- Check unit metadata, civil dates, local UTC offsets, and model horizons in `lib/open-meteo.ts` and `lib/forecast/open-meteo-models.ts`, separating model estimates from station readings.
- Check that local dates in `lib/resort-timezone.ts`, `lib/operator-day.ts` and `lib/forecast/score.ts` agree with the timestamps shown by `components/resort/SnowDepthDisplay.tsx` across time zone rule changes. Keep the original observation instant intact.
- Require contiguous hourly window coverage anchored on one unique current local hour before aggregating totals.
- Keep resort ranges, station observations and modeled depths distinct through storage, APIs and display. Preserve measured zeroes and zero snowfall. Withhold nonpositive modeled base depths.
- Apply the time checks in `lib/depth/public.ts` to the resort’s observation time. A later sync must never renew an old report. Reject readings over 36 hours old or more than 15 minutes ahead, malformed ranges and unsafe source links.
- Retain prior valid records after partial failures, keep error payloads out of caches and bound retries. Check that a fresh source cannot mask another stalled feed in `lib/public-api/status.ts`.
- Check the forecast issue time as well as the cache age in `lib/public-api/forecast-cache.ts`. A failed refresh must never extend an expired forecast.

## Reporting

Distinguish a provider outage from a defect in how PeakCam handles it. For reproducible problems, identify the affected path, source and user-visible impact, including stale data presented as current, false live labels, silent data loss and failures that spread across resorts. Account for risks to credentials and the systems processing external data.
