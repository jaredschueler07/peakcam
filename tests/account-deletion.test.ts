import { test } from "node:test";
import assert from "node:assert/strict";
import type { SupabaseClient } from "@supabase/supabase-js";
import { deletionResponse } from "../app/api/account/deletion/deletion";

type Settings = { active?: string | null; days?: number | null; unavailable?: boolean; race?: boolean };
const origin = "https://www.peakcam.io";
const id = "a920abbe-4065-43dc-88d5-69bfc925630e";
const before = { account_id: id, processing_days: 5, requested_at: null };
const confirmation = { account_id: id, processing_days: 5, confirm: true };
const stamp = "2026-12-23T10:00:00Z";
const after = { ...before, requested_at: stamp };

function backend({ active = id, days = 5, unavailable = false, race = false }: Settings = {}) {
  let receipt: Record<string, unknown> | null = null;
  const writes: unknown[] = [];
  return {
    writes,
    create: async () => ({
      auth: { getUser: async () => ({ data: { user: active ? { id: active } : null }, error: null }) },
      from: (table: string) => {
        if (unavailable) throw new Error("private upstream message");
        const own = table === "account_deletion_requests";
        assert.ok(own || table === "account_deletion_policy");
        let inserting = false;
        let filter: string[] | undefined;
        return {
          insert(data: unknown) {
            assert.deepEqual(data, { user_id: active, processing_days: days });
            assert.ok(own);
            inserting = true;
            writes.push(data);
            return this;
          },
          select(columns: string) {
            assert.notEqual(columns, "*");
            return this;
          },
          eq(key: string, value: string) { filter = [key, value]; return this; },
          async maybeSingle() {
            if (!own) return { data: days ? { processing_days: days } : null, error: null };
            if (!inserting) {
              assert.deepEqual(filter, ["user_id", active]);
              return { data: receipt, error: null };
            }
            receipt = { user_id: active, processing_days: days, requested_at: stamp, private: "do not echo" };
            return race ? { data: null, error: { code: "23505" } } : { data: receipt, error: null };
          },
        };
      },
    }) as unknown as SupabaseClient,
  };
}
async function send(db: ReturnType<typeof backend>, data?: unknown, source = origin, type = "application/json") {
  const request = new Request(origin + "/api/account/deletion", data === undefined ? {} : {
    method: "POST", headers: { Origin: source, "Content-Type": type },
    body: typeof data === "string" ? data : JSON.stringify(data),
  });
  const response = await deletionResponse(request, db.create);
  assert.equal(response.headers.get("cache-control"), "no-store");
  return [response.status, await response.json()];
}

test("a status read has no side effects and only explicit confirmation submits", async () => {
  const db = backend();
  assert.deepEqual(await send(db), [200, before]);
  assert.equal(db.writes.length, 0);
  assert.deepEqual(await send(db, confirmation), [200, after]);
  assert.deepEqual(await send(db, confirmation), [200, after]);
  assert.deepEqual(await send(db), [200, after]);
  assert.equal(db.writes.length, 1);
});

test("two concurrent confirmations converge on the stored timestamp", async () => {
  const db = backend({ race: true });
  assert.deepEqual(await send(db, confirmation), [200, after]);
  assert.equal(db.writes.length, 1);
});

test("no cross-site, missing confirmation, invalid type or wrong-account submissions", async () => {
  const db = backend();
  for (const host of ["", "null", "https://other.example", "https://www.peakcam.io.other.example"]) {
    assert.equal((await send(db, confirmation, host))[0], 403);
  }
  assert.equal((await send(db, confirmation, origin, "text/plain"))[0], 415);
  for (const bad of [null, "bad", [], {}, { ...confirmation, confirm: false },
    { ...confirmation, confirm: "true" }, { ...confirmation, email: "a@example.invalid" }]) {
    assert.equal((await send(db, bad))[0], 400);
  }
  assert.equal((await send(db, { ...confirmation, account_id: "changed" }))[0], 409);
  assert.equal((await send(db, { ...confirmation, processing_days: 10 }))[0], 409);
  assert.deepEqual(db.writes, []);
});

test("expiry, disabled intake and upstream failure produce no receipt", async () => {
  for (const [db, expected] of [[backend({ active: null }), 401], [backend({ days: null }), 404],
    [backend({ unavailable: true }), 503]] as const) {
    for (const body of [undefined, confirmation]) {
      const [status, data] = await send(db, body);
      assert.equal(status, expected);
      assert.doesNotMatch(JSON.stringify(data), /private|account_id|requested_at/);
    }
    assert.deepEqual(db.writes, []);
  }
});

test("a missing length header does not bypass the body limit", async () => {
  const db = backend();
  const [status] = await send(db, JSON.stringify(confirmation) + " ".repeat(2048));
  assert.equal(status, 400);
  assert.deepEqual(db.writes, []);
});
