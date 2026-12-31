import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";

// Exercise the real exit code and request loop. Every request is handled in
// the child, including catalog reads, before importing the command.
function runSync(responses: ("ok" | "daily" | "empty" | "daily200" | "bad")[]) {
  const script = `
    const responses = ${JSON.stringify(responses)};
    const resorts = responses.map((_, i) => ({
      id: "test" + i, slug: "test" + i, name: "Test" + i, country: "US", lat: 40, lng: -111,
      elevation_base_ft: 7500, elevation_summit_ft: null,
    }));
    process.argv = ["node", "scripts/forecast-sync.ts", "--dry-run"];
    globalThis.fetch = async (input, init) => {
      const url = new URL(input);
      if (init?.method && init.method !== "GET") throw Error("Unexpected write");
      if (url.origin === "https://fixture.invalid" && url.pathname === "/rest/v1/resorts") return Response.json(resorts);
      if (url.origin !== "https://api.open-meteo.com") throw Error("Unexpected request");
      console.log("fixture request");
      const type = responses.shift();
      if (type === "daily" || type === "daily200") {
        return Response.json({error:true, reason:"Daily API request limit exceeded. Please try again tomorrow."},
          {status:type === "daily" ? 429 : 200});
      }
      if (type === "empty") return Response.json({daily:{time:[]}});
      if (type === "bad") return Response.json({error:true, reason:"Invalid coordinate"}, {status:400});
      return Response.json({daily:{time:["2026-12-30"], snowfall_sum_gfs_seamless:[0]}});
    };
    require("./scripts/forecast-sync.ts");
  `;
  const result = spawnSync(process.execPath, ["--import", "tsx", "--eval", script], {
    encoding: "utf8", timeout: 20_000,
    env: {
      NODE_ENV: "test", PATH: process.env.PATH, NEXT_PUBLIC_SUPABASE_URL: "https://fixture.invalid",
      NEXT_PUBLIC_SUPABASE_ANON_KEY: "local-test",
    },
  });
  assert.ifError(result.error);
  const output = result.stdout + result.stderr;
  return { code: result.status, calls: output.match(/fixture request/g)?.length ?? 0, output };
}

test("forecast-sync stops on daily exhaustion and exits nonzero even after partial success", () => {
  for (const responses of [["daily", "ok"], ["ok", "daily", "ok"], ["daily200", "ok"]] as const) {
    const result = runSync([...responses]);
    assert.equal(result.code, 1, result.output);
    assert.equal(result.calls, responses.length - 1, result.output);
    assert.match(result.output, /daily limit/i);
    assert.doesNotMatch(result.output, /OK +Test\d+\s+base: Open-Meteo failed/);
  }
});

test("forecast-sync reports complete failure on empty replies and counts each affected resort", () => {
  const result = runSync(["empty", "bad"]);
  assert.equal(result.code, 1, result.output);
  assert.match(result.output, /2 points failed .*2 resorts failed/);
});

test("forecast-sync continues after an isolated bad point and accepts real zero snowfall", () => {
  const result = runSync(["bad", "ok"]);
  assert.equal(result.code, 0, result.output);
  assert.equal(result.calls, 2);
  assert.match(result.output, /1 runs would be written/);
  assert.match(result.output, /1 points failed .*1 resorts failed/);
});
