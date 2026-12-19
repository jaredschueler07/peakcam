// Server only. Keep Node transport out of the client-side station barrel.
import { NWS_TIMEOUT_MS, NWS_USER_AGENT } from "../nws-config";
import { publicHttps } from "../public-https";
import {
  NWS_API_BASE, NWS_MAX_STATION_PAGES, parseNwsObservation, parseNwsStations,
  type NwsObservationDocument, type NwsStationCollection,
} from "./nws-observations";
import type { GeoPointLike, StationMeta, StationObservation } from "./types";

export interface NwsFetchOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

async function nwsGet<T>(url: string, options: NwsFetchOptions): Promise<T | null> {
  const target = new URL(url);
  if (target.origin !== NWS_API_BASE || target.username || target.password || target.hash) {
    throw new Error("Invalid NWS station endpoint");
  }
  const init = {
    headers: { "User-Agent": NWS_USER_AGENT, Accept: "application/geo+json" },
    signal: AbortSignal.timeout(options.timeoutMs ?? NWS_TIMEOUT_MS),
  };
  if (options.fetchImpl) {
    const res = await options.fetchImpl(target, { ...init, redirect: "error" });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`NWS ${res.status}`);
    return (await res.json()) as T;
  }
  const { status, text } = await publicHttps.request(target, { ...init, maxBytes: 5_000_000 });
  if (status === 404) return null;
  if (status !== 200) throw new Error(`NWS ${status}`);
  return JSON.parse(text) as T;
}

/**
 * Every observation station NWS lists for a state (two-letter code), across
 * the paginated listing. Callers cache the result: one call per state per
 * sync, not per resort.
 */
export async function fetchNwsStationsByState(state: string, options: NwsFetchOptions = {}): Promise<StationMeta[]> {
  const out: StationMeta[] = [];
  let url: string | undefined = `${NWS_API_BASE}/stations?${new URLSearchParams({ state: state.toUpperCase(), limit: "500" })}`;
  for (let page = 0; url && page < NWS_MAX_STATION_PAGES; page++) {
    const json: NwsStationCollection | null = await nwsGet<NwsStationCollection>(url, options);
    if (!json) break;
    const rows = parseNwsStations(json);
    out.push(...rows);
    url = (json.features?.length ?? 0) >= 500 && json.pagination?.next && json.pagination.next !== url
      ? json.pagination.next
      : undefined;
  }
  return out;
}

/** The forecast grid's own station list for a point (`/points` → `observationStations`). */
export async function fetchNwsStationsForPoint(point: GeoPointLike, options: NwsFetchOptions = {}): Promise<StationMeta[]> {
  const points = await nwsGet<NwsStationCollection>(`${NWS_API_BASE}/points/${point.lat.toFixed(4)},${point.lng.toFixed(4)}`, options);
  const url = points?.properties?.observationStations;
  if (!url) return [];
  const list = await nwsGet<NwsStationCollection>(url, options);
  return list ? parseNwsStations(list) : [];
}

/** Latest observation for one station; null when NWS has none (404) or the document is empty. */
export async function fetchNwsLatestObservation(meta: StationMeta, options: NwsFetchOptions = {}): Promise<StationObservation | null> {
  const json = await nwsGet<NwsObservationDocument>(`${NWS_API_BASE}/stations/${encodeURIComponent(meta.sourceId)}/observations/latest`, options);
  return json ? parseNwsObservation(meta, json) : null;
}
