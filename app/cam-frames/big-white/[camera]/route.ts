import { unstable_cache } from "next/cache";
import { keyedSingleFlight } from "@/lib/keyed-single-flight";
import { publicHttps } from "@/lib/public-https";
import { BIG_WHITE_PAGE, bigWhiteKey, isBigWhiteKey, parseBigWhiteFrames } from "@/lib/big-white.mjs";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface BigWhiteManifest {
  frames: Record<string, string>;
  fetchedAt: number;
}

const BIG_WHITE_PAGE_URL = new URL(BIG_WHITE_PAGE);
const CACHE_KEY = "peakcam:big-white-frames:v1";
const REVALIDATE_SECONDS = 120;
const MAX_AGE_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 60 * 1000;
const TIMEOUT_MS = 7_000;
const MAX_BYTES = 512 * 1024;
const NO_STORE_HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } as const;

function emptyResponse(status: number): Response {
  return new Response(null, { status, headers: NO_STORE_HEADERS });
}

function isHtml(contentType: string): boolean {
  const mediaType = contentType.split(";", 1)[0].trim().toLowerCase();
  return mediaType === "text/html" || mediaType === "application/xhtml+xml";
}

function isTargetFor(camera: string, target: unknown): target is string {
  return typeof target === "string" && isBigWhiteKey(camera) && bigWhiteKey(target) === camera;
}

function isFreshManifest(value: unknown): value is BigWhiteManifest {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const { frames, fetchedAt } = value as Record<string, unknown>;
  if (typeof fetchedAt !== "number" || !Number.isFinite(fetchedAt) || fetchedAt <= 0) return false;
  const age = Date.now() - fetchedAt;
  if (age < -MAX_FUTURE_SKEW_MS || age > MAX_AGE_MS) return false;
  if (!frames || typeof frames !== "object" || Array.isArray(frames)) return false;
  const entries = Object.entries(frames);
  return entries.length > 0 && entries.every(([key, target]) => isTargetFor(key, target));
}

async function fetchManifest(): Promise<BigWhiteManifest> {
  const res = await publicHttps.request(BIG_WHITE_PAGE_URL, {
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: {
      Accept: "text/html,application/xhtml+xml;q=0.9",
      "Accept-Encoding": "identity",
      "User-Agent": "PeakCam/1.0 webcam resolver",
    },
    maxBytes: MAX_BYTES,
  });
  if (res.status !== 200 || !isHtml(res.type)) throw new Error("Big White upstream response rejected");
  const manifest: BigWhiteManifest = { frames: parseBigWhiteFrames(res.text), fetchedAt: Date.now() };
  if (!isFreshManifest(manifest)) throw new Error("Big White manifest invalid");
  return manifest;
}

// Single-flight sits inside unstable_cache on a fixed zero-argument key so all
// cameras share one upstream fetch and params/queries never enter the cache key.
const fetchSingleFlight = keyedSingleFlight(fetchManifest, () => CACHE_KEY);
const getManifestCached = unstable_cache(() => fetchSingleFlight(), [CACHE_KEY], { revalidate: REVALIDATE_SECONDS });

async function loadManifest(): Promise<BigWhiteManifest> {
  const cached: unknown = await getManifestCached();
  if (isFreshManifest(cached)) return cached;
  const refreshed = await fetchSingleFlight();
  if (!isFreshManifest(refreshed)) throw new Error("Big White refreshed manifest invalid");
  return refreshed;
}

export async function GET(_request: Request, context: { params: Promise<{ camera: string }> }): Promise<Response> {
  const { camera } = await context.params;
  if (!isBigWhiteKey(camera)) return emptyResponse(404);
  try {
    const manifest = await loadManifest();
    const target = Object.hasOwn(manifest.frames, camera) ? manifest.frames[camera] : undefined;
    if (!isTargetFor(camera, target)) return emptyResponse(503);
    return new Response(null, {
      status: 307,
      headers: {
        Location: target,
        "Cache-Control": "public, max-age=60, s-maxage=120",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch {
    return emptyResponse(503);
  }
}
