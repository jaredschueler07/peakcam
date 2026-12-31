import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { hashToken, issueToken } from "./capabilities";
import {
  LEGACY_UNSUBSCRIBE_UNTIL, findLegacySubscriber, isLegacyManageToken, maskEmail, unsubscribeLegacy,
} from "./legacy-unsubscribe";

const legacy = "b".repeat(64);
const during = Date.parse("2026-12-24T18:00:00Z");
const after = LEGACY_UNSUBSCRIBE_UNTIL;
const originalFetch = globalThis.fetch;
afterEach(() => { globalThis.fetch = originalFetch; });

test("only bare 64-hex tokens count as old email links", () => {
  assert.ok(isLegacyManageToken(legacy));
  for (const token of ["m_" + legacy, issueToken("f"), issueToken("c"), legacy.slice(1), legacy.toUpperCase(), undefined, 7]) {
    assert.equal(isLegacyManageToken(token), false);
  }
});

test("the grace period ends at the end of Jan 22 Central time", () => {
  assert.equal(new Date(LEGACY_UNSUBSCRIBE_UNTIL).toISOString(), "2027-01-23T06:00:00.000Z");
});

test("an old link finds its subscriber by the feed hash and shows only a masked address", async () => {
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    assert.equal(init?.method, undefined);
    assert.ok(path.includes("feed_token_hash=eq." + hashToken(legacy)));
    assert.ok(!path.includes("manage_token") && !path.includes(legacy));
    return Response.json([{ id: "s1", email: "skier@example.com" }]);
  };
  assert.deepEqual(await findLegacySubscriber(legacy, during), { id: "s1", maskedEmail: "s***@example.com" });
});

test("old links do nothing once the grace period is over, or for other token kinds", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error("unexpected fetch"); };
  assert.equal(await findLegacySubscriber(legacy, after), null);
  assert.equal(await unsubscribeLegacy(legacy, after), false);
  for (const token of ["m_" + legacy, issueToken("f"), issueToken("c")]) {
    assert.equal(await findLegacySubscriber(token, during), null);
    assert.equal(await unsubscribeLegacy(token, during), false);
  }
  assert.equal(calls, 0);
});

test("unsubscribing deletes only the row whose feed hash matches", async () => {
  const rows = new Map([[hashToken(legacy), "s1"], [hashToken("c".repeat(64)), "s2"]]);
  globalThis.fetch = async (input, init) => {
    assert.equal(init?.method, "DELETE");
    const hash = String(input).match(/feed_token_hash=eq\.([a-f0-9]{64})/)?.[1] ?? "";
    const id = rows.get(hash);
    rows.delete(hash);
    return Response.json(id ? [{ id }] : []);
  };
  assert.equal(await unsubscribeLegacy(legacy, during), true);
  assert.deepEqual([...rows.values()], ["s2"]);
  assert.equal(await unsubscribeLegacy(legacy, during), false);
});

test("a failed lookup or delete throws instead of reading as expired", async () => {
  globalThis.fetch = async () => new Response("down", { status: 503 });
  await assert.rejects(findLegacySubscriber(legacy, during));
  await assert.rejects(unsubscribeLegacy(legacy, during));
});

test("masking keeps the domain and the first letter", () => {
  assert.equal(maskEmail("jared@gmail.com"), "j***@gmail.com");
  assert.equal(maskEmail("not-an-email"), "your address");
});
