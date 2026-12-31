import { test, expect } from "@playwright/test";

/**
 * What the built pages serve before any script runs (audit #19).
 *
 * /alerts and /auth read the query string with useSearchParams. On a static
 * route Next client-renders that subtree, so the prerendered HTML holds the
 * Suspense fallback: it must be the real form inside a disabled fieldset, and
 * the live form must replace it. /map needs a visible note for a visitor with
 * no JavaScript. The parked Drop In URLs must answer with the prerendered
 * not-found page, not the empty <html id="__next_error__"> document Next
 * sends when a page calls notFound() while it renders.
 *
 * None of this exists under `next dev`, which renders every request: run it
 * against a production build (`npm run build`), with the default config:
 *
 *   npx playwright test static-shells --project=chromium
 *
 * The component-level half is tests/static-shells.test.ts and
 * tests/drop-in-parked-rewrite.test.ts.
 */

// Same-origin GETs only: no analytics beacon, ad tag or auth call leaves the machine.
test.beforeEach(async ({ context, baseURL }) => {
  const origin = new URL(baseURL!).origin;
  await context.route("**/*", (route) => {
    const request = route.request();
    if (new URL(request.url()).origin === origin && ["GET", "HEAD"].includes(request.method())) return route.continue();
    return route.abort();
  });
});

/** The disabled fieldset in the raw HTML: its opening tag and everything inside it. */
function disabledFieldset(html: string): string {
  const start = html.indexOf('<fieldset disabled=""');
  expect(start, "a disabled fieldset in the static HTML").toBeGreaterThan(-1);
  const end = html.indexOf("</fieldset>", start);
  expect(end).toBeGreaterThan(start);
  return html.slice(start, end);
}

test("/alerts: the picker is in the static HTML, disabled, and the live form replaces it", async ({ page, request }) => {
  const response = await request.get("/alerts");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toMatch(/<h1[^>]*>(Never miss a storm day\.|First snow is coming\. Hear about it first\.)<\/h1>/);
  expect(html).toMatch(/<noscript><p[^>]*>Turn on JavaScript to choose mountains and set up powder alerts\.<\/p><\/noscript>/);
  const shell = disabledFieldset(html);
  expect(shell).toContain('aria-label="Powder alert signup (loading)"');
  expect(shell).toContain('aria-label="Search resorts"');
  expect(shell).toContain("Continue →");
  // One toggle per resort plus the popular chips.
  expect((shell.match(/aria-pressed="false"/g) ?? []).length).toBeGreaterThan(100);

  await page.goto("/alerts");
  await expect(page.locator("fieldset[disabled]")).toHaveCount(0);
  const search = page.getByRole("textbox", { name: "Search resorts" });
  await expect(search).toBeEnabled();
  await search.fill("zzzz no such resort");
  await expect(page.getByText("No resorts found.")).toBeVisible();

  // A deep link still skips the picker once the query string is read.
  await page.goto("/alerts?resort=breckenridge");
  await expect(page.getByText("Alerts for 1 mountain")).toBeVisible();
  await expect(page.locator("fieldset[disabled]")).toHaveCount(0);
});

test("/auth: the sign-in form is in the static HTML, disabled, under its own title", async ({ page, request }) => {
  const response = await request.get("/auth");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toContain("<title>Sign in or create an account | PeakCam</title>");
  expect(html).toMatch(/<noscript><p[^>]*>Turn on JavaScript to sign in or create an account\.<\/p><\/noscript>/);
  expect(html).not.toContain("Loading sign in");
  const shell = disabledFieldset(html);
  expect(shell).toContain('aria-label="Sign in (loading)"');
  expect(shell).toContain("Continue with Google");
  expect(shell).toContain("Email address");
  expect(shell).toContain('type="email"');
  expect(shell).toContain('type="password"');

  await page.goto("/auth?mode=signup");
  await expect(page).toHaveTitle("Sign in or create an account | PeakCam");
  await expect(page.locator("fieldset[disabled]")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "Email address" })).toBeEnabled();
  await expect(page.getByRole("button", { name: "Sign up", exact: true })).toHaveAttribute("aria-pressed", "true");
});

test("/map: the heading, the resort list and a no-JavaScript note are in the static HTML", async ({ request }) => {
  const response = await request.get("/map");
  expect(response.status()).toBe(200);
  const html = await response.text();
  expect(html).toMatch(/<h1[^>]*>Ski Resort Map — Snow Conditions (&amp;|&) Webcams<\/h1>/);
  expect(html).toContain("<h2>Ski resorts on the map</h2>");

  // Read from the HTML rather than a scripts-off browser context: Playwright's
  // javaScriptEnabled: false stops scripts from running, but Chromium still
  // parses <noscript> as inert text then, so the note never shows there.
  const note = html.match(/<noscript><p[^>]*>([\s\S]*?)<\/p><\/noscript>/);
  expect(note, "a <noscript> note").not.toBeNull();
  const text = note![1].replace(/<!-- -->/g, "").replace(/<[^>]+>/g, "");
  expect(text).toBe("The interactive map needs JavaScript. Every resort on it is also in the resort directory and the snow report.");
  expect(note![1]).toMatch(/<a [^>]*href="\/"[^>]*>resort directory<\/a>/);
  expect(note![1]).toMatch(/<a [^>]*href="\/snow-report"[^>]*>snow report<\/a>/);
});

test("parked Drop In URLs answer 404 with the branded page, not an empty error shell", async ({ request }) => {
  test.skip(process.env.NEXT_PUBLIC_DROP_IN_ENABLED === "true", "Drop In is enabled in this build; the rewrite is off.");
  const unknown = await request.get("/this-page-does-not-exist");
  expect(unknown.status()).toBe(404);
  expect(await unknown.text()).toMatch(/<h1[^>]*>This run isn.t on the map<\/h1>/);

  for (const path of ["/drop-in", "/resorts/breckenridge/drop-in", "/resorts/not-a-real-resort/drop-in"]) {
    const response = await request.get(path);
    expect(response.status(), path).toBe(404);
    const html = await response.text();
    expect(html, path).toMatch(/<h1[^>]*>This run isn.t on the map<\/h1>/);
    expect(html, path).not.toContain('id="__next_error__"');
    expect(html, path).toContain("<title>Page Not Found | PeakCam</title>");
  }
});
