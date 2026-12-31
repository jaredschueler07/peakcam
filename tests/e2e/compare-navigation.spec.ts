import { expect, test, type Page } from "./local-catalog";

// A browser content blocker can finish an image with no pixels and no error
// event. Reproduce that independently of the engine's route.abort semantics.
async function blockThumbnailEvents(page: Page) {
  await page.addInitScript(() => {
    window.addEventListener("error", (event) => {
      if (event.target instanceof HTMLImageElement) event.stopImmediatePropagation();
    }, true);
  });
  await page.route("https://i.ytimg.com/**", (route) => route.fulfill({ status: 404, body: "" }));
}

test("Compare keeps the resort link and camera count when a thumbnail fails silently", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 850 });
  await blockThumbnailEvents(page);
  await page.route("https://example.invalid/breck-main.jpg", (route) => route.fulfill({ status: 404, body: "" }));
  await page.goto("/compare?resorts=breckenridge");
  await expect(page.getByText("2 cams", { exact: true })).toBeVisible();
  await expect(page.getByAltText("Breckenridge webcam")).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Breckenridge", exact: true })).toBeVisible();
});

test("Compare covers the loading frame and reveals the first decoded thumbnail", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 850 });
  let release!: () => void;
  const image = new Promise<void>((resolve) => { release = resolve; });
  await page.route("https://i.ytimg.com/**", async (route) => {
    await image;
    await route.fulfill({ path: "public/images/cam-placeholder.jpg", contentType: "image/jpeg" });
  });
  try {
    await page.goto("/compare?resorts=breckenridge", { waitUntil: "domcontentloaded" });
    const thumb = page.getByAltText("Breckenridge webcam");
    await expect(thumb).toHaveCSS("opacity", "0");
    await expect(page.getByText("2 cams", { exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Breckenridge", exact: true })).toBeVisible();
    release();
    await expect(thumb).toHaveCSS("opacity", "1");
    await expect(page.getByText("2 cams", { exact: true })).toHaveCount(0);
  } finally {
    release();
  }
});

test("Browse switches to a working still when the first thumbnail fails silently", async ({ page }) => {
  await blockThumbnailEvents(page);
  await page.route("https://example.invalid/breck-main.jpg", (route) => route.fulfill({
    path: "public/images/cam-placeholder.jpg", contentType: "image/jpeg",
  }));
  await page.goto("/?q=Breckenridge");
  const card = page.getByTestId("resort-card");
  await expect(card).toHaveCount(1);
  await card.scrollIntoViewIfNeeded();
  await expect(card.locator("img")).toHaveAttribute("src", "https://example.invalid/breck-main.jpg");
  await expect.poll(() => card.locator("img").evaluate((img) => (img as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  await expect(card.locator("img")).toHaveCSS("opacity", "1");
  await expect(card.getByText(/Loading preview/i)).toHaveCount(0);
});

test("a stalled visible preview leaves the camera controls usable", async ({ page }) => {
  let release!: () => void;
  const stalled = new Promise<void>((resolve) => { release = resolve; });
  await page.route("https://i.ytimg.com/**", async (route) => {
    await stalled;
    await route.abort();
  });
  try {
    await page.goto("/?q=Breckenridge", { waitUntil: "domcontentloaded" });
    const card = page.getByTestId("resort-card");
    await expect(card).toHaveCount(1);
    await card.scrollIntoViewIfNeeded();
    await expect(card.getByText(/Loading preview/i)).toBeVisible();
    await expect(card.locator("img")).toHaveCSS("opacity", "0");
    await expect(card.getByText("Preview unavailable · Open cameras")).toBeVisible();
    await expect(card.getByRole("button", { name: "Live look", exact: true })).toBeEnabled();
  } finally {
    release();
  }
});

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
