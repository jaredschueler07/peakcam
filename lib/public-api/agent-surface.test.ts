import { test } from "node:test";
import assert from "node:assert/strict";
import type { Cam, ResortWithData, SnowReport } from "@/lib/types";
import type { PublicApiCatalog } from "./data";
import { buildStatus, STATUS_REPORT_MAX_AGE_HOURS, STATUS_STILL_MAX_AGE_HOURS } from "./status";
import { buildSearchIndex } from "./search-index";
import { matchBatchPath, parseBatchBody, BATCH_MAX_REQUESTS } from "./batch";
import { buildJsonSchemas, buildSchemaIndex, schemaFileStem, schemaUrl } from "./json-schemas";
import { buildLlmsFull, RATE_LIMIT_TEXT } from "./llms-full";
import { buildGptInstructions } from "./gpt-instructions";
import { HeadlineSystemSchema, MeasurementSourceSchema, PctOfNormalStatusSchema, RatingBasisSchema, ResortStatusSchema, ScoreSourceSchema, SearchIndexSchema, SOURCE_KIND_PLACES_TEXT, SourceKindSchema, StatusSchema, publicApiRegistry } from "./schema";
import { ASK_SUGGESTIONS } from "@/lib/ask/answer";
import { ASK_INTENTS } from "@/lib/ask/intents";
import { RATING_BASES, RATING_BASIS_COPY, RATING_RULE_SUMMARY } from "@/lib/conditions-engine";
import { SNOW_PCT_OF_NORMAL_STATUSES } from "@/lib/resort-copy";
import { buildOpenApiDocument, deprecationPolicyText } from "./openapi";
import { computeConditions } from "@/lib/conditions-engine";
import { serializeSnow } from "./serialize";

// P9 block 1: the pure builders behind /api/v1/status, /api/v1/resorts/
// search-index, /api/v1/batch, /.well-known/schemas, /llms-full.txt and
// /gpt-instructions.md. No env, no network.

const NOW = new Date("2026-12-20T18:00:00Z");

function report(over: Partial<SnowReport> = {}): SnowReport {
  return {
    id: "sr", resort_id: "r", base_depth: 40, new_snow_24h: 5, new_snow_48h: 9, trails_open: null, trails_total: null, lifts_open: null, lifts_total: null,
    conditions: null, source: "snotel", updated_at: "2026-12-20T12:00:00Z", swe_in: 9, pct_of_normal: 110, trend_7d: "rising", outlook: "stable", auto_cond_rating: "good", snowing_now: false,
    ...over,
  };
}

function cam(over: Partial<Cam> = {}): Cam {
  return {
    id: `cam-${Math.random().toString(36).slice(2, 8)}`, resort_id: "r", name: "Summit", elevation: null, embed_type: "image", embed_url: "https://cams.example.com/a.jpg", youtube_id: null,
    is_active: true, consecutive_failures: 0, auto_disabled: false, last_checked_at: "2026-12-20T11:00:00Z", created_at: "2026-01-01T00:00:00Z",
    ...over,
  };
}

function resort(slug: string, name: string, over: Partial<ResortWithData> = {}): ResortWithData {
  return {
    id: `id-${slug}`, name, slug, state: "CO", country: "US", region: "Colorado Rockies", lat: 39.5, lng: -106.1, website_url: null, cam_page_url: null, cond_rating: "good",
    snotel_station_id: "842:CO:SNTL", x_url: null, facebook_url: null, instagram_url: null, is_active: true, created_at: "2026-01-01T00:00:00Z", snow_report: report(), cams: [cam()],
    ...over,
  };
}

function catalog(
  resorts: ResortWithData[],
  now = NOW,
  newestCamStillAt: string | null = new Date(now.getTime() - 15 * 60_000).toISOString(),
): PublicApiCatalog {
  return { resorts, openings: new Map(), elevations: {}, stations: null, newestCamStillAt, now };
}

const HEALTHY = catalog([
  resort("breckenridge", "Breckenridge"),
  resort("alta", "Alta Ski Area", { state: "UT", cams: [cam(), cam({ consecutive_failures: 3 })] }),
  resort("ski-portillo", "Ski Portillo", { state: "Chile", country: "CL", snotel_station_id: null, snow_report: report({ source: "open_meteo" }), cams: [cam({ last_checked_at: null })] }),
  resort("big-sky", "Big Sky", { state: "MT", snow_report: null, cams: [] }),
]);

// ── status ───────────────────────────────────────────────────

test("status: ok when the newest report is fresh and most cams pass; cam ratio below 90 % degrades", () => {
  const allLive = catalog(HEALTHY.resorts.map((r) => ({ ...r, cams: r.cams.map((c) => cam({ id: c.id })) })));
  const fine = StatusSchema.parse(buildStatus(allLive));
  assert.equal(fine.status, "ok");
  assert.deepEqual(fine.issues, []);
  assert.equal(fine.checks.cams.liveRatio, 1);
  assert.equal(fine.checks.camStills.status, "ok");
  assert.equal(fine.checks.camStills.ageHours, 0.3);
  assert.equal(fine.thresholds.stillMaxAgeHours, STATUS_STILL_MAX_AGE_HOURS);

  const doc = StatusSchema.parse(buildStatus(HEALTHY));
  assert.equal(doc.checks.snowReports.status, "ok");
  assert.equal(doc.checks.snowReports.resorts, 4);
  assert.equal(doc.checks.snowReports.reporting, 3);
  assert.equal(doc.checks.snowReports.ageHours, 6);
  assert.deepEqual(doc.checks.snowReports.bySource, { snotel: 2, open_meteo: 1 });
  assert.equal(doc.checks.cams.total, 4);
  assert.equal(doc.checks.cams.live, 2);
  assert.equal(doc.checks.cams.down, 1);
  assert.equal(doc.checks.cams.unchecked, 1);
  assert.equal(doc.checks.cams.liveRatio, 0.667, "2 of 3 checked");
  assert.equal(doc.checks.cams.status, "degraded");
  assert.equal(doc.checks.camStills.status, "ok");
  assert.equal(doc.status, "degraded");
});

test("status: degraded when the newest report is older than the sync cadence allows", () => {
  const late = catalog(HEALTHY.resorts.map((r) => ({ ...r, cams: [cam()] })), new Date("2026-12-21T12:00:00Z"));
  const doc = buildStatus(late);
  assert.equal(doc.checks.cams.status, "ok");
  assert.equal(doc.checks.camStills.status, "ok");
  assert.equal(doc.checks.snowReports.status, "degraded");
  assert.equal(doc.checks.snowReports.ageHours, 24);
  assert.equal(doc.checks.snowReports.staleResorts, 0, "24 h is not yet over the 24 h stale line");
  assert.match(doc.issues[0], new RegExp(`${STATUS_REPORT_MAX_AGE_HOURS} h`));
  const empty = buildStatus(catalog([resort("x", "X", { snow_report: null, cams: [] })]));
  assert.equal(empty.status, "degraded");
  assert.match(empty.issues[0], /No resort has a snow report/);
});

test("status: degraded when cam stills are stale or missing", () => {
  const liveResorts = HEALTHY.resorts.map((r) => ({ ...r, cams: r.cams.map((c) => cam({ id: c.id })) }));
  const staleStillsAt = new Date(NOW.getTime() - 13.2 * 3_600_000).toISOString();
  const staleDoc = StatusSchema.parse(buildStatus(catalog(liveResorts, NOW, staleStillsAt)));
  assert.equal(staleDoc.status, "degraded");
  assert.equal(staleDoc.checks.snowReports.status, "ok");
  assert.equal(staleDoc.checks.cams.status, "ok");
  assert.equal(staleDoc.checks.camStills.status, "degraded");
  assert.equal(staleDoc.checks.camStills.newestCapturedAt, staleStillsAt);
  assert.equal(staleDoc.checks.camStills.ageHours, 13.2);
  assert.deepEqual(staleDoc.issues, ["The newest cam still is 13.2 h old; the capture job writes every 15 min."]);

  const missingDoc = StatusSchema.parse(buildStatus(catalog(liveResorts, NOW, null)));
  assert.equal(missingDoc.status, "degraded");
  assert.equal(missingDoc.checks.camStills.status, "degraded");
  assert.equal(missingDoc.checks.camStills.newestCapturedAt, null);
  assert.equal(missingDoc.checks.camStills.ageHours, null);
  assert.match(missingDoc.issues[0], /No cam still has been captured/);
});

test("status: degraded when one snow-report source stalls while another stays fresh", () => {
  const partialStale = catalog([
    resort("breckenridge", "Breckenridge", { snow_report: report({ source: "snotel", updated_at: "2026-12-19T18:00:00Z" }), cams: [cam()] }),
    resort("ski-portillo", "Ski Portillo", { state: "Chile", country: "CL", snotel_station_id: null, snow_report: report({ source: "open_meteo", updated_at: "2026-12-20T16:00:00Z" }), cams: [cam()] }),
  ]);
  const doc = StatusSchema.parse(buildStatus(partialStale));
  assert.equal(doc.status, "degraded");
  assert.equal(doc.checks.snowReports.status, "degraded");
  assert.equal(doc.checks.snowReports.ageHours, 2);
  assert.equal(doc.checks.snowReports.bySourceAgeHours?.snotel, 24);
  assert.equal(doc.checks.snowReports.bySourceAgeHours?.open_meteo, 2);
  assert.match(doc.issues[0], /newest snotel snow report is 24 h old/);

  const staleOpenMeteo = catalog([
    resort("breckenridge", "Breckenridge", { snow_report: report({ source: "snotel", updated_at: "2026-12-20T16:00:00Z" }), cams: [cam()] }),
    resort("ski-portillo", "Ski Portillo", { state: "Chile", country: "CL", snotel_station_id: null, snow_report: report({ source: "open_meteo", updated_at: "2026-12-19T18:00:00Z" }), cams: [cam()] }),
  ]);
  const openMeteoDoc = StatusSchema.parse(buildStatus(staleOpenMeteo));
  assert.equal(openMeteoDoc.status, "degraded");
  assert.equal(openMeteoDoc.checks.snowReports.status, "degraded");
  assert.match(openMeteoDoc.issues[0], /newest open_meteo snow report is 24 h old/);
});

test("status: stale legacy pipeline, manual, or resort rows do not degrade per-source freshness", () => {
  const withLegacyRows = catalog([
    resort("breckenridge", "Breckenridge", { snow_report: report({ source: "snotel", updated_at: "2026-12-20T16:00:00Z" }), cams: [cam()] }),
    resort("ski-portillo", "Ski Portillo", { state: "Chile", country: "CL", snotel_station_id: null, snow_report: report({ source: "open_meteo", updated_at: "2026-12-20T15:00:00Z" }), cams: [cam()] }),
    resort("legacy-pipeline", "Legacy Pipeline", { snow_report: report({ source: "pipeline", updated_at: "2026-01-01T00:00:00Z" }), cams: [cam()] }),
    resort("legacy-manual", "Legacy Manual", { snow_report: report({ source: "manual", updated_at: "2026-01-01T00:00:00Z" }), cams: [cam()] }),
    resort("legacy-resort", "Legacy Resort", { snow_report: report({ source: "resort", updated_at: "2026-01-01T00:00:00Z" }), cams: [cam()] }),
  ]);
  const doc = StatusSchema.parse(buildStatus(withLegacyRows));
  assert.equal(doc.status, "ok");
  assert.equal(doc.checks.snowReports.status, "ok");
  assert.deepEqual(doc.issues, []);
  assert.deepEqual(doc.checks.snowReports.bySource, { snotel: 1, open_meteo: 1, pipeline: 1, manual: 1, resort: 1 });
  assert.deepEqual(Object.keys(doc.checks.snowReports.bySourceNewestAt ?? {}), ["snotel", "open_meteo"]);
  assert.deepEqual(Object.keys(doc.checks.snowReports.bySourceAgeHours ?? {}), ["snotel", "open_meteo"]);
});

test("status: surfaces concurrent model stall, failing cams, and stale stills and recovers each independently", () => {
  const fixture = ({ modelStale = false, camFailed = false, stillStale = false } = {}) =>
    catalog(
      [
        resort("breckenridge", "Breckenridge", { cams: [cam(), cam(camFailed ? { consecutive_failures: 3, last_probe_ok: false } : {})] }),
        resort("ski-portillo", "Ski Portillo", {
          state: "Chile", country: "CL", snotel_station_id: null,
          snow_report: report({ source: "open_meteo", ...(modelStale ? { updated_at: "2026-12-19T12:00:00Z" } : {}) }),
          cams: [cam({ last_checked_at: null })],
        }),
      ],
      NOW,
      stillStale ? "2026-12-20T14:00:00Z" : undefined,
    );

  for (const modelStale of [true, false]) {
    for (const camFailed of [true, false]) {
      for (const stillStale of [true, false]) {
        const label = `modelStale=${modelStale} camFailed=${camFailed} stillStale=${stillStale}`;
        const doc = StatusSchema.parse(buildStatus(fixture({ modelStale, camFailed, stillStale })));
        const { snowReports, cams, camStills } = doc.checks;

        assert.equal(snowReports.status, modelStale ? "degraded" : "ok", `${label}: snowReports`);
        assert.equal(cams.status, camFailed ? "degraded" : "ok", `${label}: cams`);
        assert.equal(camStills.status, stillStale ? "degraded" : "ok", `${label}: camStills`);
        assert.equal(doc.status, modelStale || camFailed || stillStale ? "degraded" : "ok", `${label}: status`);

        assert.equal(cams.unchecked, 1, `${label}: cams.unchecked`);
        assert.equal(cams.liveRatio, camFailed ? 0.5 : 1, `${label}: cams.liveRatio`);
        assert.equal(snowReports.staleResorts, modelStale ? 1 : 0, `${label}: snowReports.staleResorts`);

        const issueCount = Number(modelStale) + Number(camFailed) + Number(stillStale);
        assert.equal(doc.issues.length, issueCount, `${label}: issues.length`);
        assert.equal(doc.issues.some((s) => /open[_ -]meteo/i.test(s)), modelStale, `${label}: model issue`);
        assert.equal(doc.issues.some((s) => /\bcams\b/i.test(s)), camFailed, `${label}: cams issue`);
        assert.equal(doc.issues.some((s) => /\bstills?\b/i.test(s)), stillStale, `${label}: stills issue`);
      }
    }
  }
});

// ── search index ─────────────────────────────────────────────

test("search index: alphabetical, with aliases, coordinates and canonical URLs", () => {
  const doc = SearchIndexSchema.parse(buildSearchIndex(HEALTHY));
  assert.deepEqual(doc.resorts.map((r) => r.slug), ["alta", "big-sky", "breckenridge", "ski-portillo"]);
  const alta = doc.resorts[0];
  assert.equal(alta.aliases.includes("alta"), false, "the slug itself is not published as an alias");
  assert.equal(alta.aliases.includes("alta ski area"), false, "nor is the full name");
  assert.equal(alta.canonicalUrl, "https://www.peakcam.io/resorts/alta");
  assert.equal(alta.lon, -106.1);
  assert.ok(doc.resorts[2].aliases.includes("breck"));
  assert.ok(doc.resorts[3].aliases.includes("portillo"));
});

// ── batch ────────────────────────────────────────────────────

test("batch: parses both body shapes, caps at ten, and refuses anything that is not a known GET route", () => {
  const ok = parseBatchBody({ requests: [{ path: "/api/v1/resorts/alta" }, { path: "/api/v1/powder?state=CO&limit=3" }, { path: "/api/v1/resorts/vail/cams" }, { path: "/api/v1/resorts/vail/timelapses" }, { path: "/api/v1/resorts/alta/conditions" }] });
  assert.ok(ok.ok);
  if (ok.ok) {
    assert.deepEqual(ok.paths.map((p) => p.route), ["resort", "powder", "cams", "timelapses", "conditions"]);
    assert.equal(ok.paths[4].slug, "alta");
    assert.equal(ok.paths[0].slug, "alta");
    assert.equal(ok.paths[2].slug, "vail");
  }
  const bare = parseBatchBody(["/api/v1/status", "/api/v1/resorts/search-index", "/api/v1/ask?q=is+alta+open", "/api/v1/resorts", "/api/v1/resorts/alta/score-components", "/api/v1/snow-report?sort=score&state=UT"]);
  assert.ok(bare.ok);
  if (bare.ok) {
    assert.deepEqual(bare.paths.map((p) => p.route), ["status", "searchIndex", "ask", "resorts", "scoreComponents", "snowReport"]);
    assert.equal(bare.paths[4].slug, "alta");
  }

  const tooMany = parseBatchBody(Array.from({ length: BATCH_MAX_REQUESTS + 1 }, () => "/api/v1/status"));
  assert.ok(!tooMany.ok && tooMany.error === "too_many_requests");
  for (const bad of ["/api/v1/openapi.json", "/api/mcp", "/api/alerts/trigger", "https://evil.example/api/v1/resorts", "/api/v1/resorts/../alerts", "/api/v1/batch", "/api/v1/resorts/Alta"]) {
    assert.equal(matchBatchPath(bad), null, bad);
    const r = parseBatchBody([bad]);
    assert.ok(!r.ok && r.error === "disallowed_path", bad);
  }
  assert.ok(!parseBatchBody({}).ok);
  assert.ok(!parseBatchBody({ requests: [] }).ok);
  assert.ok(!parseBatchBody({ requests: [{ nope: 1 }] }).ok);
});

// ── JSON schemas ─────────────────────────────────────────────

test("well-known schemas: every $ref points at a file the directory serves, with the documented stems", () => {
  const files = buildJsonSchemas();
  const index = buildSchemaIndex();
  assert.equal(index.count, Object.keys(files).length);
  for (const stem of ["resort", "cams", "powder", "status", "search-index", "ask", "batch", "resort-list", "measurement", "source-kind", "cam", "resort-conditions-v1", "conditions-contract", "condition-number-field", "score-components", "score-component-set", "snow-report", "resort-score", "score-light"]) {
    assert.ok(stem in files, `missing ${stem}.json`);
  }
  assert.equal(schemaFileStem("CamList"), "cams");
  assert.equal(schemaFileStem("TrendMeasurement"), "trend-measurement");
  assert.equal(schemaUrl("Resort"), "https://www.peakcam.io/.well-known/schemas/resort.json");
  const urls = new Set(index.schemas.map((s) => s.url));
  for (const [stem, schema] of Object.entries(files)) {
    assert.equal(schema.$id, `https://www.peakcam.io/.well-known/schemas/${stem}.json`);
    assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
    const refs = JSON.stringify(schema).match(/"\$ref":"([^"]+)"/g) ?? [];
    for (const r of refs) {
      const target = r.slice('"$ref":"'.length, -1);
      assert.ok(urls.has(target), `${stem}.json has a dangling $ref ${target}`);
    }
  }
});

// `rating` is the conditions rating and `score.rating` is the Snow Score's
// word: two systems, the same four values, and they disagree on purpose
// (87 of 318 resorts on 2026-12-09). Each description has to name the other
// so a client cannot read them as one field.
test("the conditions rating and the Snow Score's rating each say they are not the other", () => {
  const files = buildJsonSchemas();
  const ratingDescription = (stem: string): string => {
    const properties = files[stem].properties as Record<string, { description?: string }>;
    return properties.rating.description ?? "";
  };
  for (const stem of ["snow", "resort-light"]) {
    assert.match(ratingDescription(stem), /conditions rating/, `${stem}.json names its own system`);
    assert.match(ratingDescription(stem), /Snow Score's `score\.rating`/, `${stem}.json points at the score's rating`);
    assert.match(ratingDescription(stem), /may disagree/, `${stem}.json says the two can differ`);
  }
  for (const stem of ["resort-score", "score-light"]) {
    assert.match(ratingDescription(stem), /^The score's four-tier label/, `${stem}.json names its own system`);
    assert.match(ratingDescription(stem), /conditions (`rating`|rating)/, `${stem}.json points at the conditions rating`);
  }
  const llms = buildLlmsFull();
  assert.ok(llms.includes("The two are separate systems and can disagree on the same day; when quoting, name the one you mean"));
  // audit #10 added the season wording to the same summary; the rating is still named as the conditions rating.
  // The summary now names the Snow Score and `headline` first, and "headline snow numbers" (base depth and new
  // snow) is gone: once a field is called `headline` the old phrase read as a reference to it.
  assert.ok(llms.includes("base depth and new snow, source, today's Snow Score (`score`) with `headline` saying which rating leads, the conditions rating (`rating`: today's snow report alone), season status (`seasonStatus`: has the season started) with today's `operatingStatus` beside it, cam counts"));
});

// The Snow Score is the rating peakcam.io leads with and `headline` says so per resort. Every place a client
// reads a rating has to say which one leads, or the bare top-level `rating` reads as the verdict by position.
test("each rating says which one peakcam.io leads with, and points at `headline`", () => {
  const files = buildJsonSchemas() as Record<string, { properties: Record<string, { description?: string }> }>;
  const described = (stem: string, key: string): string => files[stem].properties[key].description ?? "";
  // The conditions rating, in both places it is published: not the headline.
  assert.match(described("snow", "rating"), /Not the rating peakcam\.io leads with: that is the Snow Score \(`score` on the resort document\), and `headline` says which of the two is in play\./);
  assert.match(described("snow", "rating"), /leads only for a resort with no usable score\.$/);
  assert.match(described("resort-light", "rating"), /today's snow report alone\./);
  assert.match(described("resort-light", "rating"), /Not the rating peakcam\.io leads with: read `headline`\.$/);
  // The Snow Score, in both places today's score is published: the headline.
  for (const stem of ["resort", "resort-light"]) {
    assert.match(described(stem, "score"), /The rating peakcam\.io leads with: `headline` repeats its number and word, or names the conditions rating as the fallback\.$/, `${stem}.json score`);
  }
  assert.match(described("resort-score", "rating"), /the word peakcam\.io leads with for the resort \(`headline`\)\.$/);
  // The history points share ScoreLight, so its `rating` makes no claim about leading.
  assert.doesNotMatch(described("score-light", "rating"), /headline|leads/);
  // The verdict names what it reads before the clause the audit pinned, and what it does not read.
  assert.match(described("conditions-contract", "recommendableToday"), /^A gate on the operating status and today's snow report that never reads the Snow Score, so it can be false on a day `headline` reads good or great: true only when /);

  // "Headline" means one thing in the published text: the old uses of the word are reworded.
  const openapi = buildOpenApiDocument() as unknown as { info: { description: string }; paths: Record<string, { get: { summary: string; description: string } }> };
  for (const [name, text] of Object.entries({ "openapi.json": JSON.stringify(openapi), "schemas": JSON.stringify(files), "llms-full.txt": buildLlmsFull() })) {
    assert.doesNotMatch(text, /[Hh]eadline (snow )?numbers/, `${name} still calls base depth and new snow "headline numbers"`);
  }
  assert.equal(openapi.paths["/resorts"].get.summary, "List every active resort with base depth, new snow and its Snow Score");
  assert.match(openapi.paths["/resorts"].get.description, /today's Snow Score \(`score`, P7: the rating peakcam\.io leads with, repeated in `headline`\), the conditions rating \(`rating`: today's snow report alone\)/);
  assert.match(openapi.paths["/resorts/{slug}"].get.description, /`score` is today's Snow Score with its components, `snow\.rating` the conditions rating, and `headline` names the one peakcam\.io leads with\.$/);
  assert.match(openapi.paths["/resorts/{slug}/conditions"].get.description, /`recommendableToday` is gated on the status, a current base depth and the conditions rating; it never reads the Snow Score, which the top-level `headline` carries when it leads, so the two can differ\./);
  assert.match(openapi.info.description, /Two ratings use the words great, good, fair and poor\. The Snow Score \(`score`: 0–100, cut at 75 \/ 55 \/ 35, computed twice a day\) is the one peakcam\.io leads with\./);
  assert.match(openapi.info.description, /`headline`, on every resort row, the resort document and the conditions envelope, says which one leads: `snow_score`, or `conditions` for a resort with no usable score\./);
});

test("the agent guides say which rating to lead with, when the score is computed and what the verdict reads", () => {
  const llms = buildLlmsFull();
  assert.match(llms, /^- PeakCam's headline rating is the Snow Score\. Lead with it \("Snow Score 78 of 100 \(great\)", with its date\) and give the conditions rating only as a named second fact \("Conditions today: fair", from today's snow report\)\./m);
  assert.match(llms, /`headline` on every resort row, on the resort document and at the top level of the conditions document says which system leads: `snow_score`, or `conditions` only when the resort has no Snow Score from the last 3 days that was scored with a snow report\./);
  assert.match(llms, /During a resort's local warm half of the year the site shows an off-season chip in its place; the API keeps the computed value\./);
  assert.match(llms, /`recommendableToday` in the conditions document is a third thing: a gate on the status, a current base depth and the conditions rating that never reads the score/);
  assert.match(llms, /In prose: https:\/\/www\.peakcam\.io\/methodology#headline\.$/m);
  // The rule comes before either system's detail: the Snow Score bullet, then the conditions rating's clause.
  const at = ["- PeakCam's headline rating is the Snow Score.", "- The Snow Score (`score` on every resort row", "- `snow.ratingBasis` names the rule clause"].map((start) => llms.indexOf(start));
  assert.ok(at.every((index) => index > 0), "a rating bullet is missing");
  assert.deepEqual(at, [...at].sort((a, b) => a - b), "the headline rule leads, then the Snow Score, then the conditions rating's basis");
  // The score job runs twice a day and the evening run replaces the morning's row: "once a day" was wrong.
  assert.match(llms, /is a 0–100 number, one per resort per day, computed at about 07:45 and 19:45 US Central time \(the evening run replaces the morning's;/);
  assert.doesNotMatch(llms, /scored once a day/);
  // The NLWeb wrapper's own `score` is a match rank; one clause keeps it from being read as a Snow Score.
  assert.match(llms, /Each result's `score` there is NLWeb's match rank \(100 or 90\), not a Snow Score\./);
  // The release is announced where the deprecation policy says additions are announced.
  assert.match(llms, /^- Also added 2026-12-14 \(API 1\.4\.0\), nothing renamed or removed: `cap` \(`max`, `uncapped`, `reason`, or null\) on a resort's Snow Score\. It comes with a formula change, `score-v2`/m);
  assert.match(llms, /^- Added 2026-12-14 \(API 1\.3\.0\), nothing renamed or removed: `headline` \(`system`, `rating`, `score`, `date`\) on every resort row, on the resort document and at the top level of the conditions document/m);
  assert.match(llms, /`rating`, `snow\.rating`, `score` and `recommendableToday` keep their values and meaning/);

  const gpt = buildGptInstructions();
  assert.match(gpt, /^- Rating: PeakCam's headline rating is the Snow Score\. When `headline\.system` is `snow_score`, say "Snow Score N of 100 \(word\)" with `headline\.date`/m);
  assert.match(gpt, /only as a named second fact: "Conditions today: word" \(it rates today's snow report alone\)\./);
  assert.match(gpt, /When `headline\.system` is `conditions`, say PeakCam has no usable Snow Score for the resort and give the conditions rating by name\./);
  assert.match(gpt, /`recommendableToday` is a separate gate on the status, a current base depth and the conditions rating; it never reads the Snow Score/);
});

test("snow.rating is published with the rule it follows and the model-rounding caveat (audit #2)", () => {
  // The description is built from RATING_THRESHOLDS (RATING_RULE_SUMMARY), so
  // the schema, the OpenAPI document and /methodology state one rule.
  const snow = buildJsonSchemas().snow as { properties: { rating: { description?: string } } };
  const published = snow.properties.rating.description ?? "";
  assert.ok(published.includes(RATING_RULE_SUMMARY), "the schema description does not carry the engine's rule");
  assert.match(published, /great = new snow ≥ 6 in in 24 h or ≥ 12 in in 48 h/);
  assert.match(published, /good = ≥ 2 in in 24 h on a base ≥ 24 in;/);
  assert.match(published, /a base ≥ 20 in unless the station is below 70 % of normal \(no percentage to check: depth alone\)/);
  // Open-Meteo rows are rated on 0.1 in values and published as whole inches (scripts/model-sync.ts).
  assert.match(published, /`open_meteo` reports are rated on the model's 0\.1 in values, then published rounded to whole inches/);
  assert.ok(JSON.stringify(buildOpenApiDocument()).includes(RATING_RULE_SUMMARY), "the OpenAPI document lost the rule");
});

test("snow.rating says the percent-of-normal check still applies where snow.pctOfNormal is withheld", () => {
  // A station with a 24 in base, no new snow and 1.5 in of SWE against a 3.0 in
  // median: the engine rates on the raw 50 % (Poor), and the API withholds the
  // percentage because SWE is under 2 in. A client applying "no percentage to
  // check: depth alone" to the published fields would predict Fair.
  const rated = computeConditions({
    current: { snowDepthIn: 24, sweIn: 1.5, newSnow24h: 0, newSnow48h: 0 },
    normals: { medianSweIn: 3.0, pctile10SweIn: null, pctile90SweIn: null },
    history7d: { sweValues: [] },
    forecast: { snowInchesNext48h: 0, maxHighTemp48h: 30 },
  });
  assert.equal(rated.pctOfNormal, 50);
  assert.equal(rated.condRating, "poor");
  const served = serializeSnow(
    resort("thin-pack", "Thin Pack", { cond_rating: rated.condRating, snow_report: report({ base_depth: 24, new_snow_24h: 0, new_snow_48h: 0, swe_in: 1.5, pct_of_normal: rated.pctOfNormal, auto_cond_rating: rated.condRating }) }),
  );
  assert.equal(served?.pctOfNormal.value, null);
  assert.equal(served?.rating, "poor");

  const snow = buildJsonSchemas().snow as { properties: { rating: { description?: string } } };
  const published = snow.properties.rating.description ?? "";
  assert.ok(
    published.includes(`${RATING_RULE_SUMMARY}. A station's rating still applies that percent-of-normal check whenever a raw percentage exists, even where \`snow.pctOfNormal\` is published as null (withheld as unreliable). `),
    `snow.rating does not say the check outlives a withheld percentage: ${published}`,
  );
});

test("recommendableToday says which rating gates the verdict, as its reason string does", () => {
  // lib/conditions-contract.ts recommendToday pushes "PeakCam conditions rating
  // is poor"; the field's description has to name the same system, because the
  // Snow Score's `score.rating` can be poor on a day the conditions rating is not.
  const contract = buildJsonSchemas()["conditions-contract"] as { properties: { recommendableToday: { description?: string } } };
  const published = contract.properties.recommendableToday.description ?? "";
  assert.match(published, / and the conditions rating is not poor\.$/);
  assert.doesNotMatch(published, /\bthe rating\b/);
  assert.ok(JSON.stringify(buildOpenApiDocument()).includes(published), "the OpenAPI document carries the same description");
});

test("snow.ratingBasis is in the well-known schemas and the long guide (audit #6)", () => {
  const files = buildJsonSchemas() as Record<string, { enum?: string[]; properties?: Record<string, { description?: string; anyOf?: Array<{ $ref?: string }> }>; required?: string[] }>;
  assert.deepEqual(files["rating-basis"].enum, [...RATING_BASES]);
  const field = files.snow.properties!.ratingBasis;
  assert.ok(field.anyOf!.some((s) => s.$ref === schemaUrl("RatingBasis")), "snow.ratingBasis must point at rating-basis.json");
  assert.ok(!files.snow.required!.includes("ratingBasis"), "the field is additive: optional in the published schema");
  for (const basis of RATING_BASES) assert.ok(field.description!.includes(`\`${basis}\`: ${RATING_BASIS_COPY[basis]}`), `${basis} is not explained`);
  const guide = buildLlmsFull();
  assert.match(guide, /`snow\.ratingBasis` names the rule clause behind `snow\.rating`/);
  assert.match(guide, /`base_no_normal` means a base of 20 in or more rated fair with no percent of normal to check/);
  assert.match(guide, /`base_below_normal_line` means a base that deep rated poor because the station is under 70 % of normal/);
});

test("snow.pctOfNormalStatus is in the well-known schemas and the long guide (audit #6b)", () => {
  const files = buildJsonSchemas() as Record<string, { enum?: string[]; properties?: Record<string, { description?: string; $ref?: string }>; required?: string[] }>;
  assert.deepEqual(files["pct-of-normal-status"].enum, [...SNOW_PCT_OF_NORMAL_STATUSES]);
  assert.ok(!(files["pct-of-normal-status"].enum as string[]).includes("no_report"), "no_report is never served: `snow` is null then");
  const field = files.snow.properties!.pctOfNormalStatus;
  assert.equal(field.$ref, schemaUrl("PctOfNormalStatus"));
  assert.ok(!files.snow.required!.includes("pctOfNormalStatus"), "the field is additive: optional in the published schema");
  for (const status of SNOW_PCT_OF_NORMAL_STATUSES) assert.ok(field.description!.includes(`\`${status}\``), `${status} is not explained`);
  // The value's description no longer lists only three of the reasons.
  assert.match(files.snow.properties!.pctOfNormal.description!, /the station reports no SWE or has no median for the date/);
  assert.match(files.snow.properties!.pctOfNormal.description!, /`pctOfNormalStatus` says which\.$/);
  const guide = buildLlmsFull();
  assert.match(guide, /It is null when there is no station, the station reports no SWE or has no median for the date, SWE is under 2 in, or the figure is outside 10–300 %; `snow\.pctOfNormalStatus` says which/);
  for (const status of ["no_station", "no_swe", "no_normal", "withheld_low_swe", "withheld_out_of_band"]) assert.ok(guide.includes(`\`${status}\``), `${status} is not in llms-full.txt`);
});

// ── llms-full.txt and gpt-instructions.md ────────────────────

test("llms-full.txt documents every REST route, what the answer endpoint answers, the attribution line and the real rate limit", () => {
  const text = buildLlmsFull();
  for (const intent of ASK_INTENTS) assert.ok(text.includes(`\`${intent}\``), `intent ${intent} is listed`);
  for (const question of ASK_SUGGESTIONS) assert.ok(text.includes(`"${question}"`), `example question: ${question}`);
  for (const route of ["GET /api/v1/resorts", "GET /api/v1/resorts/search-index", "GET /api/v1/resorts/{slug}", "GET /api/v1/resorts/{slug}/cams", "GET /api/v1/resorts/{slug}/conditions", "GET /api/v1/resorts/{slug}/score-components", "GET /api/v1/snow-report?sort=name|score|newSnow24h|baseDepth&state=", "GET /api/v1/powder", "GET /api/v1/status", "GET /api/v1/ask", "POST /api/v1/ask", "POST /api/v1/batch", "GET /ask"]) {
    assert.ok(text.includes(`### ${route}`), `${route} is documented`);
  }
  assert.ok(text.includes("PeakCam (https://www.peakcam.io) - SNOTEL data: USDA NRCS"));
  assert.ok(text.includes(RATE_LIMIT_TEXT));
  assert.match(RATE_LIMIT_TEXT, /60 requests per minute per IP/);
  assert.match(RATE_LIMIT_TEXT, /403/);
  assert.doesNotMatch(RATE_LIMIT_TEXT, /\b429\b(?! and)/, "the live limit is a 403, not a 429");
  assert.ok(text.includes("https://www.peakcam.io/.well-known/schemas"));
  assert.doesNotMatch(RATE_LIMIT_TEXT, /mcp/i);
  // audit #4: the guide says which time is the reading and which is PeakCam's last read.
  assert.match(text, /`observedAt` is the reading/);
  assert.match(text, /`fetchedAt` is when PeakCam last read the source; `measuredAt` and `snow\.reportedAt` are older names for that same instant/);
  // audit #4c: the conditions contract's observedAt on snow fields is the last read; the reading day is in meta.
  assert.match(text, /In the conditions contract the snow-report fields .* carry PeakCam's last read of the source as `observedAt`/);
  assert.match(text, /`meta\.snowReport\.observedAt`/);
  // audit #5: one word to compare the snow report, the score and the conditions contract on.
  assert.match(text, /Read `sourceKind` to tell what a number rests on: `station` = measured by an instrument/);
  assert.match(text, /a Snow Score component and a conditions field say `snotel` or `model`/);
  // The additive release is announced where the deprecation policy says changes are announced.
  assert.match(text, /Added 2026-12-09 \(API 1\.2\.0\), nothing renamed or removed: `observedAt`, `fetchedAt` and `sourceKind`/);
  // Integration of the audit tracks: every field added that day is in the announcement, whichever track added it
  // (audit #10 season fields, audit #6 `snow.ratingBasis` and `snow.pctOfNormalStatus`).
  const added = text.split("\n").filter((line) => /^- (Also added|Added) 2026-12-09/.test(line)).join("\n");
  for (const field of ["`season.operatingStatus`", "`season.statusBasis`", "`season.openedOn`", "`season.projectionPassed`", "`operatingStatus` beside `seasonStatus`", "`snow.ratingBasis`", "`snow.pctOfNormalStatus`", "`meta.snowReport`"]) {
    assert.ok(added.includes(field), `the 2026-12-09 announcement does not name ${field}`);
  }
});

// The public MCP server was retired on 2026-11-21: nothing an agent reads may
// still send it to the endpoint, the setup page, the server card or the npm bridge.
const RETIRED_SURFACE = /\/api\/mcp|\/connect\b|server-card|peakcam-mcp|io\.peakcam\/snow|\bMCP\b|x-mcp-endpoint|x-stdio-package/;

test("no agent document advertises the retired MCP server or its setup page", () => {
  const openapi = buildOpenApiDocument();
  const documents: Record<string, string> = {
    "llms-full.txt": buildLlmsFull(),
    "gpt-instructions.md": buildGptInstructions(),
    "openapi.json": JSON.stringify(openapi),
    "deprecation policy": deprecationPolicyText("https://www.peakcam.io"),
  };
  for (const [name, text] of Object.entries(documents)) assert.doesNotMatch(text, RETIRED_SURFACE, name);
  const info = openapi.info as Record<string, unknown>;
  assert.equal("x-mcp-endpoint" in info, false);
  assert.equal("x-stdio-package" in info, false);
  assert.deepEqual((info["x-deprecation-policy"] as { announcedAt: string[] }).announcedAt, ["/llms-full.txt", "/api/v1/openapi.json"]);
});

test("gpt-instructions.md names the OpenAPI Action, the ask-first workflow, the source rules and the limit", () => {
  const text = buildGptInstructions();
  assert.ok(text.includes("https://www.peakcam.io/api/v1/openapi.json"));
  assert.match(text, /getAsk/);
  assert.match(text, /batchRead/);
  assert.match(text, /answerable/);
  assert.match(text, /snotel/);
  assert.match(text, /open_meteo/);
  assert.ok(text.includes(RATE_LIMIT_TEXT));
  assert.match(text, /does not have trail open counts/);
  assert.match(text, /getResortConditions/);
  // audit #4: a GPT must quote the reading day, not the sync time, as the time of a measurement.
  assert.match(text, /Give the reading day from `observedAt`/);
  assert.match(text, /`fetchedAt` \(older name `measuredAt`\)[^.]*never a measurement time/);
  assert.doesNotMatch(text, /Give the time from `measuredAt`/);
  assert.match(text, /say "checked N hours ago", never "measured N hours ago"/);
  assert.match(text, /`sourceKind` is one vocabulary wherever it is present: `station` \(measured\), `model` \(estimate\)/);
  assert.match(text, /`meta\.snowReport\.observedAt`/);
});

// review r1-1: the three agent documents said `sourceKind` sits "on every object" and on a conditions field.
// It does not: the conditions fields keep their own `source` vocabulary and five other `source`-bearing shapes
// have none. The documents now share one sentence that names the carriers, and this walks the published
// schemas against it, so an emitter added later (or one removed) has to be written into that sentence.
type WalkedSchema = { $ref?: string; enum?: string[]; properties?: Record<string, WalkedSchema>; anyOf?: WalkedSchema[]; oneOf?: WalkedSchema[]; allOf?: WalkedSchema[]; items?: WalkedSchema; additionalProperties?: WalkedSchema | boolean };

function objectsWithProperty(schemas: Record<string, WalkedSchema>, property: string): string[] {
  const found: string[] = [];
  const walk = (node: WalkedSchema | boolean | undefined, path: string) => {
    if (!node || typeof node !== "object") return;
    if (node.properties) {
      if (property in node.properties) found.push(path);
      for (const [key, child] of Object.entries(node.properties)) walk(child, `${path}.${key}`);
    }
    for (const variant of [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])]) walk(variant, path);
    walk(node.items, `${path}[]`);
    walk(node.additionalProperties, `${path}{}`);
  };
  for (const [id, schema] of Object.entries(schemas)) walk(schema, id);
  return found.sort();
}

test("the agent documents name exactly the schemas that carry sourceKind, and say the conditions fields carry only their own source", () => {
  const api = buildOpenApiDocument() as unknown as { info: { description: string }; components: { schemas: Record<string, WalkedSchema> } };
  const schemas = api.components.schemas;

  // Every published object with a `sourceKind` property, and the words the shared sentence uses for it.
  const named: Record<string, string> = {
    Measurement: "on every snow number (the fields of `snow`,",
    TrendMeasurement: "`snow.trend7d`",
    Snow: "on `snow` itself",
    "ResortLight.snow": "on the list rows' `snow`",
    ScoreComponent: "on each Snow Score component",
    LeaderboardEntry: "on each leaderboard row",
    "ResortConditions.meta.snowReport": "as `meta.snowReport.sourceKind`",
  };
  assert.deepEqual(objectsWithProperty(schemas, "sourceKind"), Object.keys(named).sort(), "a schema gained or lost sourceKind: update SOURCE_KIND_PLACES_TEXT and this table");
  for (const [id, phrase] of Object.entries(named)) assert.ok(SOURCE_KIND_PLACES_TEXT.includes(phrase), `${id} is named as "${phrase}"`);
  assert.match(SOURCE_KIND_PLACES_TEXT, /; no other object carries it\./);
  // "the fields of `snow`" and "the snow fields of a powder entry" are Measurements, by reference.
  const measurement = "#/components/schemas/Measurement";
  for (const key of ["baseDepth", "newSnow24h", "newSnow48h", "swe", "pctOfNormal"]) assert.ok(JSON.stringify(schemas.Snow.properties![key]).includes(measurement), `Snow.${key}`);
  for (const key of ["newSnow24h", "newSnow48h", "baseDepth"]) assert.ok(JSON.stringify(schemas.PowderEntry.properties![key]).includes(measurement), `PowderEntry.${key}`);
  assert.match(SOURCE_KIND_PLACES_TEXT, /the snow fields of a powder entry/);

  // The conditions fields carry `source` in the conditions vocabulary and no `sourceKind`; the sentence says so
  // and lists that vocabulary (the station networks collapsed to `station:<network>`).
  for (const id of ["ConditionNumberField", "ConditionTextField", "ConditionStatusField", "ConditionSnowQualityField"]) {
    assert.ok("source" in schemas[id].properties!, `${id}.source`);
    assert.equal("sourceKind" in schemas[id].properties!, false, `${id} has no sourceKind`);
    assert.ok(JSON.stringify(schemas[id].properties!.source).includes("#/components/schemas/ConditionSource"), `${id}.source is a ConditionSource`);
  }
  assert.match(SOURCE_KIND_PLACES_TEXT, /The fields of the conditions document \(`data\.\*`\) carry `source` only, in their own vocabulary/);
  const vocabulary = [...new Set(schemas.ConditionSource.enum!.map((word) => (word.startsWith("station:") ? "station:<network>" : word)))];
  assert.ok(SOURCE_KIND_PLACES_TEXT.includes(`(${vocabulary.map((word) => `\`${word}\``).join(", ")})`), `the conditions vocabulary is ${vocabulary.join(", ")}`);
  assert.match(SOURCE_KIND_PLACES_TEXT, /read `meta\.snowReport\.sourceKind` for the kind of the report behind its snow fields/);

  // All three documents carry the sentence, and none still makes the blanket claim.
  const documents: Record<string, string> = { "llms-full.txt": buildLlmsFull(), "openapi.json info.description": api.info.description, "gpt-instructions.md": buildGptInstructions() };
  for (const [name, text] of Object.entries(documents)) {
    assert.ok(text.includes(SOURCE_KIND_PLACES_TEXT), `${name} says where sourceKind is emitted`);
    assert.doesNotMatch(text, /`sourceKind`[^.]*(on every object|on all of them|the same word everywhere)/, `${name} still claims sourceKind is on every object`);
  }
});

// review r1-2: zod prints a schema's `.describe()` text and nothing from `.register(registry, { description })`,
// so the enums this work added or re-described were published as a bare list of words: no client could read
// what `derived`, `base_no_normal` or `withheld_low_swe` means from the OpenAPI document or the schema files.
test("the enums added or re-described on 2026-12-09 are published with their description", () => {
  const openapi = (buildOpenApiDocument() as unknown as { components: { schemas: Record<string, { description?: string; enum?: string[] }> } }).components.schemas;
  const files = buildJsonSchemas() as Record<string, { description?: string }>;
  const index = new Map(buildSchemaIndex().schemas.map((entry) => [entry.id, entry.description]));
  // review fix-4: ResortStatus, re-described the same day (r4-3), was still registry-only.
  // HeadlineSystem (API 1.3.0) is held to the same rule.
  const enums = { MeasurementSource: MeasurementSourceSchema, SourceKind: SourceKindSchema, ScoreSource: ScoreSourceSchema, RatingBasis: RatingBasisSchema, PctOfNormalStatus: PctOfNormalStatusSchema, ResortStatus: ResortStatusSchema, HeadlineSystem: HeadlineSystemSchema };
  for (const [id, schema] of Object.entries(enums)) {
    const registered = publicApiRegistry.get(schema)?.description ?? "";
    assert.ok(registered.length > 40, `${id} has a registry description`);
    assert.equal(openapi[id].description, registered, `${id}: components.schemas carries the description`);
    assert.equal(files[schemaFileStem(id)].description, registered, `${id}: /.well-known/schemas/${schemaFileStem(id)}.json carries the description`);
    assert.equal(index.get(id), registered, `${id}: the schema index carries the description`);
    // The three enums added that day explain every value they can hold.
    if (id === "MeasurementSource" || id === "ScoreSource") continue;
    for (const value of openapi[id].enum!) assert.ok(registered.includes(`\`${value}\``), `${id}: \`${value}\` is not explained`);
  }
});

// audit #10: the published wording must describe the status rules as they run. #172 let a stored lift-feed
// opening start a season and #163 moved the season day to the resort's own zone; the text still said
// "confirmed date only" and "US Pacific".
test("published status wording: a lift-feed opening can start a season, the day is the resort's own, and nothing says US Pacific", () => {
  const llms = buildLlmsFull();
  assert.match(llms, /Season status \(`season\.status`, `seasonStatus` on list rows\) is read off the same derivation as the conditions status/);
  assert.match(llms, /`data\.status` is OPEN only on a fresh operator feed, a confirmed opening date that has passed, a lift-feed opening recorded earlier this season or a published closing date still ahead where no opening date is on file;/);
  assert.doesNotMatch(llms, /Season status comes from `resort_openings`: `open` once a resort-confirmed date has passed, `closed` before it/);
  assert.match(llms, /`season\.operatingStatus`, `season\.statusBasis`, `season\.openedOn` and `season\.projectionPassed`/);

  const api = buildOpenApiDocument() as { components: { schemas: Record<string, { description?: string; properties?: Record<string, { description?: string }> }> }; paths: Record<string, { get: { description?: string } }> };
  // The rule is published on the field that carries the enum and on the ResortStatus component itself (its
  // registry description goes through `.describe()` too, review fix-4), and every copy says the same thing.
  for (const status of [api.components.schemas.Season.properties!.operatingStatus.description ?? "", api.components.schemas.ResortStatus.description ?? "", publicApiRegistry.get(ResortStatusSchema)?.description ?? ""]) {
    assert.match(status, /`OPEN`: a fresh operator feed shows lifts open \(or scheduled, once the season has started\)/);
    assert.match(status, /the lift feed showed a sustained lift day earlier this season/);
    assert.match(status, /`UNKNOWN`: nothing usable on file, including a projected date that has passed without confirmation/);
  }
  assert.equal(api.components.schemas.Season.properties!.asOf.description, "The YYYY-MM-DD day at the resort (its own time zone) the status was evaluated for.");
  assert.match(api.paths["/resorts/{slug}/conditions"].get.description ?? "", /the first sustained lift day the feed showed this season/);
  for (const [name, text] of Object.entries({ "llms-full.txt": llms, "openapi.json": JSON.stringify(api), "schemas": JSON.stringify(buildJsonSchemas()) })) {
    assert.doesNotMatch(text, /US Pacific/, `${name} still dates the season status in US Pacific`);
  }
});

test("official-depth schema and agent docs describe snow.officialDepth and modeled zero suppression", () => {
  const files = buildJsonSchemas();
  assert.ok("official-depth" in files, "official-depth.json is published");
  const llms = buildLlmsFull();
  assert.match(llms, /`snow\.officialDepth`/);
  assert.match(llms, /modeled.*zero/i);
  assert.match(llms, /station.*zero/i);
  const gpt = buildGptInstructions();
  assert.match(gpt, /`snow\.officialDepth`/);
  const openapi = buildOpenApiDocument() as { info: { description: string } };
  assert.match(openapi.info.description, /`snow\.officialDepth`/);
});

test("published forecast docs state the 8-hour forecast-sync cadence", () => {
  const openapi = buildOpenApiDocument() as { paths: Record<string, { get: { description?: string } }> };
  assert.match(openapi.paths["/resorts/{slug}/forecast"].get.description ?? "", /Runs are stored every 8 hours/);
  assert.match(buildLlmsFull(), /fetched from Open-Meteo every 8 hours at the summit and base/);
});
