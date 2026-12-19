import { publicFailure } from "@/lib/public-api/failure";
import { PUBLIC_API_ATTRIBUTION, PUBLIC_API_FORECAST_ATTRIBUTION, PUBLIC_API_LICENSE_URL, publicError, publicJson, publicOptions } from "@/lib/public-api/headers";
import { parseBatchBody, type BatchPath } from "@/lib/public-api/batch";
import type { BatchResponsePublic } from "@/lib/public-api/schema";
import { SITE_URL } from "@/lib/site";
import { GET as getResorts } from "@/app/api/v1/resorts/route";
import { GET as getSearchIndex } from "@/app/api/v1/resorts/search-index/route";
import { GET as getResort } from "@/app/api/v1/resorts/[slug]/route";
import { GET as getCams } from "@/app/api/v1/resorts/[slug]/cams/route";
import { GET as getConditions } from "@/app/api/v1/resorts/[slug]/conditions/route";
import { GET as getTimelapses } from "@/app/api/v1/resorts/[slug]/timelapses/route";
import { GET as getForecast } from "@/app/api/v1/resorts/[slug]/forecast/route";
import { GET as getForecastAccuracy } from "@/app/api/v1/resorts/[slug]/forecast-accuracy/route";
import { GET as getPowder } from "@/app/api/v1/powder/route";
import { GET as getStatus } from "@/app/api/v1/status/route";
import { GET as getAsk } from "@/app/api/v1/ask/route";
import { GET as getHistory } from "@/app/api/v1/resorts/[slug]/history/route";
import { GET as getSeasonStats } from "@/app/api/v1/resorts/[slug]/season-stats/route";
import { GET as getMonthly } from "@/app/api/v1/resorts/[slug]/monthly/route";
import { GET as getLeaderboard } from "@/app/api/v1/leaderboards/[kind]/route";
import { GET as getScoreComponents } from "@/app/api/v1/resorts/[slug]/score-components/route";
import { GET as getSnowReport } from "@/app/api/v1/snow-report/route";

// POST /api/v1/batch — up to 10 GET /api/v1/* paths in one request, answered
// in order with each route's own status and JSON body. The paths are run
// in-process against the route handlers themselves (same code, same cached
// catalogue), so a batch costs one function invocation and one request
// against the edge rate limit (60/min per IP on /api/v1)
// instead of ten. Read-only by construction: only the allow-listed GET
// routes dispatch. A bad path fails the whole batch with a 400 naming it.
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const ALLOW = "POST, OPTIONS";

type SlugContext = { params: Promise<{ slug: string }> };

async function dispatch(item: BatchPath, callerRequest: Request): Promise<Response> {
  const headers = new Headers({ accept: "application/json" });
  const source = callerRequest.headers.get("x-vercel-forwarded-for");
  if (source) headers.set("x-vercel-forwarded-for", source);
  const request = new Request(`${SITE_URL}${item.path}`, { method: "GET", headers });
  const ctx: SlugContext = { params: Promise.resolve({ slug: item.slug ?? "" }) };
  switch (item.route) {
    case "resorts":
      return getResorts(request);
    case "searchIndex":
      return getSearchIndex();
    case "resort":
      return getResort(request, ctx);
    case "cams":
      return getCams(request, ctx);
    case "conditions":
      return getConditions(request, ctx);
    case "timelapses":
      return getTimelapses(request, ctx);
    case "forecast":
      return getForecast(request, ctx);
    case "forecastAccuracy":
      return getForecastAccuracy(request, ctx);
    case "powder":
      return getPowder(request);
    case "status":
      return getStatus();
    case "ask":
      return getAsk(request);
    case "history":
      return getHistory(request, ctx);
    case "seasonStats":
      return getSeasonStats(request, ctx);
    case "monthly":
      return getMonthly(request, ctx);
    case "leaderboard":
      return getLeaderboard(request, { params: Promise.resolve({ kind: item.slug ?? "" }) });
    case "scoreComponents":
      return getScoreComponents(request, ctx);
    case "snowReport":
      return getSnowReport(request);
  }
}

async function run(item: BatchPath, callerRequest: Request): Promise<{ result: BatchResponsePublic["results"][number]; hasForecastCredit: boolean }> {
  try {
    const response = await dispatch(item, callerRequest);
    const hasForecastCredit = response.headers.get("x-attribution")?.includes("Open-Meteo.com") ?? false;
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      body = { error: "non_json_response", status: response.status };
    }
    return { result: { path: item.path, status: response.status, body }, hasForecastCredit };
  } catch (error) {
    return { result: { path: item.path, status: 500, body: { ...publicFailure("handler_failed", error), status: 500 } }, hasForecastCredit: false };
  }
}

export async function POST(request: Request): Promise<Response> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return publicError(400, "invalid_body", 'Send JSON: {"requests":[{"path":"/api/v1/resorts/alta"},{"path":"/api/v1/powder?state=CO"}]}.');
  }
  const parsed = parseBatchBody(body);
  if (!parsed.ok) return publicError(400, parsed.error, parsed.detail);
  const outcomes = await Promise.all(parsed.paths.map((item) => run(item, request)));
  const results = outcomes.map((o) => o.result);
  const attribution = outcomes.some((o) => o.hasForecastCredit) ? PUBLIC_API_FORECAST_ATTRIBUTION : PUBLIC_API_ATTRIBUTION;
  const out: BatchResponsePublic = {
    count: results.length,
    results,
    attribution,
    license: PUBLIC_API_LICENSE_URL,
    generatedAt: new Date().toISOString(),
  };
  // A POST is never edge-cached; the per-path routes keep their own windows.
  return publicJson(out, { cacheControl: "no-store", allowMethods: ALLOW, attribution });
}

export function OPTIONS(): Response {
  return publicOptions({ allowMethods: ALLOW });
}
