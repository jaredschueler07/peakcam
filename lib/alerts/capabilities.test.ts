import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { hashToken, isConfirmationToken, isFeedToken, issueToken } from "./capabilities";
import { confirmMail, recipientBucket, reserveMail, sourceBucket } from "./mail-admission";
import { feedUrlsFor, findFeedSubscriber, findSubscriberByToken } from "./manage";
import { DELETE as unsubscribe } from "../../app/api/alerts/unsubscribe/route";
import { GET as manage } from "../../app/api/alerts/manage/route";
import { POST as changeFeed } from "../../app/api/alerts/feed-token/route";

const legacy = "a".repeat(64);
const management = "m_" + legacy;
const originalFetch = globalThis.fetch;
const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey;
});

const issueRequest = (token: string, action = "rotate") =>
  new NextRequest("https://peakcam.test/api/alerts/feed-token", {
    method: "POST", body: JSON.stringify({ token, action }),
  });

test("legacy, confirmation and feed URLs never authorize management or deletion", async () => {
  let calls = 0;
  globalThis.fetch = async () => { calls++; throw Error("unexpected fetch"); };
  for (const token of [legacy, issueToken("f"), issueToken("c")]) {
    assert.equal(await findSubscriberByToken(token), null);
    assert.equal((await manage(new NextRequest("https://peakcam.test/api/alerts/manage?token=" + token))).status, 404);
    assert.equal((await unsubscribe(new NextRequest("https://peakcam.test/api/alerts/unsubscribe?token=" + token))).status, 400);
    assert.equal((await changeFeed(issueRequest(token))).status, 400);
  }
  assert.equal(await findFeedSubscriber(management), null);
  assert.equal(await findFeedSubscriber(issueToken("c")), null);
  assert.throws(() => feedUrlsFor(management));
  assert.equal(await confirmMail(legacy), null);
  assert.equal(calls, 0);
});

test("feed rotation saves only a digest and revocation disables both reader URLs", async () => {
  let stored: string | null = hashToken(legacy);
  globalThis.fetch = async (input, init) => {
    const path = String(input);
    if (init?.method === "PATCH") {
      assert.ok(path.includes("manage_token=eq." + management + "&select=id"));
      const change = JSON.parse(String(init.body));
      assert.deepEqual(Object.keys(change), ["feed_token_hash"]);
      stored = change.feed_token_hash;
      return Response.json([{ id: "s" }]);
    }
    assert.ok(path.includes("&select=id,created_at&limit=1"));
    assert.ok(!path.includes("email") && !path.includes("manage_token"));
    return Response.json(stored && path.includes("feed_token_hash=eq." + stored) ? [{ id: "s" }] : []);
  };
  assert.equal((await findFeedSubscriber(legacy))?.id, "s");
  const rotation = await changeFeed(issueRequest(management));
  assert.match(rotation.headers.get("cache-control")!, /no-store/);
  const { feeds } = await rotation.json();
  const token = feeds.atom.split("/").at(-1);
  assert.ok(isFeedToken(token) && token.startsWith("f_"));
  assert.equal(feeds.ics, feeds.atom + "?format=ics");
  assert.equal(stored, hashToken(token));
  assert.equal(await findFeedSubscriber(legacy), null);
  assert.equal((await findFeedSubscriber(token))?.id, "s");
  await changeFeed(issueRequest(management, "revoke"));
  assert.equal(stored, null);
  assert.equal(await findFeedSubscriber(token), null);
});

test("mail admission normalizes recipient aliases and only trusts platform source headers", () => {
  assert.equal(recipientBucket(" First.Last+tag@GoogleMail.com "), "firstlast@gmail.com");
  assert.equal(recipientBucket("FIRST.LAST+tag@example.org"), "first.last@example.org");
  const headers = new Headers({ "x-forwarded-for": "192.0.2.1", "x-real-ip": "192.0.2.2" });
  assert.equal(sourceBucket(headers, true), "unknown");
  headers.set("x-vercel-forwarded-for", "192.0.2.3");
  assert.equal(sourceBucket(headers, false), "unknown");
  assert.equal(sourceBucket(headers, true), "192.0.2.3");
  headers.set("x-vercel-forwarded-for", "192.0.2.3, 192.0.2.4");
  assert.equal(sourceBucket(headers, true), "unknown");
});

test("mail RPC passes digests, uses a stable key per time window and fails closed", async (t) => {
  t.mock.method(Date, "now", () => 10_000_000);
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only";
  const requests: Record<string, string>[] = [];
  let response: unknown = [{ existing_token: null }];
  globalThis.fetch = async (_input, init) => {
    requests.push(JSON.parse(String(init?.body)));
    return Response.json(response);
  };
  const reserve = (email = "a@gmail.com") => reserveMail(email, [], new Headers());
  const pending = await reserve("a+ski@gmail.com");
  assert.ok(pending && !pending.existing && isConfirmationToken(pending.token));
  assert.equal(requests[0].p_email, "a+ski@gmail.com");
  assert.equal(requests[0].p_confirmation_hash, hashToken(pending.token));
  assert.match(requests[0].p_source_hash, /^[a-f0-9]{64}$/);
  response = [{ existing_token: management }];
  const existing = await reserve();
  assert.ok(existing?.existing);
  assert.equal(existing.token, management);
  assert.equal(pending.idempotencyKey, existing.idempotencyKey);
  assert.ok(!existing.idempotencyKey.includes("@"));
  response = [];
  assert.equal(await reserve(), null);
  response = [{ existing_token: legacy }];
  await assert.rejects(reserve(), /Invalid alert mail reservation/);
  response = management;
  assert.equal(await confirmMail(pending.token), management);
  assert.deepEqual(requests.at(-1), { p_confirmation_hash: hashToken(pending.token) });
});
