import { test } from "node:test";
import assert from "node:assert/strict";
import { unstable_getResponseFromNextConfig } from "next/experimental/testing/server";
import nextConfig from "../next.config";
import { appleResponse, androidResponse } from "../app/.well-known/mobile-links";

const prefix = "XZ12345678";
const cert = Array.from({ length: 32 }, (_, n) => n.toString(16).padStart(2, "0")).join(":");
const other = Array(32).fill("F3").join(":");
const req = (host: string) => new Request("https://" + host + "/.well-known/assetlinks.json");
const hosts = ["www.peakcam.io", "peakcam.io"];

test("missing, partial or malformed association settings never link a domain", () => {
  for (const host of hosts) {
    for (const config of [undefined, "", "short", prefix + ".io.peakcam.app", prefix.toLowerCase(), prefix + "\n"]) {
      const res = appleResponse(req(host), config);
      assert.equal(res.status, 404);
      assert.equal(res.headers.get("cache-control"), "no-store");
    }
    for (const config of [undefined, "", cert.slice(3), cert + ",", cert + ",invalid", cert.replaceAll(":", "")]) {
      assert.equal(androidResponse(req(host), config).status, 404);
    }
  }
  for (const host of ["www.peakcam.io.evil.invalid", "peakcam.vercel.app", "staging.peakcam.io", "peakcam.io:1234"]) {
    assert.equal(androidResponse(req(host), cert).status, 404);
    assert.equal(appleResponse(req(host), prefix).status, 404);
  }
});

test("Android publishes the Play certificate(s) on both hosts and deduplicates rotations", async () => {
  for (const host of hosts) {
    const response = androidResponse(req(host), [cert, other, cert.toUpperCase()].join(", "));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("location"), null);
    assert.deepEqual(await response.json(), [{
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: "io.peakcam.app",
        sha256_cert_fingerprints: [cert.toUpperCase(), other] },
    }]);
  }
});

test("Apple accepts the provisioned app, scopes signup and excludes API, deletion and feed URLs", async () => {
  for (const host of hosts) {
    const response = appleResponse(req(host), prefix);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "application/json");
    assert.equal(response.headers.get("location"), null);
    const { applinks } = await response.json();
    assert.equal(applinks.details.length, 1);
    assert.deepEqual(applinks.details[0].appIDs, [prefix + ".io.peakcam.app"]);
    const rules: Array<{ "/": string; exclude?: boolean }> = applinks.details[0].components;
    assert.deepEqual(rules.filter(r => r["/"] === "/auth/callback"), host === hosts[0] ?
      [{ "/": "/auth/callback", "?": { type: "signup", token_hash: "?*" } }] : []);
    const allowed = rules.filter(rule => !rule.exclude).map(rule => rule["/"]);
    assert.ok(allowed.includes("/resorts/?*/webcams"));
    assert.ok(!allowed.some(path => /^\/(?:api|feed|account\/delete)|^\/\*/.test(path)));
    for (const parent of ["resorts", "passes", "ski-cams", "snow-report"]) {
      const blocked = rules.findIndex(rule => rule["/"] === "/" + parent + "/*/*" && rule.exclude);
      assert.ok(blocked >= 0 && blocked < rules.findIndex(rule => rule["/"] === "/" + parent + "/?*"));
    }
  }
});

test("the apex redirects to www except for the two platform association files", async () => {
  const request = (host: string, path: string) => unstable_getResponseFromNextConfig({
    url: "https://" + host + path, headers: { host }, nextConfig,
  });
  for (const path of [
    "/", "/resorts/alta/webcams", "/account/delete", "/api/mobile/conditions?resort_id=one",
    "/.well-known/assetlinks.json.backup", "/.well-known/apple-app-site-association/extra",
    "/.well-known/api-catalog", "/auth/callback?type=signup&token_hash=test",
  ]) {
    const response = await request("peakcam.io", path);
    assert.equal(response.status, 307, path);
    assert.equal(response.headers.get("location"), "https://www.peakcam.io" + path);
  }
  for (const host of [...hosts, "preview.vercel.app", "peakcamXio", "other.peakcam.io"]) {
    for (const path of ["/.well-known/apple-app-site-association", "/.well-known/assetlinks.json"]) {
      assert.equal((await request(host, path)).headers.get("location"), null, host + path);
    }
    if (host !== "peakcam.io") {
      assert.equal((await request(host, "/resorts/alta")).headers.get("location"), null);
    }
  }
});
