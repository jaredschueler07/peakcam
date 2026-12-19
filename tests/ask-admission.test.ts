import assert from "node:assert/strict";
import { test } from "node:test";

test("only trusted Ask sources use the bounded RPC and failures never fall back to a table insert", async (t) => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
    CAM_REPORT_SALT: "fixture-salt",
    VERCEL: "0",
  };
  for (const [key, value] of Object.entries(env)) {
    const before = process.env[key];
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
    process.env[key] = value;
  }
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push(new Request(input, init));
    return Response.json({ message: "fixture failure" }, { status: 403 });
  });
  const { hashClientIp } = await import("../lib/ask/http");
  const { productionDataSource } = await import("../lib/mcp/data");
  const req = (headers: Record<string, string>) => new Request("https://fixture.invalid/ask", { headers });
  const platform = { "x-vercel-forwarded-for": "192.0.2.1" };
  assert.equal(hashClientIp(req(platform)), null);
  process.env.VERCEL = "1";
  assert.equal(hashClientIp(req({ "x-forwarded-for": "192.0.2.1", "x-real-ip": "192.0.2.1" })), null);
  assert.equal(hashClientIp(req({ "x-vercel-forwarded-for": "bad" })), null);
  const ipHash = hashClientIp(req(platform));
  assert.match(ipHash!, /^[a-f0-9]{32}$/);
  const log = productionDataSource.logUnmatchedQuestion!;
  const signal = AbortSignal.timeout(1000);
  await log({ question: "ignored", ipHash: null, via: "api" }, signal);
  assert.equal(calls.length, 0);
  await log({ question: "sample", ipHash, via: "api" }, signal);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://fixture.invalid/rest/v1/rpc/record_unmatched_question");
  assert.deepEqual(await calls[0].json(), { p_question: "sample", p_source: ipHash, p_via: "api" });
});
