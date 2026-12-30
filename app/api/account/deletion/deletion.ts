import { isRequestDate } from "../../../account/delete/receipt";
import type { SupabaseClient } from "@supabase/supabase-js";

// Auth follows app/api/user-conditions/submit/route.ts. The account client is
// subject to RLS. Never accept a target user from the request body.
const reply = (value: unknown, status = 200) =>
  Response.json(value, { status, headers: { "Cache-Control": "no-store" } });
const unavailable = () => reply({ error: "Could not check deletion requests. Try again." }, 503);
const changed = () => reply({ error: "Review your current account and the processing time again." }, 409);
const invalid = () => reply({ error: "Confirm this request from your account." }, 400);

function days(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value > 0 && value <= 32767;
}

async function confirmationBody(request: Request) {
  const limit = 1024;
  if (Number(request.headers.get("content-length")) > limit || !request.body) return null;
  const reader = request.body.getReader();
  const payload = new Uint8Array(limit);
  let used = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (used + value.byteLength > limit) {
        await reader.cancel();
        return null;
      }
      payload.set(value, used);
      used += value.byteLength;
    }
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(payload.subarray(0, used)));
  } finally {
    reader.releaseLock();
  }
}

export async function deletionResponse(request: Request, create: () => Promise<SupabaseClient>) {
  const submit = request.method === "POST";
  let confirmation: { account_id: string; processing_days: number } | undefined;
  if (submit) {
    const origin = request.headers.get("origin");
    const site = new URL(request.url).origin;
    if (origin !== site || !["https://www.peakcam.io", "https://peakcam.io"].includes(site)) {
      return reply({ error: "Invalid request origin." }, 403);
    }
    if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "application/json") {
      return reply({ error: "Expected JSON." }, 415);
    }
    try {
      const body = await confirmationBody(request);
      if (!body || body.confirm !== true || typeof body.account_id !== "string" ||
          !days(body.processing_days) || Object.keys(body).length !== 3) return invalid();
      confirmation = body;
    } catch { return invalid(); }
  } else if (request.method !== "GET") {
    return reply({ error: "Unsupported method." }, 405);
  }

  try {
    const db = await create();
    const auth = await db.auth.getUser();
    if (auth.error && (auth.error.status ?? 0) >= 500) return unavailable();
    const id = auth.data.user?.id;
    if (auth.error || !id) return reply({ error: "Sign in to manage your account." }, 401);
    if (confirmation && confirmation.account_id !== id) return changed();

    const table = "account_deletion_requests";
    const columns = "user_id,processing_days,requested_at";
    const lookup = () => db.from(table).select(columns).eq("user_id", id).maybeSingle();
    const receipt = (row: Record<string, unknown> | null) => {
      if (!row || row.user_id !== id || !days(row.processing_days) ||
          !isRequestDate(row.requested_at)) return unavailable();
      return reply({ account_id: id, processing_days: row.processing_days, requested_at: row.requested_at });
    };
    const previous = await lookup();
    if (previous.error) return unavailable();
    if (previous.data) return receipt(previous.data);

    const policy = await db.from("account_deletion_policy").select("processing_days").maybeSingle();
    if (policy.error) return unavailable();
    if (!policy.data) return reply({ error: "Online requests are unavailable." }, 404);
    const processing = policy.data.processing_days;
    if (!days(processing)) return unavailable();
    if (!confirmation) return reply({ account_id: id, processing_days: processing, requested_at: null });
    if (processing !== confirmation.processing_days) return changed();

    const insert = await db.from(table).insert({ user_id: id, processing_days: processing }).select(columns).maybeSingle();
    if (insert.error?.code === "23505") {
      // The first of two devices won the race. Return the same receipt.
      const first = await lookup();
      return first.error ? unavailable() : receipt(first.data);
    }
    return insert.error ? unavailable() : receipt(insert.data);
  } catch { return unavailable(); }
}
