import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { DepthSource } from "../lib/depth/types";
import { parseDepthCliArgs, runDepthSyncCli } from "./depth-sync";

const NOW_ISO = "2026-12-23T18:00:00.000Z";
const mkSrc = (slug: string): DepthSource => ({
  slug, url: `https://${slug}.example.test/snow-report`,
  parse: () => ({ minIn: 36, maxIn: 44, observedAt: "2026-12-23T17:00:00Z", label: "Base" }),
});

test("parseDepthCliArgs validates --only strictly and rejects unknown or duplicate flags", () => {
  assert.deepEqual(parseDepthCliArgs([]), { dryRun: false, only: null });
  assert.deepEqual(parseDepthCliArgs(["--dry-run", "--only", "alta, brighton,alta"]), { dryRun: true, only: ["alta", "brighton"] });
  assert.deepEqual(parseDepthCliArgs(["--only=vail,keystone"]), { dryRun: false, only: ["vail", "keystone"] });
  for (const argv of [
    ["--only"], ["--only="], ["--only", "--dry-run"], ["--only", "alta,,brighton"], ["--only", "alta,"],
    ["--only", "ALTA"], ["--only", "alta,bad slug"], ["--only", "alta", "--only", "brighton"], ["--unknown"], ["pos"],
  ]) assert.throws(() => parseDepthCliArgs(argv), `expected throw for ${JSON.stringify(argv)}`);
});

test("CLI --dry-run needs no env, logs depth with timestamp, and filters --only", async () => {
  const logs: string[] = [];
  const fetched: string[] = [];
  const code = await runDepthSyncCli(["--dry-run", "--only", "brighton"], {
    sources: [mkSrc("alta"), mkSrc("brighton")], env: {}, now: () => new Date(NOW_ISO), sleep: async () => {},
    log: (l) => logs.push(l),
    fetchImpl: async (input) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      fetched.push(u);
      return u.endsWith("/robots.txt") ? new Response("", { status: 404 }) : new Response("ok");
    },
  });
  assert.equal(code, 0, logs.join("\n"));
  assert.deepEqual(fetched, ["https://brighton.example.test/robots.txt", "https://brighton.example.test/snow-report"]);
  assert.ok(logs.some((l) => l.includes("36–44\"") && l.includes("2026-12-23T17:00:00.000Z") && l.includes("dry run")));
  assert.equal(await runDepthSyncCli(["--dry-run", "--only", "none"], { sources: [mkSrc("alta")], env: {}, log: () => {}, errorLog: () => {} }), 1);
  assert.equal(await runDepthSyncCli([], { sources: [mkSrc("alta")], env: {}, log: () => {}, errorLog: () => {} }), 1);
});

test("CLI non-dry run uses single-page Supabase queries and upserts resort_depths only", async () => {
  const reqs: { method: string; path: string; search: string }[] = [];
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      reqs.push({ method: req.method ?? "", path: u.pathname, search: u.search });
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/rest/v1/resorts" && req.method === "GET") res.end(JSON.stringify([{ id: "00000000-0000-4000-8000-000000000001", slug: "alta" }]));
      else if (u.pathname === "/rest/v1/resort_depths" && req.method === "GET") res.end("[]");
      else if (u.pathname === "/rest/v1/resort_depths" && req.method === "POST") { res.statusCode = 201; res.end(JSON.stringify([JSON.parse(raw)])); }
      else { res.statusCode = 404; res.end("{}"); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const code = await runDepthSyncCli([], {
      sources: [mkSrc("alta"), mkSrc("inactive")], env: { NEXT_PUBLIC_SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: "test-key" },
      now: () => new Date(NOW_ISO), sleep: async () => {}, log: () => {},
      fetchImpl: async (input, init) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return u.startsWith(base) ? fetch(input, init) : new Response(u.endsWith("/robots.txt") ? "" : "ok", { status: u.endsWith("/robots.txt") ? 404 : 200 });
      },
    });
    assert.equal(code, 0);
    assert.deepEqual(reqs, [
      { method: "GET", path: "/rest/v1/resorts", search: "?select=id,slug&is_active=eq.true" },
      { method: "GET", path: "/rest/v1/resort_depths", search: "?select=resort_id,observed_at,fetched_at" },
      { method: "POST", path: "/rest/v1/resort_depths", search: "?on_conflict=resort_id" },
    ]);
  } finally { server.closeAllConnections(); server.close(); }
});

test("CLI rejects partially invalid --only lists before any network call", async () => {
  const errors: string[] = [];
  const fetched: string[] = [];
  const fetchImpl: typeof fetch = async (input) => {
    fetched.push(typeof input === "string" ? input : input instanceof URL ? input.href : input.url);
    return new Response("ok");
  };
  const code = await runDepthSyncCli(["--dry-run", "--only", "alta,unknown-slug"], {
    sources: [mkSrc("alta"), mkSrc("brighton")], env: {}, now: () => new Date(NOW_ISO), sleep: async () => {},
    log: () => {}, errorLog: (l) => errors.push(l), fetchImpl,
  });
  assert.equal(code, 1);
  assert.deepEqual(fetched, []);
  assert.match(errors.join("\n"), /unknown-slug/);
});

test("CLI fails targeted --only runs if any selected source fails or is inactive", async () => {
  // Dry run: one ok, one failed -> exit 1.
  {
    const bad: DepthSource = { slug: "brighton", url: "https://brighton.example.test/snow", parse: () => null };
    const code = await runDepthSyncCli(["--dry-run", "--only", "alta,brighton"], {
      sources: [mkSrc("alta"), bad], env: {}, now: () => new Date(NOW_ISO), sleep: async () => {}, log: () => {},
      fetchImpl: async (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return new Response(u.endsWith("/robots.txt") ? "" : "ok", { status: u.endsWith("/robots.txt") ? 404 : 200 });
      },
    });
    assert.equal(code, 1);
  }
  // Dry run: all ok -> exit 0.
  {
    const code = await runDepthSyncCli(["--dry-run", "--only", "alta,brighton"], {
      sources: [mkSrc("alta"), mkSrc("brighton")], env: {}, now: () => new Date(NOW_ISO), sleep: async () => {}, log: () => {},
      fetchImpl: async (input) => {
        const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
        return new Response(u.endsWith("/robots.txt") ? "" : "ok", { status: u.endsWith("/robots.txt") ? 404 : 200 });
      },
    });
    assert.equal(code, 0);
  }
  // Non-dry run: one upserted, one inactive -> exit 1; one upserted, one failed -> exit 1.
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      res.setHeader("content-type", "application/json");
      if (u.pathname === "/rest/v1/resorts" && req.method === "GET") {
        res.end(JSON.stringify([
          { id: "00000000-0000-4000-8000-000000000001", slug: "alta" },
          { id: "00000000-0000-4000-8000-000000000002", slug: "brighton" },
        ]));
      } else if (u.pathname === "/rest/v1/resort_depths" && req.method === "GET") res.end("[]");
      else if (u.pathname === "/rest/v1/resort_depths" && req.method === "POST") { res.statusCode = 201; res.end(JSON.stringify([JSON.parse(raw)])); }
      else { res.statusCode = 404; res.end("{}"); }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  try {
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const env = { NEXT_PUBLIC_SUPABASE_URL: base, SUPABASE_SERVICE_ROLE_KEY: "test-key" };
    const fetchFor = (failBrighton: boolean): typeof fetch => async (input, init) => {
      const u = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (u.startsWith(base)) return fetch(input, init);
      if (failBrighton && u.includes("brighton.example.test") && !u.endsWith("/robots.txt")) return new Response("err", { status: 500 });
      return new Response(u.endsWith("/robots.txt") ? "" : "ok", { status: u.endsWith("/robots.txt") ? 404 : 200 });
    };
    assert.equal(await runDepthSyncCli(["--only", "alta,inactive"], {
      sources: [mkSrc("alta"), mkSrc("inactive")], env, now: () => new Date(NOW_ISO), sleep: async () => {}, log: () => {}, fetchImpl: fetchFor(false),
    }), 1);
    assert.equal(await runDepthSyncCli(["--only", "alta,brighton"], {
      sources: [mkSrc("alta"), mkSrc("brighton")], env, now: () => new Date(NOW_ISO), sleep: async () => {}, log: () => {}, fetchImpl: fetchFor(true),
    }), 1);
  } finally { server.closeAllConnections(); server.close(); }
});
