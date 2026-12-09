// While Drop In is parked its two pages call notFound() during render, which
// Next answers with status 404 and an empty <html id="__next_error__">
// document (the branded page only appears after hydration). next.config.ts
// rewrites both URLs, before the filesystem is checked, to a path that no
// route serves, so they end in the not-found handling like any unknown URL:
// the prerendered app/not-found.tsx page with status 404. This pins the
// rewrite, that its destination really is unserved, and that it follows the
// same flag as the pages' own gate.
//
// The destination is not "/404": on Vercel a rewrite that lands on the /404
// file serves the page with status 200. `next start` forces 404 for that path,
// so a local build cannot show the difference; it was seen on a PR preview.
//
// What the rewrite serves cannot be seen without a build; that half is
// tests/e2e/static-shells.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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

/** Where the parked URLs go: a path nothing serves (next.config.ts PARKED_DROP_IN_DESTINATION). */
const PARKED = "/__parked__/drop-in";

test("parked: both Drop In pages are rewritten to an unserved path before the filesystem", async () => {
  for (const value of [undefined, "false", "", "1", "TRUE"]) {
    const { rewrites, enabled } = await rewritesWith(value);
    assert.equal(enabled, false, `the pages' gate is closed for ${JSON.stringify(value)}`);
    assert.ok(!Array.isArray(rewrites), "the phased form, so the rewrite can run before the page files match");
    assert.deepEqual(rewrites.beforeFiles, [
      { source: "/drop-in", destination: PARKED },
      { source: "/resorts/:slug/drop-in", destination: PARKED },
    ]);
    assert.deepEqual(rewrites.afterFiles, []);
    assert.deepEqual(rewrites.fallback, []);
  }
});

test("the parked destination is served by nothing, and is not the /404 file", async () => {
  const { rewrites } = await rewritesWith(undefined);
  assert.ok(!Array.isArray(rewrites));
  const destinations = [...new Set((rewrites.beforeFiles ?? []).map((rule) => rule.destination))];
  assert.deepEqual(destinations, [PARKED]);
  // "/404" and Next's own "/_not-found" are real files in a build: a rewrite
  // that lands on one is a hit, and Vercel answers a hit with status 200.
  assert.doesNotMatch(PARKED, /^\/(404|_not-found)(\/|$)/);
  // No page, route handler or public file under the first segment, and no
  // dynamic or catch-all segment at the app root that could match it.
  const [first] = PARKED.split("/").filter(Boolean);
  assert.equal(existsSync(`app/${first}`), false, `app/${first} must not exist`);
  assert.equal(existsSync(`public/${first}`), false, `public/${first} must not exist`);
  assert.deepEqual(readdirSync("app").filter((name) => name.startsWith("[") || name.startsWith("(")), [], "a root dynamic segment or route group would need a look");
  // No other rewrite or redirect picks the destination up again.
  assert.ok(nextConfig.redirects);
  const redirects = await nextConfig.redirects();
  assert.ok(redirects.every((rule) => !rule.source.startsWith(`/${first}`)));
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
