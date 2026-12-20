import { test } from "node:test";
import assert from "node:assert/strict";
import { GET } from "../app/media/timelapses/[...path]/route";
import { publicTimelapseUrl } from "../lib/cam-timelapse";

test("timelapse delivery checks current rights again for every byte range", async t => {
  const cam = "00000000-1111-2222-3333-444444444444";
  const path = ["alta", cam, "24h.mp4"];
  const params = Promise.resolve({ path });
  const url = publicTimelapseUrl(path.join("/"));
  const req = new Request(url, { headers: { range: "bytes=0-5" } });
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "fixture-anon",
    SUPABASE_SERVICE_ROLE_KEY: "fixture-service",
  })) {
    const before = process.env[key];
    t.after(() => {
      if (before === undefined) delete process.env[key];
      else process.env[key] = before;
    });
    process.env[key] = value;
  }
  let allowed = true;
  const calls: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = new Request(input, init);
    calls.push(call);
    if (call.url.includes("cam_timelapse_current")) return Response.json(allowed ? [{ url }] : []);
    return new Response("sample", { status: 206, headers: { "content-range": "bytes 0-5/10" } });
  });
  const result = await GET(req, { params });
  assert.equal(result.status, 206);
  assert.match(result.headers.get("cache-control")!, /no-store/);
  assert.equal(calls[0].headers.get("apikey"), "fixture-anon");
  assert.equal(calls[1].headers.get("range"), "bytes=0-5");
  assert.equal(calls[1].redirect, "error");
  allowed = false;
  assert.equal((await GET(req, { params })).status, 404);
  assert.equal(calls.length, 3);
  assert.equal(calls[2].cache, "no-store");
  assert.equal((await GET(req, { params: Promise.resolve({ path: ["..", cam, "24h.mp4"] }) })).status, 404);
  assert.equal(calls.length, 3);
});
