// What the prerendered HTML of /alerts, /auth and /map holds before any
// script runs. /alerts and /auth read the query string with useSearchParams,
// which Next client-renders on a static route, so their HTML carries the
// Suspense fallback; on 2026-12-09 that was an empty box on /alerts and the
// words "Loading sign in…" on /auth, i.e. two form pages with no field in
// them. /map has a client-only canvas and showed nothing but "Loading map…"
// to a visitor without JavaScript.
//
// The fallbacks are components, rendered here the way the prerender renders
// them. That the built pages really serve them (the bailout only happens in a
// production build) is tests/e2e/static-shells.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";
import { AlertsFallback } from "../components/alerts/AlertsPageContent";
import type { AlertResort } from "../components/alerts/PowderAlertForm";
import { AuthFormFallback } from "../components/auth/AuthForm";
import { metadata as authMetadata } from "../app/auth/layout";

// Both forms build a Supabase browser client in effects only; the values are
// here for the imports, nothing is fetched in a static render.
process.env.NEXT_PUBLIC_SUPABASE_URL ??= "https://db.test";
process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ??= "anon-test";

const ROUTER = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} } as unknown as AppRouterInstance;

function render(element: ReactElement): string {
  return renderToStaticMarkup(createElement(AppRouterContext.Provider, { value: ROUTER }, element));
}

/** The one <fieldset> in the markup: its opening tag and everything inside it. */
function fieldset(html: string): { open: string; inner: string } {
  const all = [...html.matchAll(/<fieldset\b[^>]*>/g)];
  assert.equal(all.length, 1, "exactly one fieldset");
  const start = all[0].index;
  const end = html.indexOf("</fieldset>", start);
  assert.ok(end > start, "the fieldset is closed");
  return { open: all[0][0], inner: html.slice(start + all[0][0].length, end) };
}

/** Every form control must sit inside the disabled fieldset, or it could be used before the live form replaces it. */
function assertNoControlOutside(html: string, inner: string) {
  const outside = html.replace(inner, "");
  assert.doesNotMatch(outside, /<(input|select|textarea|button)\b/);
}

const RESORTS: AlertResort[] = [
  { id: "1", name: "Alta Ski Area", slug: "alta", state: "UT", lat: 40.59 },
  { id: "2", name: "Breckenridge", slug: "breckenridge", state: "CO", lat: 39.48 },
  { id: "3", name: "Ski Portillo", slug: "ski-portillo", state: "CL", lat: -32.84 },
];

test("/alerts fallback is the real picker, disabled, under the real heading", () => {
  const html = render(createElement(AlertsFallback, { resorts: RESORTS, offSeason: false }));
  assert.match(html, /<h1[^>]*>Never miss a storm day\.<\/h1>/);

  const { open, inner } = fieldset(html);
  assert.match(open, / disabled=""/);
  assert.match(open, /aria-label="Powder alert signup \(loading\)"/);
  // The card the live form sits in, so nothing moves when it takes over.
  for (const cls of ["rounded-[18px]", "border-[1.5px]", "border-ink", "bg-cream-50", "shadow-stamp", "min-w-0"]) {
    assert.ok(open.includes(cls), `fieldset carries ${cls}`);
  }

  assert.match(inner, /<input[^>]*aria-label="Search resorts"/);
  for (const resort of RESORTS) assert.ok(inner.includes(resort.name), `${resort.name} is in the list`);
  assert.match(inner, /<button[^>]*>Continue →<\/button>/);
  assert.match(inner, /Free · No account · One email per storm day · Unsubscribe in one click/);
  assertNoControlOutside(html, inner);
});

test("/alerts fallback keeps the off-season headline the page was built with", () => {
  const html = render(createElement(AlertsFallback, { resorts: RESORTS, offSeason: true }));
  assert.match(html, /<h1[^>]*>First snow is coming\. Hear about it first\.<\/h1>/);
});

test("/auth fallback is the sign-in form, disabled", () => {
  const html = render(createElement(AuthFormFallback));
  const { open, inner } = fieldset(html);
  assert.match(open, / disabled=""/);
  assert.match(open, /aria-label="Sign in \(loading\)"/);

  assert.match(inner, /Continue with Google/);
  const email = inner.match(/<label for="([^"]+)"[^>]*>Email address<input id="([^"]+)" type="email"/);
  assert.ok(email, "a labelled email field");
  assert.equal(email[1], email[2]);
  const password = inner.match(/<label for="([^"]+)"[^>]*>Password<input id="([^"]+)"[^>]*type="password"/);
  assert.ok(password, "a labelled password field");
  assert.equal(password[1], password[2]);
  assert.match(inner, /<button type="submit"[^>]*>Sign in<\/button>/);
  assert.match(inner, /aria-pressed="true"[^>]*>Sign in<\/button>/, "opens on the Sign in tab, the live form's default");
  assertNoControlOutside(html, inner);
  assert.doesNotMatch(html, /Loading sign in/);
});

test("the pages use those fallbacks on the boundary that useSearchParams client-renders", () => {
  const alerts = readFileSync("app/alerts/page.tsx", "utf8");
  assert.match(alerts, /<Suspense fallback=\{<AlertsFallback resorts=\{alertResorts\} offSeason=\{initialOffSeason\} \/>\}>\s*<AlertsPageContent resorts=\{alertResorts\} initialOffSeason=\{initialOffSeason\} \/>\s*<\/Suspense>/);
  assert.doesNotMatch(alerts, /aria-hidden className="min-h-\[28rem\]/, "the empty placeholder box is gone");

  const auth = readFileSync("app/auth/page.tsx", "utf8");
  assert.ok(auth.includes("<Suspense fallback={<AuthFormFallback />}><SignIn /></Suspense>"));
});

test("/auth has its own title and stays out of the index", () => {
  assert.equal(authMetadata.title, "Sign in or create an account");
  assert.deepEqual(authMetadata.robots, { index: false, follow: false });
  // The root layout's template appends the brand; a title ending in it would print it twice.
  assert.match(readFileSync("app/layout.tsx", "utf8"), /template: "%s \| PeakCam"/);
});

test("/map says what to do without JavaScript, in the server HTML", () => {
  const page = readFileSync("app/map/page.tsx", "utf8");
  const note = page.match(/<noscript>([\s\S]*?)<\/noscript>/);
  assert.ok(note, "a <noscript> block");
  const text = note[1].replace(/\{" "\}/g, " ").replace(/<[^>]+>/g, "").replace(/\s+/g, " ").trim();
  assert.equal(text, "The interactive map needs JavaScript. Every resort on it is also in the resort directory and the snow report.");
  assert.match(note[1], /<Link href="\/"[^>]*>resort directory<\/Link>/);
  assert.match(note[1], /<Link href="\/snow-report"[^>]*>snow report<\/Link>/);
  assert.ok(page.indexOf("<noscript>") < page.indexOf("<FullPageMap"), "above the map, where it is seen first");
  // Full-bleed on purpose: the page has its own back pill and no site header.
  assert.doesNotMatch(page, /<Header\b/);
});
