/**
 * Shared runtime for the Node/tsx operational scripts: the `.env` loader, the
 * Supabase REST header builder, `sleep`, and the read-only pagination,
 * batching and bounded-response helpers. Zero third-party dependencies so
 * both plain `.mjs` and `tsx` `.ts` scripts can import it.
 */

import fs from "node:fs";

/**
 * Parse a `KEY=value` file into `env`. A missing file is not an error, `#`
 * lines and lines without `=` are skipped, one pair of surrounding quotes is
 * stripped, and a key already present in `env` is never overwritten — so the
 * shell (or launchd) wins over the file, and the first file loaded wins over
 * the next.
 * @param {string} filePath
 * @param {Record<string, string | undefined>} [env]
 * @returns {void}
 */
export function loadEnv(filePath, env = process.env) {
  if (!fs.existsSync(filePath)) return;
  for (const line of fs.readFileSync(filePath, "utf-8").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eq = trimmed.indexOf("=");
    if (eq === -1) continue;
    const key = trimmed.slice(0, eq).trim();
    const val = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
    if (key && !(key in env)) env[key] = val;
  }
}

/**
 * Headers for a Supabase REST (PostgREST / Storage) request made with `key`
 * (anon or service-role). `json: true` adds the JSON content type a write needs.
 * @param {string} key
 * @param {{ json?: boolean }} [options]
 * @returns {Record<string, string>}
 */
export function supabaseHeaders(key, { json = false } = {}) {
  /** @type {Record<string, string>} */
  const headers = { apikey: key, Authorization: `Bearer ${key}` };
  if (json) headers["Content-Type"] = "application/json";
  return headers;
}

/**
 * @param {number} ms
 * @returns {Promise<void>}
 */
export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export const POSTGREST_PAGE_SIZE = 1000;

/**
 * Split `items` into fixed-size slices for PostgREST `in.(...)` / Storage deletes.
 * @template T
 * @param {readonly T[]} items
 * @param {number} [size]
 * @returns {T[][]}
 */
export function chunkArray(items, size = 100) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(items.slice(i, i + size));
  }
  return out;
}

/**
 * Fetch every page from a PostgREST endpoint that supports `limit` & `offset`.
 * Callers MUST pass a deterministic `order=...` in `pathAndQuery` (or have a
 * deterministic order column) and omit `limit`/`offset` from `pathAndQuery`.
 * @template T
 * @param {string} supabaseUrl
 * @param {string} pathAndQuery
 * @param {Record<string, string>} headers
 * @param {{ pageSize?: number; maxPages?: number; timeoutMs?: number; fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<T[]>}
 */
export async function fetchPagedRest(
  supabaseUrl,
  pathAndQuery,
  headers,
  { pageSize = POSTGREST_PAGE_SIZE, maxPages = 100, timeoutMs = 30_000, fetchImpl = fetch } = {},
) {
  const out = [];
  const sep = pathAndQuery.includes("?") ? "&" : "?";
  for (let page = 0; page < maxPages; page++) {
    const offset = page * pageSize;
    const url = `${supabaseUrl}/rest/v1/${pathAndQuery}${sep}limit=${pageSize}&offset=${offset}`;
    const res = await fetchImpl(url, {
      headers,
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) {
      const body = await res.text().catch(() => "");
      throw new Error(`Supabase GET ${pathAndQuery.split("?")[0]} failed (${res.status}): ${body.slice(0, 200)}`);
    }
    const rows = await res.json();
    if (!Array.isArray(rows)) {
      throw new Error(`Supabase GET ${pathAndQuery.split("?")[0]} expected array response`);
    }
    out.push(...rows);
    if (rows.length < pageSize) break;
  }
  return out;
}

/**
 * Read a response as UTF-8 up to the byte cap. Latin-1 preserves exact bytes
 * for fixed binary formats without using an unbounded arrayBuffer read.
 * Throws when `throwOnOverflow` is true, or returns the bounded prefix when false.
 * @param {Response} res
 * @param {{ maxBytes?: number; throwOnOverflow?: boolean; encoding?: "utf8" | "latin1" }} [options]
 * @returns {Promise<string>}
 */
export async function readTextCapped(
  res,
  { maxBytes = 2 * 1024 * 1024, throwOnOverflow = false, encoding = "utf8" } = {},
) {
  if (!res.body) {
    if (encoding === "latin1") return "";
    const text = await res.text();
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes <= maxBytes) return text;
    if (throwOnOverflow) throw new Error(`Response exceeded ${maxBytes} byte limit`);
    return Buffer.from(text, "utf8").subarray(0, maxBytes).toString("utf8");
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value || value.byteLength === 0) continue;
      if (total + value.byteLength > maxBytes) {
        if (throwOnOverflow) {
          throw new Error(`Response exceeded ${maxBytes} byte limit`);
        }
        const remaining = maxBytes - total;
        if (remaining > 0) chunks.push(value.subarray(0, remaining));
        break;
      }
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  return Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString(encoding);
}
