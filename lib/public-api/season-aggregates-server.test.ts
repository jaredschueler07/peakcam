import { test } from "node:test";
import assert from "node:assert/strict";

test("season leaderboard reads use a server credential only, never the public key", async (t) => {
  const env = {
    NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "public-fixture",
    SUPABASE_SERVICE_ROLE_KEY: "",
  };
  for (const [key, val] of Object.entries(env)) {
    const prior = process.env[key];
    t.after(() => {
      if (prior === undefined) delete process.env[key];
      else process.env[key] = prior;
    });
    process.env[key] = val;
  }
  const requests: Request[] = [];
  t.mock.method(globalThis, "fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push(new Request(input, init));
    return Response.json([{ resort_id: "fixture", season_total_in: "15.0", deepest_base_date: null }]);
  });
  const { getSeasonAggregates } = await import("./season-aggregates-server");
  const read = () => getSeasonAggregates(8, "2026-10-01", "2026-12-13");
  assert.equal(await read(), null);
  assert.equal(requests.length, 0);
  process.env.SUPABASE_SERVICE_ROLE_KEY = "private-fixture";
  const rows = await read();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].headers.get("apikey"), "private-fixture");
  assert.equal(requests[0].url, "https://fixture.invalid/rest/v1/rpc/season_stats");
  assert.deepEqual(await requests[0].json(), { powder_in: 8, season_start: "2026-10-01", week_start: "2026-12-13" });
  assert.equal(rows?.[0]?.seasonTotalIn, 15);
  assert.equal(rows?.[0]?.deepestBaseDate, null);
});
