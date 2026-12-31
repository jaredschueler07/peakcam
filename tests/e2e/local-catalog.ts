import { expect, test as base, type BrowserContext, type Page } from "@playwright/test";

export const fixture = "http://127.0.0.1:3119";

// The Colorado catalog includes real camera hosts. Only the local app and the
// single-use test service may receive browser traffic. Specs can still fulfill
// a request locally (e.g. with the test poster) before it reaches this guard.
export async function localCatalogOnly(context: BrowserContext) {
  await context.route("**/*", (route) => {
    const { origin } = new URL(route.request().url());
    return origin === "http://localhost:3118" || origin === fixture ? route.continue() : route.abort();
  });
}

export const test = base.extend({
  context: async ({ context }, runWithContext) => {
    await localCatalogOnly(context);
    const reset = await context.request.get(fixture + "/_test/reset");
    expect(reset.ok()).toBeTruthy();
    await runWithContext(context);
  },
});

export async function signIn(page: Page) {
  await page.goto("/auth?next=/account");
  await page.getByLabel("Email address", { exact: true }).fill("fixture@example.invalid");
  await page.getByLabel("Password", { exact: true }).fill("Fixture-password-2026");
  await page.locator("form").getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Your account." })).toBeVisible();
}

export { expect, type Page, type Locator } from "@playwright/test";
