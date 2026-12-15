/**
 * seed-resort-openings.mjs
 * ────────────────────────
 * Zero-dependency seeder for the `resort_openings` table (migration 020).
 * Requires ONLY Node.js 18+ (no npm install needed).
 *
 * Usage:
 *   node scripts/seed-resort-openings.mjs        # or: npm run seed-openings
 *
 * Reads:  .env.local, data/resort-openings.csv
 * Writes: Supabase resort_openings (upsert on resort_id, service-role key)
 *
 * The CSV is keyed by resort slug; this script resolves slugs to resort ids
 * with one read and makes the table mirror the file. Re-running is safe: an
 * existing row is overwritten with the CSV's values (merge-duplicates), and
 * every row whose resort is no longer in the CSV is DELETED — so the CSV is
 * the source of truth in both directions: edit it, re-run, done. To retract
 * a date, delete the resort's line (a line with all three dates empty is
 * rejected instead; the page shows TBA for a resort with no row). A slug
 * that does not exist in `resorts` is reported and skipped, never guessed.
 * A CSV that yields no valid rows changes nothing — that is a mistake, not
 * an instruction to empty the table.
 *
 * Only `confirmed_open` triggers an opening-day email (see migration 020),
 * so a projection must stay in `projected_open` until the resort announces —
 * and a retracted announcement must leave the CSV, or the cron still mails.
 *
 * Migration 038 changes that: once resort_openings has `verified_open`, a
 * confirmed date only says what the resort announced, and the site opens a
 * resort (and mails its subscribers) on `verified_open`, the first day public
 * skiing was actually seen. The CSV may then carry an optional eighth column,
 * `verified_open`, for a first public day a person verified (a day-of check
 * or an audit), which matters most for resorts with no lift feed, and an
 * optional ninth, `verified_open_basis`: empty or `first_day` for the exact
 * first day, `open_by` when the evidence shows public skiing by that day but
 * not the first day (shown as "open since at least", never mailed). Rows are
 * written with verified_open_source `day_of_check`. A filled
 * cell is written with its own PATCH and an evidence line naming the CSV;
 * an EMPTY cell leaves the database's verified_open alone, so a day the lift
 * feed verified (scripts/operator-sync.ts) is never erased by a re-seed. A
 * verified day after today is rejected: that is an announcement, not a
 * verification. When a verified day is today, the seed asks the site to send
 * that day's opening emails (POST /api/alerts/feed-openings, Bearer
 * CRON_SECRET), which re-reads everything and dedupes season-wide.
 */

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { loadEnv } from "./rest-helpers.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

// ─── Load .env.local manually (no dotenv package) ────────────────────────────


loadEnv(path.join(ROOT, ".env.local"));
loadEnv(path.join(ROOT, ".env"));

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL;
const SERVICE_KEY  = process.env.SUPABASE_SERVICE_ROLE_KEY;
const CRON_SECRET  = process.env.CRON_SECRET;
const SITE_URL     = "https://www.peakcam.io";

// ─── CSV parser (same shape as import-resorts-standalone.mjs) ────────────────

export function parseCsv(raw) {
  const lines = raw.split(/\r?\n/).filter((l) => l.trim());
  if (lines.length < 2) return [];

  const headers = splitCsvLine(lines[0]);
  return lines.slice(1).map((line) => {
    const values = splitCsvLine(line);
    const obj = {};
    headers.forEach((h, i) => {
      obj[h.trim()] = (values[i] ?? "").trim();
    });
    return obj;
  });
}

function splitCsvLine(line) {
  // Handle quoted fields with commas and RFC-4180 doubled quotes inside
  const result = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === "," && !inQuotes) {
      result.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  result.push(current);
  return result;
}

// ─── Row validation ──────────────────────────────────────────────────────────

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const DATE_COLUMNS = ["projected_open", "confirmed_open", "closing_date"];

/** "" → null; a valid YYYY-MM-DD calendar day passes (rejects Feb 30 / month 13); anything else throws. */
export function toDateOrNull(value, column, slug) {
  if (value === "" || value === undefined) return null;
  if (!ISO_DAY_RE.test(value)) {
    throw new Error(`${slug}: ${column} "${value}" is not a YYYY-MM-DD date`);
  }
  const d = new Date(`${value}T00:00:00Z`);
  if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== value) {
    throw new Error(`${slug}: ${column} "${value}" is not a YYYY-MM-DD date`);
  }
  return value;
}

/** The resort_openings row for one CSV line; throws on a malformed date or an empty slug. */
export function toOpeningRecord(resortId, row) {
  const slug = row.slug;
  if (!slug) throw new Error("CSV row has no slug");
  const record = {
    resort_id: resortId,
    season: row.season || "2026-27",
    source_url: row.source_url || null,
    notes: row.notes || null,
    updated_at: new Date().toISOString(),
  };
  for (const column of DATE_COLUMNS) {
    record[column] = toDateOrNull(row[column], column, slug);
  }
  if (!record.projected_open && !record.confirmed_open && !record.closing_date) {
    throw new Error(`${slug}: row has no projected_open, confirmed_open or closing_date — delete the line instead; the seed retires its row and the page shows TBA`);
  }
  return record;
}

/**
 * The verified first public day a CSV line records (migration 038), or null
 * when the line has no `verified_open` cell or leaves it empty. Throws on a
 * malformed date and on a day after `today`: a date that has not happened
 * yet is an announcement and belongs in confirmed_open.
 */
export function toVerifiedOpening(row, today) {
  const day = toDateOrNull(row.verified_open, "verified_open", row.slug);
  if (day === null) return null;
  if (day > today) {
    throw new Error(`${row.slug}: verified_open ${day} is after today (${today}) — a future day is an announcement; put it in confirmed_open`);
  }
  if (row.closing_date && day > row.closing_date) {
    throw new Error(`${row.slug}: verified_open ${day} is after its closing_date ${row.closing_date}`);
  }
  const basis = (row.verified_open_basis ?? "").trim() || "first_day";
  if (basis !== "first_day" && basis !== "open_by") {
    throw new Error(`${row.slug}: verified_open_basis "${basis}" must be first_day or open_by (empty means first_day)`);
  }
  const source = row.source_url ? ` (source: ${row.source_url})` : "";
  const what = basis === "open_by" ? "Public skiing seen open by this day (first day unknown)" : "First public day";
  return {
    verified_open: day,
    verified_open_basis: basis,
    verified_open_source: "day_of_check",
    verified_open_evidence: `${what}, verified by a person, recorded in data/resort-openings.csv${source}`,
  };
}

/**
 * PostgREST filter matching every `resort_openings` row whose resort is NOT
 * among `resortIds` — the rows the CSV no longer vouches for. Quoting as in
 * fetchResortIds: each id quoted and encoded on its own, commas left raw.
 */
export function retiredRowsFilter(resortIds) {
  if (resortIds.length === 0) throw new Error("retiredRowsFilter: refusing to match every row");
  const inList = resortIds.map((id) => encodeURIComponent(`"${String(id).replace(/["\\]/g, "")}"`)).join(",");
  return `resort_id=not.in.(${inList})`;
}

// ─── Supabase REST helpers ───────────────────────────────────────────────────

function serviceHeaders(extra = {}) {
  return {
    "Content-Type": "application/json",
    "apikey": SERVICE_KEY,
    "Authorization": `Bearer ${SERVICE_KEY}`,
    ...extra,
  };
}

async function fetchResortIds(slugs) {
  // Same quoting as lib/alerts/service-fetch.ts inList: each value quoted and
  // encoded on its own, commas left raw for PostgREST's in.(…) operand.
  const out = new Map();
  for (let i = 0; i < slugs.length; i += 100) {
    const chunk = slugs.slice(i, i + 100);
    const inList = chunk.map((s) => encodeURIComponent(`"${s.replace(/["\\]/g, "")}"`)).join(",");
    const url = `${SUPABASE_URL}/rest/v1/resorts?slug=in.(${inList})&select=id,slug`;
    const res = await fetch(url, { headers: serviceHeaders(), signal: AbortSignal.timeout(30_000) });
    if (!res.ok) {
      throw new Error(`Supabase resorts lookup failed (${res.status}): ${await res.text()}`);
    }
    for (const r of await res.json()) out.set(r.slug, r.id);
  }
  return out;
}

/** Writes one verified first public day; false when migration 038 is not applied. */
async function storeVerifiedOpening(resortId, verified) {
  const url = `${SUPABASE_URL}/rest/v1/resort_openings?resort_id=eq.${encodeURIComponent(resortId)}`;
  const res = await fetch(url, {
    method: "PATCH",
    headers: serviceHeaders({ Prefer: "return=minimal" }),
    body: JSON.stringify({ ...verified, updated_at: new Date().toISOString() }),
  });
  if (res.ok) return true;
  const body = await res.text();
  if (res.status === 400 && (body.includes("42703") || body.includes("verified_open"))) return false;
  throw new Error(`Supabase resort_openings verified_open update failed (${res.status}): ${body}`);
}

/** Asks the site to send today's opening emails; the route re-reads and dedupes, so a repeat is harmless. */
async function requestOpeningEmails(slugs) {
  if (!CRON_SECRET) {
    console.log(`    Opening emails for ${slugs.join(", ")} not requested: CRON_SECRET is not set. The 13:00 UTC cron mails a day verified before it runs.`);
    return;
  }
  try {
    const res = await fetch(`${SITE_URL}/api/alerts/feed-openings`, {
      method: "POST",
      headers: { Authorization: `Bearer ${CRON_SECRET}` },
      signal: AbortSignal.timeout(70_000),
    });
    console.log(`    Opening emails for ${slugs.join(", ")}: ${res.status} ${(await res.text()).slice(0, 300)}`);
  } catch (err) {
    console.error(`    Opening emails request failed: ${err instanceof Error ? err.message : err}`);
  }
}

async function upsertOpenings(records) {
  // ?on_conflict= is required by Supabase REST API for upsert to work
  const url = `${SUPABASE_URL}/rest/v1/resort_openings?on_conflict=resort_id`;
  const res = await fetch(url, {
    method: "POST",
    headers: serviceHeaders({ Prefer: "resolution=merge-duplicates,return=representation" }),
    body: JSON.stringify(records),
  });
  if (!res.ok) {
    throw new Error(`Supabase resort_openings upsert failed (${res.status}): ${await res.text()}`);
  }
  return res.json();
}

/** Deletes every row not in `keepResortIds`; returns the deleted rows' resort ids. */
async function deleteRetiredOpenings(keepResortIds) {
  const url = `${SUPABASE_URL}/rest/v1/resort_openings?${retiredRowsFilter(keepResortIds)}&select=resort_id`;
  const res = await fetch(url, {
    method: "DELETE",
    headers: serviceHeaders({ Prefer: "return=representation" }),
  });
  if (!res.ok) {
    throw new Error(`Supabase resort_openings delete failed (${res.status}): ${await res.text()}`);
  }
  const rows = await res.json();
  return rows.map((r) => r.resort_id);
}

// ─── Main ────────────────────────────────────────────────────────────────────

async function main() {
  if (!SUPABASE_URL || !SERVICE_KEY) {
    console.error(
      "\n❌  Missing env vars.\n" +
      "    Set NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY in .env.local\n"
    );
    process.exit(1);
  }

  const csvPath = path.join(ROOT, "data/resort-openings.csv");
  if (!fs.existsSync(csvPath)) {
    console.error("❌  data/resort-openings.csv not found");
    process.exit(1);
  }

  console.log("\n🏔  PeakCam — Resort opening dates seed");
  console.log("─────────────────────────────────────────────");
  console.log(`    Supabase: ${SUPABASE_URL}`);

  const rows = parseCsv(fs.readFileSync(csvPath, "utf-8"));
  console.log(`\n📅 Openings: ${rows.length} rows in CSV`);

  const seen = new Set();
  for (const row of rows) {
    if (seen.has(row.slug)) throw new Error(`Duplicate slug in CSV: "${row.slug}"`);
    seen.add(row.slug);
  }

  const slugToId = await fetchResortIds(rows.map((r) => r.slug));
  const unknown = rows.filter((r) => !slugToId.has(r.slug)).map((r) => r.slug);
  if (unknown.length > 0) {
    console.warn(`  ⚠  Skipped unknown slugs (not in resorts): ${unknown.join(", ")}`);
  }

  const records = rows
    .filter((r) => slugToId.has(r.slug))
    .map((r) => toOpeningRecord(slugToId.get(r.slug), r));
  // Validate every verified day before writing anything.
  const today = new Date().toISOString().slice(0, 10);
  const verified = rows
    .filter((r) => slugToId.has(r.slug))
    .map((r) => ({ slug: r.slug, resortId: slugToId.get(r.slug), value: toVerifiedOpening(r, today) }))
    .filter((v) => v.value !== null);

  if (records.length === 0) {
    console.warn("  ⚠  No opening records to upsert — leaving the table untouched.");
    return;
  }

  const data = await upsertOpenings(records);
  const confirmed = data.filter((d) => d.confirmed_open).length;
  const projected = data.filter((d) => !d.confirmed_open && d.projected_open).length;
  const closing = data.filter((d) => d.closing_date).length;
  console.log(`✅  ${data.length} rows upserted — ${confirmed} confirmed, ${projected} projected, ${closing} with a closing date.`);

  if (verified.length > 0) {
    let stored = 0;
    for (const v of verified) {
      if (!(await storeVerifiedOpening(v.resortId, v.value))) {
        console.warn(`  ⚠  verified_open not written: migration 038 is not applied (${verified.length} verified days in the CSV).`);
        break;
      }
      stored++;
    }
    if (stored > 0) console.log(`✅  ${stored} verified first public day${stored === 1 ? "" : "s"} written.`);
    // A resort's local today can be the UTC day either side; the route checks each resort's own day.
    // Only a first day can be mailed, and the route mails it only on that resort-local day itself, so an
    // older day recorded after the fact (an audit) never sends anything.
    const nearToday = verified.filter(
      (v) => v.value.verified_open_basis === "first_day" && Math.abs(Date.parse(v.value.verified_open) - Date.parse(today)) <= 86_400_000,
    );
    if (stored === verified.length && nearToday.length > 0) await requestOpeningEmails(nearToday.map((v) => v.slug));
  }

  // Mirror the file: a resort dropped from the CSV loses its row, so a
  // retracted "confirmed" date cannot linger in prod and mail its subscribers.
  const retired = await deleteRetiredOpenings(records.map((r) => r.resort_id));
  if (retired.length > 0) {
    console.log(`🗑  ${retired.length} row${retired.length === 1 ? "" : "s"} retired (resort no longer in the CSV): ${retired.join(", ")}`);
  } else {
    console.log("    No rows to retire — the table already mirrors the CSV.");
  }
  console.log("\n    /opening-dates revalidates within the hour (ISR 3600); the opening-day cron reads confirmed_open live.\n");
}

// Only run main() when this file is executed directly, not when imported by a
// test — an import must never have the side effect of writing to the live DB.
const isDirectRun =
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error("\n❌  Fatal error:", err.message);
    process.exit(1);
  });
}
