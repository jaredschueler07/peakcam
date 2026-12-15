# Function-invocation spikes: crawler ISR sweeps

Written Dec 15 2026 after the Vercel "Function Invocations" alerts of Dec 5, 8 and 11 (each ~380/h → 2.0–2.5k/h, alert time 04:05 UTC).

## What the evidence shows

**Confirmed** (Supabase edge logs, requests from Vercel function IPs; Vercel deploy list; repo):

- Each spike is an ISR regeneration sweep of the resort page families (overview, snow-report, snow-forecast, history, webcams, drop-in) for all ~319 resorts, about 1,600 HTML pages in roughly 4–6 minutes.
- Resorts are touched in sitemap order (`/sitemaps/resorts-{cc}.xml`), so the caller walks the sitemap.
- The renders run in Vercel functions and are started by inbound requests. No PeakCam cron, launchd job, deploy or the alert trigger lines up: the only Vercel cron is `/api/alerts/trigger` at 13:00 UTC, no Mac Mini script calls a revalidation endpoint, there is no `revalidateTag`/`revalidatePath`, and main did not deploy between Nov 28 and Dec 14.
- Sweeps recur: 04:00 UTC on Dec 9, 11 (plus 05:00) and 14, and 23:00 UTC on Dec 9. Dec 8 logs had already expired. Dec 13 at 04:00 was ordinary.

| Hour (UTC) | Resort lookups from Vercel | Distinct resorts | All Supabase requests from Vercel |
|---|---|---|---|
| Dec 13 04:00 (ordinary) | 1,684 | 264 | 10,961 |
| Dec 9 04:00 | 4,275 | 320 | 25,597 |
| Dec 11 04:00 | 3,655 | 319 | 21,659 |
| Dec 14 04:00 | 4,017 | 319 | — |

- Outside sweeps the same thing happens more slowly all day: on Dec 13, 42,173 resort lookups across 230–305 distinct resorts every hour, which is about 20k HTML regenerations a day. Crawlers, not people, are nearly all of it (real US/CA visits are ~150–185 a day).
- Every resort page route except drop-in calls `getResortBySlug` from `generateMetadata` and again from the page, and each call is three PostgREST reads (resorts, latest_snow_reports, cams). On Dec 13 that was 42.6k / 42.8k / 42.4k reads.

**Hypotheses** (not provable with the data this review could read):

- The sweeping client is an external crawler on a roughly 2–3 day schedule (an SEO audit tool, a search bot or an AI crawler). Supabase only sees Vercel's IPs and a `node` user agent; Vercel request logs keep about a day and the firewall and Observability views were not readable, so its user agent is unknown.
- The few reads from "Vercel, Inc" addresses during the Dec 11 sweep are unexplained.

## Cost

Each sweep is ~2k invocations, under $0.01. Invocations were $0.19 of the cycle by Dec 12. The bigger lines are ISR writes, observability events, origin transfer and active CPU, which all scale with the all-day regeneration rate, not with the sweeps.

## What the fix changes

`getResortBySlug` is wrapped in React `cache()`, so one regeneration reads the resort once instead of twice. Freshness is unchanged (no `revalidate` window moves, every regeneration still reads the database) and alert delivery is untouched.

| Measured on | Before | After (estimate) |
|---|---|---|
| Ordinary day (Dec 13), resort lookup reads from Vercel | ~127.7k | ~64k |
| Dec 14 sweep, 04:00–04:06 UTC, resort lookup reads | 8,928 | ~4.5k |
| Function invocations per day / per sweep | ~38k / ~2k | unchanged |

Cutting invocations themselves needs fewer regenerations: longer `revalidate` on pages whose data changes slowly (history, snow-forecast), or on-demand revalidation from the sync jobs. Both trade freshness or need a new secret, so they are left as a decision.

## Next time it happens

The next sweep, if the ~3-day rhythm holds, is around 04:00 UTC Dec 17 (10 PM CT Dec 16).

1. Within a day, open the peakcam project's Logs in the Vercel dashboard, filter to 03:55–04:15 UTC and `/resorts/`, and note the user agent and IP of the requests. That is the piece this review could not see.
2. Export the hourly numbers with the query below (it ran through the Supabase logs API; the dashboard Logs Explorer may need small edits) for a window that includes a few ordinary days, save the rows as JSON and run:

   ```
   npx tsx scripts/diag-isr-sweep.ts hourly.json --catalog 319 --reads-per-render 1
   ```

   Use `--reads-per-render 2` for hours before this fix was deployed.

```sql
select toStartOfHour(timestamp) as t,
  uniqExact(extract(log_attributes['request.search'], 'slug=eq[.]([a-z0-9-]+)')) as slugs,
  countIf(log_attributes['request.path']='/rest/v1/resorts' and log_attributes['request.search'] like '%slug=eq.%') as slug_reads,
  count() as all_req
from logs
where source='edge_logs' and log_attributes['request.cf.asOrganization'] like 'Amazon%'
group by t order by t
```

3. If the user agent is a crawler you don't want, decide on a robots rule or a Vercel firewall rule for it. Neither is part of this change.
