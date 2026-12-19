import { test } from "node:test";
import assert from "node:assert/strict";
import { NextRequest } from "next/server";
import { reportIdentity } from "./report-server";
import { parseCamReportBody } from "../cam-reports/validate";
import { POST as vote } from "../../app/api/conditions/vote/route";

const NOW = Date.UTC(2026, 8, 1, 23, 59);
const RESORT = "11111111-2222-3333-4444-555555555555";
const url = "https://www.peakcam.io/api/conditions/vote";
const headers = { "x-vercel-forwarded-for": "192.0.2.3" };
const request = (cookie = "") => new NextRequest(url, { headers: { ...headers, cookie } });

test("anonymous submissions use a short-lived server identity and a trusted ingress", async (t) => {
  const original = process.env;
  process.env = { ...original, VERCEL: "1", CAM_REPORT_SALT: "local-test-key" };
  t.after(() => { process.env = original; });
  const identity = reportIdentity(request(), NOW)!;
  assert.ok(identity);
  const response = identity.success(201);
  const cookie = response.cookies.get("__Host-peakcam-report")!;
  assert.ok(cookie.httpOnly && cookie.secure && cookie.sameSite === "lax");
  assert.equal(cookie.path, "/");
  assert.equal(cookie.maxAge, 86400);
  const token = cookie.name + "=" + cookie.value;
  const next = reportIdentity(request(token), NOW + 120_000)!;
  assert.equal(next.keys.p_session, identity.keys.p_session);
  assert.notEqual(next.keys.p_ip, identity.keys.p_ip);
  assert.equal(next.keys.p_previous_ip, identity.keys.p_ip);
  assert.equal(next.success(200).headers.has("set-cookie"), false);
  assert.notEqual(reportIdentity(request(token + "0"), NOW)!.keys.p_session, identity.keys.p_session);
  assert.notEqual(reportIdentity(request(token), NOW + 86400_000)!.keys.p_session, identity.keys.p_session);
  assert.equal(reportIdentity(new NextRequest(url, { headers: { "x-forwarded-for": "192.0.2.2" } })), null);
  assert.equal(reportIdentity(new NextRequest(url, { headers: { "x-vercel-forwarded-for": "192.0.2.2, 192.0.2.3" } })), null);
  delete process.env.CAM_REPORT_SALT;
  assert.equal(reportIdentity(request()), null);
});

test("cam reports ignore caller session IDs and accept the new widget without one", () => {
  const fields = { cam_id: RESORT, reason: "broken", resort_link_dead: false };
  const parsed = parseCamReportBody(fields);
  assert.ok(parsed.ok);
  assert.ok(!("session_id" in parsed.value));
  assert.deepEqual(parseCamReportBody({ ...fields, session_id: RESORT }), parsed);
});

test("vote uses one privileged RPC with server IDs and fails closed", async (t) => {
  const original = process.env;
  process.env = { ...original, VERCEL: "1", CAM_REPORT_SALT: "local-test-key",
    NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid", SUPABASE_SERVICE_ROLE_KEY: "test-only" };
  t.after(() => { process.env = original; });
  const send = (comment?: string) => vote(new NextRequest(url, {
    method: "POST", headers, body: JSON.stringify({
      resort_id: RESORT, session_id: RESORT, created_at: "2030-03-01", snow_quality: "ice", comment,
    }),
  }));
  let reply: boolean | null = true;
  const calls: { url: string; body: Record<string, unknown> }[] = [];
  t.mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    calls.push({ url: String(input), body: JSON.parse(String(init.body)) });
    return Response.json(reply);
  });
  assert.equal((await send("a".repeat(281))).status, 400);
  assert.equal((await send()).status, 200);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://example.invalid/rest/v1/rpc/record_condition_vote");
  assert.notEqual(calls[0].body.p_session, RESORT);
  assert.ok(!("created_at" in calls[0].body));
  reply = false;
  assert.equal((await send()).status, 429);
  reply = null;
  assert.equal((await send()).status, 503);
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  assert.equal((await send()).status, 503);
  assert.equal(calls.length, 3);
});
