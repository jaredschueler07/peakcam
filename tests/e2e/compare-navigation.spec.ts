import { expect, test, type Page } from "./local-catalog";

async function expectPair(page: Page) {
  await expect(page).toHaveURL("/compare?resorts=vail,arapahoe-basin");
  await expect(page).toHaveTitle("Compare 2 Resorts | PeakCam");
  await expect(page.getByRole("link", { name: "Vail", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Arapahoe Basin", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Remove .* from comparison/ })).toHaveCount(2);
}

async function addResort(page: Page, name: string) {
  await page.getByRole("textbox", { name: "Add a resort to compare" }).fill(name);
  await page.getByRole("button", { name: new RegExp(`^${name}`) }).click();
}

for (const [width, height] of [[390, 844], [1360, 850]]) {
  test.describe(`Compare at ${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });

    test("adding a resort survives a detail visit, Back, Forward and reload", async ({ page }) => {
      await page.goto("/compare?resorts=vail");
      await expect(page).toHaveTitle("Compare 1 Resort | PeakCam");
      await addResort(page, "Arapahoe Basin");
      await expectPair(page);

      // Reloading before the first detail visit would hide the stale history entry.
      await page.getByRole("link", { name: "Arapahoe Basin", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: /Arapahoe Basin/ })).toBeVisible();
      await page.goBack();
      await expectPair(page);
      await page.goForward();
      await expect(page).toHaveURL("/resorts/arapahoe-basin");
      await expect(page.getByRole("heading", { level: 1, name: /Arapahoe Basin/ })).toBeVisible();
      await page.goBack();
      await expectPair(page);
      await page.reload();
      await expectPair(page);
    });
  });
}

test("quick edits replace one history entry and Forward restores the latest list", async ({ page }) => {
  await page.goto("/?q=Vail");
  const search = page.getByRole("textbox", { name: "Search resorts" });
  await expect(search).toHaveValue("Vail");
  const compareVail = page.getByRole("button", { name: "Compare Vail with other resorts" });
  await compareVail.click();
  await expect(page).toHaveURL("/compare?resorts=vail");
  await addResort(page, "Arapahoe Basin");
  await addResort(page, "Breckenridge");
  await expect(page).toHaveURL("/compare?resorts=vail,arapahoe-basin,breckenridge");
  await expect(page).toHaveTitle("Compare 3 Resorts | PeakCam");
  await page.getByRole("button", { name: "Remove Vail from comparison" }).click();
  await page.getByRole("button", { name: "Remove Breckenridge from comparison" }).click();
  await expect(page).toHaveURL("/compare?resorts=arapahoe-basin");

  await page.goBack();
  await expect(page).toHaveURL("/?q=Vail");
  await expect(search).toHaveValue("Vail");
  await expect(compareVail).toBeVisible();
  await page.goForward();
  await expect(page).toHaveURL("/compare?resorts=arapahoe-basin");
  await expect(page).toHaveTitle("Compare 1 Resort | PeakCam");
  await expect(page.getByRole("link", { name: "Arapahoe Basin", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: /Remove .* from comparison/ })).toHaveCount(1);
});

test.describe("shared comparison without JavaScript", () => {
  test.use({ javaScriptEnabled: false });
  test("the server renders the pair and its title", async ({ page }) => {
    await page.goto("/compare?resorts=vail,arapahoe-basin");
    await expectPair(page);
    await expect(page.locator('meta[name="robots"]')).toHaveAttribute("content", /noindex/);
  });

  test("a missing resort is explained and excluded from the title", async ({ page }) => {
    await page.goto("/compare?resorts=vail&resorts=unknown");
    await expect(page).toHaveTitle("Compare 1 Resort | PeakCam");
    await expect(page.getByRole("link", { name: "Vail", exact: true })).toBeVisible();
    await expect(page.getByText(/Skipped unknown/)).toBeVisible();
  });
});

test("preset, remove and clear update the URL and title together", async ({ page }) => {
  await page.goto("/compare");
  await page.getByRole("button", { name: "Vail vs Breckenridge" }).click();
  await expect(page).toHaveURL("/compare?resorts=vail,breckenridge");
  await expect(page).toHaveTitle("Compare 2 Resorts | PeakCam");
  await page.getByRole("button", { name: "Remove Vail from comparison" }).click();
  await expect(page).toHaveURL("/compare?resorts=breckenridge");
  await expect(page).toHaveTitle("Compare 1 Resort | PeakCam");
  await expect(page.getByRole("link", { name: "Breckenridge", exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Clear all" }).click();
  await expect(page).toHaveURL("/compare");
  await expect(page).toHaveTitle("Compare Ski Resorts | PeakCam");
  await expect(page.getByRole("heading", { name: "No resorts selected." })).toBeVisible();
});
