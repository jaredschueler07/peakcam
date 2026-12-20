import { test } from "node:test";
import assert from "node:assert";
import { handleSubscribe, type SubscribeDeps } from "./subscribe-core";

import type { Preference } from "./mail-admission";

const RESORTS = [
  { id: "r-alta", name: "Alta" },
  { id: "r-brighton", name: "Brighton" },
];

interface Calls {
  pending: string[];
  prefs: Preference[];
  welcome: Array<{ email: string; confirmationToken: string }>;
  manageLink: Array<{ email: string; manageToken: string }>;
}

function makeDeps(existing: { manage_token: string } | null): { deps: SubscribeDeps; calls: Calls } {
  const calls: Calls = { pending: [], prefs: [], welcome: [], manageLink: [] };
  const deps: SubscribeDeps = {
    async reserve(email, prefs) {
      if (!existing) {
        calls.pending.push(email);
        calls.prefs.push(...prefs);
      }
      return { existing: !!existing, token: existing?.manage_token ?? "confirm", idempotencyKey: "dedup" };
    },
    async findActiveResorts(ids) {
      return RESORTS.filter((r) => ids.includes(r.id));
    },
    async sendWelcomeEmail(p) {
      calls.welcome.push({ email: p.email, confirmationToken: p.confirmationToken });
    },
    async sendManageLinkEmail(p) {
      calls.manageLink.push(p);
    },
    logError() {},
  };
  return { deps, calls };
}

const NEW_BODY = {
  email: "New.Skier@Example.com",
  resort_ids: ["r-alta", "r-brighton"],
  thresholds: { "r-alta": 12 },
};

test("a new email reserves pending preferences and sends a confirmation", async () => {
  const { deps, calls } = makeDeps(null);
  const result = await handleSubscribe(NEW_BODY, deps);

  assert.strictEqual(result.status, 200);
  assert.deepStrictEqual(calls.pending, ["new.skier@example.com"]);
  assert.deepStrictEqual(calls.prefs, [
    { resort_id: "r-alta", threshold_inches: 12, opening_day: false },
    { resort_id: "r-brighton", threshold_inches: 6, opening_day: false },
  ]);
  assert.deepStrictEqual(calls.welcome, [{ email: "new.skier@example.com", confirmationToken: "confirm" }]);
  assert.strictEqual(calls.manageLink.length, 0);
});

test("opening_alerts: true stamps opening_day on every preference row; absent means off", async () => {
  const { deps, calls } = makeDeps(null);
  await handleSubscribe({ ...NEW_BODY, opening_alerts: true }, deps);
  assert.deepStrictEqual(
    calls.prefs.map((p) => p.opening_day),
    [true, true]
  );

  const { deps: plainDeps, calls: plainCalls } = makeDeps(null);
  await handleSubscribe({ ...NEW_BODY, opening_alerts: false }, plainDeps);
  assert.deepStrictEqual(plainCalls.prefs.map((p) => p.opening_day), [false, false]);
});

test("opening_alerts must be a real boolean — strings are rejected before any lookup", async () => {
  let lookups = 0;
  const deps: SubscribeDeps = {
    ...makeDeps(null).deps,
    async findActiveResorts(ids) {
      lookups++;
      return RESORTS.filter((r) => ids.includes(r.id));
    },
  };
  for (const opening_alerts of ["true", 1, "yes"]) {
    const result = await handleSubscribe({ ...NEW_BODY, opening_alerts }, deps);
    assert.strictEqual(result.status, 400, JSON.stringify(opening_alerts));
    assert.match(String(result.body.error), /opening_alerts/);
  }
  assert.strictEqual(lookups, 0);
  // null is treated the same as absent.
  assert.strictEqual((await handleSubscribe({ ...NEW_BODY, opening_alerts: null }, deps)).status, 200);
});

test("an existing email is never mutated — no create, no preference writes", async () => {
  const existing = {
    manage_token: "tok-victim",
  };
  const { deps, calls } = makeDeps(existing);

  const result = await handleSubscribe(
    { email: "victim@example.com", resort_ids: ["r-alta"], thresholds: { "r-alta": 1 } },
    deps
  );

  assert.strictEqual(result.status, 200);
  assert.deepStrictEqual(calls.pending, []);
  assert.deepStrictEqual(calls.prefs, []);
  assert.strictEqual(calls.welcome.length, 0);
  // The manage link goes to the subscriber's own address, not to anything the
  // caller supplied.
  assert.deepStrictEqual(calls.manageLink, [
    { email: "victim@example.com", manageToken: "tok-victim", idempotencyKey: "dedup" },
  ]);
});

test("the response is byte-identical for a new and an existing address", async () => {
  const { deps: newDeps } = makeDeps(null);
  const { deps: existingDeps } = makeDeps({
    manage_token: "tok-1",
  });

  const forNew = await handleSubscribe(NEW_BODY, newDeps);
  const forExisting = await handleSubscribe(
    { email: "taken@example.com", resort_ids: ["r-alta"] },
    existingDeps
  );

  assert.strictEqual(forNew.status, forExisting.status);
  assert.deepStrictEqual(forNew.body, forExisting.body);
  assert.equal(JSON.stringify(forNew.body), JSON.stringify(forExisting.body));
  // and it discloses nothing about the stored subscription
  assert.deepStrictEqual(Object.keys(forNew.body).sort(), ["message", "ok"]);
});

test("suppression never sends either email and does not disclose the limit", async () => {
  const { deps, calls } = makeDeps(null);
  deps.reserve = async () => null;
  const result = await handleSubscribe(NEW_BODY, deps);
  assert.deepStrictEqual(result, await handleSubscribe(NEW_BODY, makeDeps(null).deps));
  assert.deepStrictEqual(calls.welcome, []);
  assert.deepStrictEqual(calls.manageLink, []);
});

test("an unavailable mail gate fails closed", async () => {
  const { deps, calls } = makeDeps(null);
  deps.reserve = async () => { throw new Error("database error"); };
  await assert.rejects(handleSubscribe(NEW_BODY, deps), /database error/);
  assert.deepStrictEqual(calls.welcome, []);
  assert.deepStrictEqual(calls.manageLink, []);
});

test("validation rejects bad input before any lookup", async () => {
  const { deps } = makeDeps(null);
  assert.strictEqual((await handleSubscribe({}, deps)).status, 400);
  assert.strictEqual((await handleSubscribe({ email: "a@b.co" }, deps)).status, 400);
  assert.strictEqual(
    (await handleSubscribe({ email: "nope", resort_ids: ["r-alta"] }, deps)).status,
    400
  );
  assert.strictEqual(
    (await handleSubscribe({ email: "a@b.co", resort_ids: ["ghost"] }, deps)).status,
    400
  );
});

test("unknown resort ids fail identically for new and existing addresses", async () => {
  const { deps: newDeps } = makeDeps(null);
  const { deps: existingDeps } = makeDeps({
    manage_token: "t",
  });
  const body = { email: "a@b.co", resort_ids: ["ghost"] };

  const forNew = await handleSubscribe(body, newDeps);
  const forExisting = await handleSubscribe(body, existingDeps);
  assert.strictEqual(forNew.status, forExisting.status);
  assert.deepStrictEqual(forNew.body, forExisting.body);
  assert.equal(JSON.stringify(forNew.body), JSON.stringify(forExisting.body));
});

test("thresholds are clamped to 1-48", async () => {
  const { deps, calls } = makeDeps(null);
  await handleSubscribe(
    {
      email: "a@b.co",
      resort_ids: ["r-alta", "r-brighton"],
      thresholds: { "r-alta": 9999, "r-brighton": -5 },
    },
    deps
  );
  assert.deepStrictEqual(
    calls.prefs.map((p) => p.threshold_inches),
    [48, 1]
  );
});
