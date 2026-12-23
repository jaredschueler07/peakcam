// NWS forecast transport: strict URL admission, single-flight dedupe,
// and one jittered retry for transient timeout/5xx/network failures.
import { keyedSingleFlight } from "./keyed-single-flight";
import { NWS_TIMEOUT_MS, NWS_USER_AGENT } from "./nws-config";
import { publicHttps } from "./public-https";

export const NWS_ORIGIN = "https://api.weather.gov";
export const NWS_PATH = /^\/(?:points\/-?\d{1,3}\.\d{4},-?\d{1,3}\.\d{4}|gridpoints\/[A-Z0-9]{3}\/\d{1,4},\d{1,4}(?:\/forecast(?:\/hourly)?)?)$/;
/** Static `/points/{lat},{lng}` lookups (24h) vs forecast/hourly/grid documents (1h). */
export const NWS_POINTS_REVALIDATE_SECONDS = 86_400;
export const NWS_FORECAST_REVALIDATE_SECONDS = 3_600;
export const NWS_MAX_BYTES = 2_000_000;
/** Slightly above 5s NWS_TIMEOUT_MS to absorb api.weather.gov's 5–6.5s tail without retrying. */
export const NWS_ATTEMPT_TIMEOUT_MS = Math.max(NWS_TIMEOUT_MS, 6_500);
export const NWS_TOTAL_TIMEOUT_MS = 10_000;
/** A cold build can wait for two full attempts and up to 450 ms of backoff. */
export const NWS_BUILD_ATTEMPT_TIMEOUT_MS = 9_000;
export const NWS_BUILD_TOTAL_TIMEOUT_MS = 18_500;
export const NWS_MIN_RETRY_TIMEOUT_MS = 1_500;
export const NWS_MAX_ATTEMPTS = 2;
export const NWS_BACKOFF_BASE_MS = 300;

const RETRYABLE_STATUSES = new Set([408, 500, 502, 503, 504]);
const PERMANENT_TRANSPORT = new Set([
  "Invalid HTTPS destination", "Non-public destination", "Response too large", "Unexpected encoding",
]);
const PERMANENT_TLS = new Set([
  "CERT_HAS_EXPIRED", "CERT_NOT_YET_VALID", "CERT_REVOKED", "DEPTH_ZERO_SELF_SIGNED_CERT",
  "SELF_SIGNED_CERT_IN_CHAIN", "UNABLE_TO_GET_ISSUER_CERT", "UNABLE_TO_GET_ISSUER_CERT_LOCALLY",
  "UNABLE_TO_VERIFY_LEAF_SIGNATURE",
]);

export type NwsEndpointKind = "points" | "forecast" | "hourly" | "grid" | "unknown";
export type NwsFailureKind =
  | "timeout" | "rate_limit" | "http_408" | "http_5xx" | "http_permanent" | "network" | "parse" | "invalid_url";

export class NwsRequestError extends Error {
  readonly kind: NwsFailureKind;
  readonly endpoint: NwsEndpointKind;
  readonly status: number | null;
  readonly attempts: number;
  readonly durationMs: number;
  readonly retryable: boolean;
  constructor(message: string, details: { kind: NwsFailureKind; endpoint: NwsEndpointKind; status: number | null; attempts: number; durationMs: number; retryable: boolean; cause?: unknown }) {
    super(message, details.cause !== undefined ? { cause: details.cause } : undefined);
    this.name = "NwsRequestError";
    ({ kind: this.kind, endpoint: this.endpoint, status: this.status, attempts: this.attempts, durationMs: this.durationMs, retryable: this.retryable } = details);
  }
}

export interface NwsResponse { status: number; text: string; }
export type NwsRequestFn = (url: URL, options: { signal: AbortSignal; headers: Record<string, string>; maxBytes: number }) => Promise<NwsResponse>;
export interface NwsClientOptions { request?: NwsRequestFn; now?: () => number; sleep?: (ms: number) => Promise<void>; random?: () => number; isBuild?: boolean; }

/** An explicit Next runtime phase takes precedence over the npm build script. */
export function isNwsBuildEnv(env: Readonly<Record<string, string | undefined>>): boolean {
  return env.NEXT_PHASE === "phase-production-build" || (!env.NEXT_PHASE && env.npm_lifecycle_event === "build");
}

export function classifyNwsEndpoint(href: string): NwsEndpointKind {
  try {
    const { pathname } = new URL(href);
    if (pathname.startsWith("/points/")) return "points";
    if (pathname.endsWith("/forecast/hourly")) return "hourly";
    if (pathname.endsWith("/forecast")) return "forecast";
    return pathname.startsWith("/gridpoints/") ? "grid" : "unknown";
  } catch { return "unknown"; }
}

/** Validate strictly against NWS origin and allowed coordinate/grid paths. */
export function parseNwsUrl(href: string): URL {
  let url: URL;
  try { url = new URL(href); } catch (cause) {
    throw new NwsRequestError("Invalid NWS endpoint", { kind: "invalid_url", endpoint: "unknown", status: null, attempts: 0, durationMs: 0, retryable: false, cause });
  }
  if (url.origin !== NWS_ORIGIN || url.username || url.password || url.search || url.hash || !NWS_PATH.test(url.pathname)) {
    throw new NwsRequestError("Invalid NWS endpoint", { kind: "invalid_url", endpoint: classifyNwsEndpoint(url.href), status: null, attempts: 0, durationMs: 0, retryable: false });
  }
  return url;
}

const clip = (value: string, max = 200) => {
  const line = value.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max)}…` : line;
};

export function formatNwsError(err: unknown): string {
  if (err instanceof NwsRequestError) return clip(err.message);
  return err instanceof Error ? clip(`${err.name}: ${err.message}`) : clip(String(err));
}

function makeError(
  endpoint: NwsEndpointKind, kind: NwsFailureKind, status: number | null,
  attempts: number, durationMs: number, retryable: boolean, cause?: unknown,
): NwsRequestError {
  const s = status != null ? ` status=${status}` : "";
  const c = cause instanceof Error && cause.message ? ` (${clip(cause.message, 120)})` : "";
  const unit = attempts === 1 ? "attempt" : "attempts";
  return new NwsRequestError(`NWS ${endpoint} ${kind}${s} after ${attempts} ${unit} (${durationMs}ms)${c}`, {
    kind, endpoint, status, attempts, durationMs, retryable, cause,
  });
}

function classifyStatus(status: number): { kind: NwsFailureKind; retryable: boolean } {
  if (status === 429) return { kind: "rate_limit", retryable: false };
  if (status === 408) return { kind: "http_408", retryable: true };
  return RETRYABLE_STATUSES.has(status) ? { kind: "http_5xx", retryable: true } : { kind: "http_permanent", retryable: false };
}

function classifyThrown(err: unknown, timedOut: boolean): { kind: NwsFailureKind; retryable: boolean } {
  const name = err instanceof Error ? err.name : "";
  const causeName = err instanceof Error && err.cause instanceof Error ? err.cause.name : "";
  if (timedOut || name === "TimeoutError" || name === "AbortError" || causeName === "TimeoutError") return { kind: "timeout", retryable: true };
  const code = typeof err === "object" && err !== null && "code" in err && typeof err.code === "string" ? err.code : "";
  if ((err instanceof Error && PERMANENT_TRANSPORT.has(err.message)) || PERMANENT_TLS.has(code) || code.startsWith("ERR_TLS_")) return { kind: "http_permanent", retryable: false };
  return { kind: "network", retryable: true };
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const jitteredDelay = (random: () => number) => Math.round(NWS_BACKOFF_BASE_MS * (0.5 + Math.min(1, Math.max(0, random()))));

export function createNwsClient(options: NwsClientOptions = {}): { load: (href: string) => Promise<unknown> } {
  const request = options.request ?? ((url, init) => publicHttps.request(url, init));
  const now = options.now ?? Date.now;
  const sleep = options.sleep ?? defaultSleep;
  const random = options.random ?? Math.random;
  const attemptTimeoutMs = options.isBuild ? NWS_BUILD_ATTEMPT_TIMEOUT_MS : NWS_ATTEMPT_TIMEOUT_MS;
  const totalTimeoutMs = options.isBuild ? NWS_BUILD_TOTAL_TIMEOUT_MS : NWS_TOTAL_TIMEOUT_MS;
  const sharedLoad = keyedSingleFlight(async (url: URL): Promise<unknown> => {
    const endpoint = classifyNwsEndpoint(url.href);
    const startedAt = now();
    const deadline = startedAt + totalTimeoutMs;
    for (let attempt = 1; ; attempt += 1) {
      const remaining = deadline - now();
      if (remaining <= 0) throw makeError(endpoint, "timeout", null, attempt - 1, Math.max(0, now() - startedAt), false);
      const signal = AbortSignal.timeout(Math.min(attemptTimeoutMs, remaining));
      let res: NwsResponse | undefined;
      let failure: { kind: NwsFailureKind; status: number | null; retryable: boolean; cause?: unknown } | null = null;
      try {
        res = await request(url, { signal, headers: { "User-Agent": NWS_USER_AGENT }, maxBytes: NWS_MAX_BYTES });
        if (res.status !== 200) failure = { ...classifyStatus(res.status), status: res.status };
      } catch (err) {
        failure = { ...classifyThrown(err, signal.aborted), status: null, cause: err };
      }
      if (failure || !res) {
        const f = failure ?? { kind: "network" as const, status: null, retryable: false };
        const delayMs = jitteredDelay(random);
        if (f.retryable && attempt < NWS_MAX_ATTEMPTS && deadline - now() - delayMs >= NWS_MIN_RETRY_TIMEOUT_MS) {
          await sleep(delayMs);
          continue;
        }
        throw makeError(endpoint, f.kind, f.status, attempt, Math.max(0, now() - startedAt), f.retryable, f.cause);
      }
      try { return JSON.parse(res.text); } catch (cause) { throw makeError(endpoint, "parse", 200, attempt, Math.max(0, now() - startedAt), false, cause); }
    }
  }, (url) => url.href);
  return { load: async (href: string) => sharedLoad(parseNwsUrl(href)) };
}
