// While Drop In is parked its two pages call notFound() during render, which
// Next answers with status 404 and an empty <html id="__next_error__">
// document (the branded page only appears after hydration). next.config.ts
// rewrites both URLs to /404 before the filesystem is checked, so they get the
// prerendered app/not-found.tsx page like any unknown URL. This pins the
// rewrite and that it follows the same flag as the pages' own gate.
//
// What a rewrite to /404 serves cannot be seen without a build; that half is
// tests/e2e/static-shells.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import nextConfig from "../next.config";
import { isDropInEnabled } from "../lib/drop-in-flag";

const FLAG = "NEXT_PUBLIC_DROP_IN_ENABLED";

async function rewritesWith(value: string | undefined) {
  const before = process.env[FLAG];
  if (value === undefined) delete process.env[FLAG];
  else process.env[FLAG] = value;
  try {
    assert.ok(nextConfig.rewrites, "next.config.ts defines rewrites()");
    return { rewrites: await nextConfig.rewrites(), enabled: isDropInEnabled() };
  } finally {
    if (before === undefined) delete process.env[FLAG];
    else process.env[FLAG] = before;
  }
}

test("parked: both Drop In pages are rewritten to /404 before the filesystem", async () => {
  for (const value of [undefined, "false", "", "1", "TRUE"]) {
    const { rewrites, enabled } = await rewritesWith(value);
    assert.equal(enabled, false, `the pages' gate is closed for ${JSON.stringify(value)}`);
    assert.ok(!Array.isArray(rewrites), "the phased form, so the rewrite can run before the page files match");
    assert.deepEqual(rewrites.beforeFiles, [
      { source: "/drop-in", destination: "/404" },
      { source: "/resorts/:slug/drop-in", destination: "/404" },
    ]);
    assert.deepEqual(rewrites.afterFiles, []);
    assert.deepEqual(rewrites.fallback, []);
  }
});

test("enabled: no rewrite stands in front of the game", async () => {
  const { rewrites, enabled } = await rewritesWith("true");
  assert.equal(enabled, true);
  assert.deepEqual(rewrites, []);
});

test("the rewrite covers every Drop In page and nothing else", () => {
  // The two page files the rewrite sources stand for. A third Drop In page
  // would need its own source, or it would go back to the empty error shell.
  const pages = ["app/drop-in/page.tsx", "app/resorts/[slug]/drop-in/page.tsx"];
  for (const page of pages) {
    assert.ok(existsSync(page), `${page} exists`);
    assert.match(readFileSync(page, "utf8"), /if \(!isDropInEnabled\(\)\) notFound\(\);/, `${page} keeps its own gate`);
  }
  // The API routes answer their own JSON 404 and must not be rewritten to an HTML page.
  const config = readFileSync("next.config.ts", "utf8");
  assert.doesNotMatch(config, /source: "\/api\/drop-in/);
});

test("the retired /connect page still redirects to the homepage", async () => {
  assert.ok(nextConfig.redirects);
  const redirects = await nextConfig.redirects();
  assert.ok(redirects.some((r) => r.source === "/connect" && r.destination === "/" && r.permanent === true));
});
