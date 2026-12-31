// ─────────────────────────────────────────────────────────────
// llms-full.txt — the long-form agent guide (https://llmstxt.org).
//
// Built from the same sources as the surfaces it describes: the REST routes
// below, the answer endpoint's intent tuple and suggestions, the header set
// and attribution line from headers.ts, and the rate-limit truth as
// docs/runbook.md records it. Pure, so the route is static and the test can
// diff it. The MCP server sections left with the server on 2026-11-21.
// ─────────────────────────────────────────────────────────────

import { SITE_URL } from "@/lib/site";
import { ASK_SUGGESTIONS } from "@/lib/ask/answer";
import { ASK_INTENTS } from "@/lib/ask/intents";
import { RATING_THRESHOLDS } from "@/lib/conditions-engine";
import { PCT_OF_NORMAL_MAX, PCT_OF_NORMAL_MIN, PCT_OF_NORMAL_MIN_SWE_IN } from "@/lib/resort-copy";
import { PUBLIC_API_ATTRIBUTION, PUBLIC_API_LICENSE_URL, PUBLIC_API_REVALIDATE_SECONDS } from "./headers";
import { SCHEMAS_PATH } from "./json-schemas";
import { deprecationPolicyText } from "./openapi";
import { SOURCE_KIND_PLACES_TEXT } from "./schema";

/** docs/runbook.md "Public API": the live limit and what exceeding it looks like. */
export const RATE_LIMIT_TEXT =
  "60 requests per minute per IP on /api/v1/*, enforced at the Vercel edge (cache hits count). " +
  "The 61st request inside a minute gets a plain-text 403 `Forbidden` with `x-vercel-mitigated: deny` and no Retry-After; the window resets within about a minute. " +
  "There is no 429 and no key that raises the limit. Use POST /api/v1/batch (up to 10 reads for one request) and respect Cache-Control.";

interface RestDoc {
  method: "GET" | "POST";
  path: string;
  summary: string;
  example: string;
  schema: string;
}

function restDocs(baseUrl: string): RestDoc[] {
  const api = `${baseUrl}/api/v1`;
  return [
    { method: "GET", path: "/api/v1/resorts", summary: "Every active resort as a light row: base depth and new snow, source, today's Snow Score (`score`) with `headline` saying which rating leads, the conditions rating (`rating`: today's snow report alone), season status (`seasonStatus`: has the season started) with today's `operatingStatus` beside it, cam counts.", example: `curl -s ${api}/resorts | jq '.resorts[:3]'`, schema: "resort-list" },
    { method: "GET", path: "/api/v1/resorts/search-index", summary: "Slug, name, aliases, state, country, lat/lon and page URL per resort, for client-side name matching. Cached a day.", example: `curl -s ${api}/resorts/search-index | jq '.resorts[] | select(.aliases | length > 0) | {slug, aliases}' | head -40`, schema: "search-index" },
    { method: "GET", path: "/api/v1/resorts/{slug}", summary: "One resort: location, latest snow report with per-field source and time, season (`status` for whether the season has started, `operatingStatus` for today, `statusBasis` for what that rests on), cams.", example: `curl -s ${api}/resorts/alta | jq '{name, snow: .snow.newSnow24h, season: .season.status, today: .season.operatingStatus, basis: .season.statusBasis}'`, schema: "resort" },
    { method: "GET", path: "/api/v1/resorts/{slug}/cams", summary: "The resort's cams with health, still URLs and their rendered timelapse clips (`timelapses`, when the clip table is served). Links only.", example: `curl -s ${api}/resorts/breckenridge/cams | jq '.cams[] | {name, live, stillUrl}'`, schema: "cams" },
    { method: "GET", path: "/api/v1/resorts/{slug}/conditions", summary: "Conditions contract v2: every field as {value, source, observedAt, confidence, freshness: {tier, ageHours}}, a derived status (OPEN, CLOSED_TODAY, PRE_SEASON, OFF_SEASON, UNKNOWN; never defaults to open), recommendableToday with reasons (a gate on the status, a current base depth and the conditions rating; it never reads the Snow Score, which the top-level `headline` carries), lifts open from the operator feed, depthDisagreement when station and operator differ by more than 30 %, and a dated sentence to quote.", example: `curl -s ${api}/resorts/alta/conditions | jq '{status: .data.status, lifts: [.data.liftsOpen.value, .data.liftsTotal.value], base: .data.baseDepthIn, verdict: .data.recommendableToday, reasons: .data.reasons, sentence}'`, schema: "resort-conditions-v1" },
    { method: "GET", path: "/api/v1/resorts/{slug}/timelapses", summary: "Rendered timelapse clips per cam: the rolling 24 h MP4 (7 fps, 720p max, at most 3 MB, replaced every 6 h) with its poster, plus storm reels (one per storm day, kept a year). Links only; `available: false` until the clip table is served.", example: `curl -s ${api}/resorts/alta/timelapses | jq '{clipCount, lastStorm: .lastStorm.stormDate, cams: [.cams[] | {camName, clip: .current.url, poster: .current.posterUrl, storms: [.storms[].stormDate]}]}'`, schema: "timelapses" },
    { method: "GET", path: "/api/v1/resorts/{slug}/forecast?point=summit|base", summary: "Blended 14-day snow forecast: per-day median across up to nine weather models with the 25th/75th band and model count, a summary (next 48 h, 7/14-day totals, peak), and every model run in provider units. Weather data by Open-Meteo.com (CC BY 4.0).", example: `curl -s ${api}/resorts/alta/forecast | jq '{models: .summary.modelCount, next7: .summary.total7dIn, days: [.daily[] | {date, in: .snowfallIn, lo: .snowfallLoIn, hi: .snowfallHiIn, n: .modelCount}]}'`, schema: "forecast" },
    { method: "GET", path: "/api/v1/resorts/{slug}/forecast-accuracy", summary: "Per-model verification over 90 days against measured snow: day-1/3/7 MAE (cm), bias ratio, samples, rank, with truthBasis and measuredDays. Empty models until the scorer has measured days.", example: `curl -s ${api}/resorts/alta/forecast-accuracy | jq '{truthBasis, measuredDays, best: .bestModel, models: [.models[] | {model, rank, day1Mae, biasRatio}]}'`, schema: "forecast-accuracy" },
    { method: "GET", path: "/api/v1/resorts/{slug}/score-components", summary: "Today's 0–100 Snow Score with its five components (depth vs normal 30, new snow 7 d 25, forecast 7 d 20, snow quality 15, operating status 10; each with points, max, a quotable basis and its source), `cap` when a base under 12 in held the score at 54, the four-tier rating (great ≥ 75, good ≥ 55, fair ≥ 35), a dated tagline and the 30-day history. `scoredBy` is always `algorithmic`.", example: `curl -s ${api}/resorts/alta/score-components | jq '{score: .today.score, rating: .today.rating, tagline: .today.tagline, parts: [.today.components | to_entries[] | {k: .key, pts: .value.points, max: .value.max, basis: .value.basis}], history: [.history[] | .score]}'`, schema: "score-components" },
    { method: "GET", path: "/api/v1/snow-report?sort=name|score|newSnow24h|baseDepth&state=", summary: "The snow-report table: every resort as a light row with its Snow Score; `sort=score` ranks by score (unscored last) and the dated sentence names the top three among the rows kept.", example: `curl -s '${api}/snow-report?sort=score&state=UT' | jq '{sentence, rows: [.resorts[:5][] | {name, score: .score.score, rating: .score.rating, in24: .snow.newSnow24h}]}'`, schema: "snow-report" },
    { method: "GET", path: "/api/v1/powder?window=24h|48h&state=&minInches=&source=snotel&limit=", summary: "Resorts ranked by new snow; `source=snotel` keeps measured reports only.", example: `curl -s '${api}/powder?window=24h&state=CO&source=snotel&limit=5' | jq '.results[] | {rank, name, in24: .newSnow24h.value}'`, schema: "powder" },
    { method: "GET", path: "/api/v1/status", summary: "Service status from the data: snow-report freshness, cam health and cam-still archive freshness, with thresholds. 200 even when degraded; read `status`.", example: `curl -s ${api}/status | jq '{status, age: .checks.snowReports.ageHours, cams: .checks.cams.liveRatio, stills: .checks.camStills.ageHours}'`, schema: "status" },
    { method: "GET", path: "/api/v1/resorts/{slug}/history", summary: "The season's cumulative measured snowfall curve by day against the station's 30-winter normal band (mean, p25, p75, recent-decade mean), plus ten past seasons with totals, powder days, biggest storm, deepest base, weekly cumulative totals and ENSO phase.", example: `curl -s ${api}/resorts/breckenridge/history | jq '{season: .season.label, asOf, days: (.curve.points|length), past: [.pastSeasons[] | {s: .season.label, totalIn, powderDays}]}'`, schema: "resort-history" },
    { method: "GET", path: "/api/v1/resorts/{slug}/season-stats", summary: "Season-to-date snowfall, days measured, snow and powder days, base, percent of normal on the 30-winter and recent-decade baselines (with a note when they disagree), the same day last year, a 7-day trend and a dated sentence.", example: `curl -s ${api}/resorts/breckenridge/season-stats | jq '{sentence, seasonToDateIn, powderDays, pct: .percentOfNormal.thirtyYear, lastYear: .lastYear.seasonToDateIn}'`, schema: "season-stats" },
    { method: "GET", path: "/api/v1/resorts/{slug}/monthly", summary: "Monthly climatology at the station: average snowfall, snow days, depth and biggest storm per month, 30-winter and recent-decade; `available: false` without a station normal.", example: `curl -s ${api}/resorts/alta/monthly | jq '.months[] | {label, avg: .thirtyYear.avgSnowfallIn, recent: .recentDecade.avgSnowfallIn}'`, schema: "monthly-climatology" },
    { method: "GET", path: "/api/v1/leaderboards/{kind}?state=&source=snotel&limit=", summary: "One of four boards: best-powder-this-week, season-powder-days, deepest-base, season-snowfall. Dated sentence, rule in words, ranked rows with source and station.", example: `curl -s '${api}/leaderboards/season-snowfall?state=CO&limit=5' | jq '{sentence, rows: [.results[] | {rank, name, value}]}'`, schema: "leaderboard" },
    { method: "GET", path: "/api/v1/ask?q=", summary: "Deterministic answer endpoint: resort + intent from the wording, one tool call, a dated sentence, citations. `answerable: false` instead of a guess.", example: `curl -s '${api}/ask?q=is+alta+open' | jq '{answerable, intent, tool, sentence, citations}'`, schema: "ask" },
    { method: "POST", path: "/api/v1/ask", summary: "The same with a JSON body `{\"query\": \"...\"}`.", example: `curl -s ${api}/ask -H 'content-type: application/json' -d '{"query":"where did it snow most in Utah"}' | jq .sentence`, schema: "ask" },
    { method: "POST", path: "/api/v1/batch", summary: "Up to 10 GET /api/v1 paths in one request, answered in order with each route's status and body. One request against the rate limit.", example: `curl -s ${api}/batch -H 'content-type: application/json' -d '{"requests":[{"path":"/api/v1/resorts/alta"},{"path":"/api/v1/resorts/vail/cams"},{"path":"/api/v1/powder?state=UT&limit=3"}]}' | jq '.results[] | {path, status}'`, schema: "batch" },
    { method: "GET", path: "/ask?query=", summary: "NLWeb-compatible form of the answer endpoint (`query_id`, `results[]` with `schema_object`; full answer under `peakcam`). Each result's `score` there is NLWeb's match rank (100 or 90), not a Snow Score. GET or POST.", example: `curl -s '${baseUrl}/ask?query=compare+vail+and+keystone' | jq '.results[0].description'`, schema: "ask" },
  ];
}

export function buildLlmsFull(baseUrl: string = SITE_URL): string {
  const rest = restDocs(baseUrl);
  const lines: string[] = [
    "# PeakCam — full guide for agents",
    "",
    `> Ski-resort snow reports, SNOTEL measurements, webcams, forecasts, season dates and powder rankings for about 300 resorts in the US, Canada, Chile and Argentina, as a REST API, an answer endpoint and markdown pages. Everything here is read-only, anonymous and free. Short form: ${baseUrl}/llms.txt.`,
    "",
    "## What the data is",
    "",
    "- Every snow number carries a `source` and a `measuredAt`. `snotel` means measured at a USDA NRCS SNOTEL/SCAN station near the resort, quality-controlled by PeakCam and synced every 6 hours; the station sits at one elevation (`station.elevationFt`), not the summit. `open_meteo` means a weather-model estimate for resorts with no station (most of Canada, the East and the Andes). Say which it is when you quote a number.",
    "- Each snow number has two times. `observedAt` is the reading: for `snotel` the day of the NRCS daily value the report was built from, stamped at the end of that UTC day (SNOTEL publishes one value a day); it is null for model estimates and when the day is not known. `fetchedAt` is when PeakCam last read the source; `measuredAt` and `snow.reportedAt` are older names for that same instant. Quote `observedAt` as the reading day and never present `fetchedAt` or `measuredAt` as a measurement time.",
    "- Read `sourceKind` to tell what a number rests on: `station` = measured by an instrument (say measured, and that the station sits at one elevation), `model` = a weather-model estimate (say estimate), `operator` = published by the resort, `derived` = computed by PeakCam, `profile` = a static catalogue fact. `source` still names the feed, and the feed words differ by object: the snow report says `snotel` or `open_meteo`, a Snow Score component and a conditions field say `snotel` or `model`. " + SOURCE_KIND_PLACES_TEXT,
    "- Modeled (`open_meteo`) base-depth zeros are suppressed as `null` across every status (open, closed, pre-season, off-season, unknown); legitimate station zeros (`0`) are preserved. A fresh dated operator base-depth range is served separately as `snow.officialDepth` (`minIn`, `maxIn` in inches, `observedAt`, `label`, `url`, or `null`) on `/api/v1/resorts/{slug}`, `/api/v1/resorts` and `/api/v1/snow-report`. It never overwrites telemetry `baseDepth`, its timestamps, ratings, or Snow Scores.",
    "- Forecasts blend up to nine weather models (ECMWF IFS, GFS, GEM, ICON, JMA, Météo-France, and UKMO, plus NBM and HRRR for US points). They are fetched from Open-Meteo every 8 hours at the summit and base. Each day reports the median snowfall, a 25th to 75th percentile band, and `modelCount`. Fewer models reach the far days, so say so when you quote day 10. US resorts also get the National Weather Service narrative with its snow amounts replaced by the blend. Each model and the blend is graded against measured SNOTEL snow over 90 days (`/api/v1/resorts/{slug}/forecast-accuracy`). Quote `truthBasis` and `measuredDays` with any accuracy claim. Weather data by Open-Meteo.com (CC BY 4.0).",
    "- Webcams are returned as links (PeakCam page, operator stream, still URL with its capture time). Never describe a frame you have not fetched. Archived stills exist only for cams whose operator allows it.",
    "- Season status (`season.status`, `seasonStatus` on list rows) is read off the same derivation as the conditions status, from `resort_openings` and the operator's lift feed: `open` once a resort-confirmed date has passed, the lift feed has shown a sustained lift day this season, today's lift feed shows lifts running, or the only date on file is a published closing date still ahead (the Southern-hemisphere rows); `closed` before a confirmed date or after a closing date; `unknown` when PeakCam has only a projection (ahead or passed) or nothing on file. `season.statusBasis` says which, and `season.operatingStatus` says whether the resort is running today. Never report a resort as open on any other basis.",
    "- The conditions contract (`/api/v1/resorts/{slug}/conditions`) wraps every field as `{value, source, observedAt, confidence, freshness: {tier, ageHours}}`. Sources: `snotel`, `station:<network>`, `operator` (the resort's own lift feed or confirmed date), `model`, `profile` (static catalogue fact), `derived`, `none`. Tiers: `live` (≤ 3 h, hourly source), `recent` (≤ 30 h), `estimated` (model), `stale` (> 30 h), `unknown`. `data.status` is OPEN only on a fresh operator feed, a confirmed opening date that has passed, a lift-feed opening recorded earlier this season or a published closing date still ahead where no opening date is on file; otherwise CLOSED_TODAY, PRE_SEASON, OFF_SEASON or UNKNOWN, with `reasons`. When `depthDisagreement` is set, quote the measured base and name the operator's figure as theirs.",
    "- In the conditions contract the snow-report fields (`baseDepthIn`, `newSnow24hIn`, `newSnow48hIn`, `sweIn`, `percentOfNormal`, `snowQuality`) carry PeakCam's last read of the source as `observedAt`, so their tier and `ageHours` say how recently the value was checked. The station reading's own day is `meta.snowReport.observedAt` (null for a model estimate); `meta.snowReport.fetchedAt` is the last read. Say \"checked N hours ago\", not \"measured N hours ago\".",
    `- Percent of normal (\`snow.pctOfNormal\`) is SWE against the station's 1991–2020 median for the day of the water year, published only inside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX} % and at ${PCT_OF_NORMAL_MIN_SWE_IN} in of SWE or more. It is null when there is no station, the station reports no SWE or has no median for the date, SWE is under ${PCT_OF_NORMAL_MIN_SWE_IN} in, or the figure is outside ${PCT_OF_NORMAL_MIN}–${PCT_OF_NORMAL_MAX} %; \`snow.pctOfNormalStatus\` says which (\`no_station\`, \`no_swe\`, \`no_normal\`, \`withheld_low_swe\`, \`withheld_out_of_band\`). Give that reason when you report a missing figure.`,
    "- PeakCam's headline rating is the Snow Score. Lead with it (\"Snow Score 78 of 100 (great)\", with its date) and give the conditions rating only as a named second fact (\"Conditions today: fair\", from today's snow report). `headline` on every resort row, on the resort document and at the top level of the conditions document says which system leads: `snow_score`, or `conditions` only when the resort has no Snow Score from the last 3 days that was scored with a snow report. It repeats values already in `score` and `rating` and adds no measurement. During a resort's local warm half of the year the site shows an off-season chip in its place; the API keeps the computed value. `recommendableToday` in the conditions document is a third thing: a gate on the status, a current base depth and the conditions rating that never reads the score, so quote its `reasons` and never present it as the Snow Score's verdict." + ` In prose: ${baseUrl}/methodology#headline.`,
    "- The Snow Score (`score` on every resort row, `/api/v1/resorts/{slug}/score-components`) is a 0–100 number, one per resort per day, computed at about 07:45 and 19:45 US Central time (the evening run replaces the morning's; the snow report underneath is re-read four or five times a day, so new snow can show in the conditions rating before it moves the score). It adds five weighted components: depth vs the station's normal (30), new snow over 7 days (25), the blended 7-day forecast (20), snow quality from freshness, temperature and the surface tags (15), and the operating status (10). A base under 12 in holds the score at 54 (the top of fair) at most, however much more the components add to; when that lowered the score, `cap` gives the limit, the uncapped sum and the reason and the `tagline` says it, otherwise `cap` is null. Every component carries its points, maximum, a one-line basis and its source; the four-tier `rating` (great ≥ 75, good ≥ 55, fair ≥ 35, else poor) uses the same words as the conditions rating. The two are separate systems and can disagree on the same day; when quoting, name the one you mean (\"Snow Score 78 of 100 (great)\", \"Conditions today: fair\"). `scoredBy` is always `algorithmic`: no editorial input. Quote the `tagline` with its date; rank with `/api/v1/snow-report?sort=score`.",
    `- \`snow.ratingBasis\` names the rule clause behind \`snow.rating\` (the four-tier conditions rating): \`base_no_normal\` means a base of ${RATING_THRESHOLDS.fair.minDepth} in or more rated fair with no percent of normal to check (no \`open_meteo\` report has one, and neither does a station with no SWE reading or no 1991–2020 median for the date); \`base_below_normal_line\` means a base that deep rated poor because the station is under ${RATING_THRESHOLDS.fair.pctOfNormal} % of normal; \`adjusted\` means the rating is not what the rule gives on the published numbers. The rule in words: ${baseUrl}/methodology#conditions.`,
    `- Methodology: ${baseUrl}/methodology. Freshness guarantees: ${baseUrl}/methodology#freshness.`,
    "",
    "## Attribution and terms",
    "",
    `- Attribution string (also in the \`X-Attribution\` header and every JSON body): \`${PUBLIC_API_ATTRIBUTION}\`.`,
    "- Cite the resort's `canonicalUrl` (its PeakCam page) whenever you quote a number. Label SNOTEL values as measured and model values as estimates. Cam frames are linked, not redistributed.",
    `- Terms: ${PUBLIC_API_LICENSE_URL}. Contact: hello@peakcam.io.`,
    "",
    "## Rate limit and caching",
    "",
    `- ${RATE_LIMIT_TEXT}`,
    `- JSON responses carry \`Cache-Control: public, s-maxage=${PUBLIC_API_REVALIDATE_SECONDS}, stale-while-revalidate=3600\`; the sync jobs write new reports every 6 hours, so polling faster than every 15 minutes buys nothing. The search index and the schema files are cached a day; /api/v1/status five minutes.`,
    "- CORS is open (`Access-Control-Allow-Origin: *`); `Link` carries `rel=\"author\"` and `rel=\"license\"`.",
    "",
    "## Versioning and deprecation",
    "",
    `- ${deprecationPolicyText(baseUrl)}`,
    "- Check for the `Deprecation` and `Sunset` headers on the operations you call; while neither is present the operation is current. The OpenAPI document carries the same commitment as `info.x-deprecation-policy`.",
    "- Added 2026-12-09 (API 1.2.0), nothing renamed or removed: `observedAt`, `fetchedAt` and `sourceKind` on every snow number and on the list rows; `sourceKind` on Snow Score components and leaderboard rows; `meta.snowReport` on the conditions document. `measuredAt` and `snow.reportedAt` keep their values and are documented as the time PeakCam last read the source.",
    "- Also added 2026-12-09: `season.operatingStatus`, `season.statusBasis`, `season.openedOn` and `season.projectionPassed` on the resort document, and `operatingStatus` beside `seasonStatus` on list rows. `season.status` keeps its three values and now follows the same derivation as the conditions status: a resort whose lift feed shows lifts running reads `open` even with no opening date on file (`statusBasis: operator_feed`), and that resort can read `unknown` again on a day its lifts do not run.",
    "- Also added 2026-12-09: `snow.ratingBasis` (which clause of the rating rule `snow.rating` rests on) and `snow.pctOfNormalStatus` (why `snow.pctOfNormal.value` is or is not there) on the resort document's `snow` object. Neither changes a rating; both are described under \"What the data is\" above.",
    "- Added 2026-12-14 (API 1.3.0), nothing renamed or removed: `headline` (`system`, `rating`, `score`, `date`) on every resort row, on the resort document and at the top level of the conditions document, naming the rating peakcam.io leads with. `rating`, `snow.rating`, `score` and `recommendableToday` keep their values and meaning; their descriptions now say which one leads.",
    "- Also added 2026-12-14 (API 1.4.0), nothing renamed or removed: `cap` (`max`, `uncapped`, `reason`, or null) on a resort's Snow Score. It comes with a formula change, `score-v2`: a base under 12 in holds the score at 54 (the top of fair) at most. The formula changes no other score. Until the stored days are re-scored, earlier days in `history` can still carry the `score-v1` number; a re-scored day reads that day's last snow report and forecast, so it can also shift slightly.",
    "- Additive field (nothing renamed or removed): `snow.officialDepth` (`minIn`, `maxIn`, `observedAt`, `label`, `url`, or null) on `/api/v1/resorts/{slug}`, `/api/v1/resorts` and `/api/v1/snow-report`, carrying a fresh dated official operator depth range separately from telemetry `baseDepth`.",
    "- Added 2026-12-15 (API 1.5.0), nothing renamed or removed: `season.statusBasis` can read `verified_open` (the season started on the day public skiing was verified by the lift feed or a day-of check; the day is in `openedOn`), and `season.openingUnverified` is `true` when a confirmed opening date has passed without public skiing being verified, with `season.status` then `unknown`. Once verification is on file, a projected or confirmed date alone never reads `open`; lifts that run before a confirmed public opening date (a passholder or early-access day) read `PRE_SEASON`. When only a later day was verified and the first day of the season is not known, `season.openedOn` is null and `season.openedBy` carries that day (open since at least).",
    "",
    "## REST API (`/api/v1`)",
    "",
    `OpenAPI 3.1: ${baseUrl}/api/v1/openapi.json. Standalone JSON Schemas: ${baseUrl}${SCHEMAS_PATH} (one file per shape, e.g. \`resort.json\`, \`cams.json\`, \`powder.json\`, \`status.json\`, \`ask.json\`). API catalog (RFC 9727): ${baseUrl}/.well-known/api-catalog.`,
    "",
    ...rest.flatMap((r) => [
      `### ${r.method} ${r.path}`,
      "",
      `${r.summary} Schema: \`${SCHEMAS_PATH}/${r.schema}.json\`.`,
      "",
      "```bash",
      r.example,
      "```",
      "",
    ]),
    "## Answer endpoint rules",
    "",
    "- `/api/v1/ask` and `/ask` are deterministic: a resort is resolved from its name, slug or nickname (one typo of slack), an intent from keywords (snow, open/closed, forecast, cams, cam timeline, history, compare, where did it snow, percent of normal, profile, regions, alerts), and exactly one internal reader runs. No language model.",
    `- \`intent\` is one of ${ASK_INTENTS.map((i) => `\`${i}\``).join(", ")}. \`tool\` names the reader that ran (for example \`get_resort_conditions\`, \`find_powder\`, \`compare_resorts\`) and \`data\` is its document, in the same shapes as the REST routes above; the readers are not callable on their own.`,
    `- Questions it answers, as examples: ${ASK_SUGGESTIONS.map((q) => `"${q}"`).join(" ")}`,
    "- When nothing matches, the answer is `answerable: false` with `suggestions`. Relay that; do not substitute a similarly named resort.",
    "- `sentence` is quotable as is: it is dated in Mountain time with the report's own timestamp and names the source. A single-resort snow answer and a comparison also name the PeakCam Snow Score where one leads, dated by its own day. `citations[0]` is the page to link.",
    "",
    "## Markdown, feeds and other alternates",
    "",
    `- Markdown: ${baseUrl}/index.md (every resort) and ${baseUrl}/resorts/{slug}/index.md (one resort; the headline rating is the first line under the title); each HTML page advertises its alternate in a \`Link\` header.`,
    `- Atom per resort: ${baseUrl}/resorts/{slug}/powder.xml. Subscriber Atom and iCal, e-mail and signed webhooks (Standard Webhooks): ${baseUrl}/alerts/manage; asking the answer endpoint "how do powder alerts work" explains them without writing anything.`,
    `- Custom GPT instructions: ${baseUrl}/gpt-instructions.md (import ${baseUrl}/api/v1/openapi.json as the Action).`,
    `- robots.txt carries \`Content-Signal: search=yes, ai-input=yes, ai-train=yes\`.`,
    "",
    "## What PeakCam does not have (do not invent)",
    "",
    "- Lifts open come from the operator's own status page via Liftie for about 90 resorts (`data.liftsOpen.source` = `operator`); where the field's source is `none`, PeakCam has no lift feed for that resort. Say so rather than estimating. Trails open and surface arrive only with a feed that carries them.",
    "- Season history is PeakCam's own daily station record (ten seasons, from the backfill) and daily new snow is the positive change in station depth, a measured floor: do not present a season total as the resort's marketing snowfall figure. Resorts without a station have model-estimated daily values and no normal band or monthly climatology.",
    "- Resorts outside the catalogue: `/api/v1/resorts/search-index` is the authority on what is tracked.",
    "",
  ];
  return `${lines.join("\n")}\n`;
}
