import { expect, test } from "@playwright/test";

test("Back returns to the opened resort in the expanded grid and a new search resets the count", async ({ page }) => {
  await page.goto("/");
  const cards = page.getByTestId("resort-card");
  const more = page.getByRole("button", { name: /^Show more/ });
  await expect(cards).toHaveCount(24);
  for (const count of [48, 72]) {
    await more.click();
    await expect(cards).toHaveCount(count);
  }
  const slug = await cards.nth(56).getAttribute("data-resort-slug");
  const link = page.locator(`[data-resort-slug="${slug}"] a[href="/resorts/${slug}"]`);
  await link.click();
  await expect(page).toHaveURL(new RegExp(`/resorts/${slug}$`));
  await expect(page.locator("h1")).toBeVisible();
  await page.goBack();
  await expect(cards).toHaveCount(72);
  await expect(link).toBeFocused();
  await expect(link).toBeInViewport();
  const search = page.getByRole("search").getByRole("textbox", { name: "Search resorts" });
  await search.fill("Breckenridge");
  await expect(cards).toHaveCount(1);
  await search.clear();
  await expect(cards).toHaveCount(24);
});

test("every resort page link stays visible on a narrow phone", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 680 });
  await page.goto("/resorts/brighton/snow-forecast");
  const tabs = page.getByRole("navigation", { name: "Resort pages" });
  await expect(tabs.getByRole("link")).toHaveCount(5);
  await expect(tabs.getByRole("link", { name: "Forecast" })).toHaveAttribute("aria-current", "page");
  for (const link of await tabs.getByRole("link").all()) {
    const bounds = await link.boundingBox();
    expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 320 && bounds.height >= 44).toBe(true);
  }
  await tabs.getByRole("link", { name: "History" }).click();
  await expect(page).toHaveURL(/\/resorts\/brighton\/history$/);
});

test("a failed stream check hides just that tile's older health line until a successful retry", async ({ page }) => {
  let state = "unavailable";
  await page.route("https://player.brownrice.com/**", route => route.fulfill({ contentType: "text/html", body: "<p>Fixture player</p>" }));
  await page.route("**/api/cams/*/status", route => route.fulfill({ json: { state, checkedAt: new Date().toISOString() } }));
  await page.goto("/resorts/white-pass/webcams");
  const tiles = page.locator('ol[aria-label="Webcams"] > li');
  const tile = tiles.filter({ hasText: "High Camp" });
  const other = tiles.filter({ hasText: "Snow Stake" });
  const health = /^(Live|Failed last check|Not yet checked)$/i;
  await expect(tile.getByText(health)).toBeVisible();
  await tile.getByRole("button", { name: /Tap to (load|try)/ }).click();
  await expect(tile.getByText("Camera unavailable")).toBeVisible();
  const report = await tile.getByRole("button", { name: /Report .* broken/ }).boundingBox();
  const message = await tile.getByText("Camera unavailable").boundingBox();
  expect(report && message && report.y + report.height <= message.y).toBe(true);
  await expect(tile.getByText(health)).toBeHidden();
  await expect(other.getByText(health)).toBeVisible();
  const retry = tile.getByRole("button", { name: "Retry camera" });
  await Promise.all([page.waitForResponse("**/api/cams/*/status"), retry.click()]);
  await expect(tile.locator("iframe")).toBeVisible();
  await expect(tile.getByText(health)).toBeHidden();
  await tile.getByRole("button", { name: "Camera not playing?" }).click();
  state = "available";
  await retry.click();
  await expect(tile.locator("iframe")).toBeVisible();
  await expect(tile.getByText(health)).toBeVisible();
});

test("camera quick view loads on demand, switches one feed, and restores focus and scroll", async ({ page }) => {
  await page.goto("/");
  const card = page.locator('[data-resort-slug="vail"]');
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText(/cams? available/)).toBeVisible();
  await expect(page.locator("iframe")).toHaveCount(0);
  const trigger = card.getByRole("button", { name: "Live look", exact: true });
  await trigger.click();
  const dialog = page.getByRole("dialog", { name: "Vail Mountain webcams" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole("button", { name: "Close camera preview" })).toBeFocused();
  await expect(dialog.locator("iframe")).toHaveCount(1);
  const firstSource = await dialog.locator("iframe").getAttribute("src");
  await dialog.getByRole("button", { name: "Next cam" }).click();
  await expect(dialog.locator("iframe")).toHaveCount(1);
  await expect(dialog.locator("iframe")).not.toHaveAttribute("src", firstSource!);
  // Tab across both ends of the modal, including browsers with focusable chrome.
  await dialog.getByRole("button", { name: "Close camera preview" }).focus();
  await page.keyboard.press("Shift+Tab");
  await expect(dialog.getByRole("link", { name: "Resort details" })).toBeFocused();
  await page.keyboard.press("Tab");
  await expect(dialog.getByRole("button", { name: "Close camera preview" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);
  await expect(page.locator("iframe")).toHaveCount(0);
  await expect(trigger).toBeFocused();
  expect(await page.evaluate(() => document.body.style.overflow)).not.toBe("hidden");
  expect(new URL(page.url()).pathname).toBe("/");
});

test("failed provider thumbnails preserve the camera count and quick-view action", async ({ page }) => {
  await page.route("https://player.brownrice.com/snapshot/**", route => route.fulfill({ status: 404, body: "" }));
  // Keep the failed lazy images in view as the full catalog hydrates.
  await page.goto("/?q=Vail");
  const card = page.locator('[data-resort-slug="vail"]');
  await card.scrollIntoViewIfNeeded();
  await expect(card.getByText("Preview unavailable · Open cameras")).toBeVisible();
  await expect(card.locator("img")).toHaveCount(0);
  await expect(card.getByText(/cams? available/)).toBeVisible();
  await expect(card.getByRole("button", { name: "Live look", exact: true })).toBeEnabled();
  await card.getByRole("button", { name: "Live look", exact: true }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
});

for (const width of [390, 320]) {
  test(`cards and camera controls fit a ${width}px phone viewport`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto("/");
    const card = page.locator('[data-resort-slug="vail"]');
    await card.scrollIntoViewIfNeeded();
    const cardBounds = await card.boundingBox();
    expect(cardBounds!.x).toBeGreaterThanOrEqual(0);
    expect(cardBounds!.x + cardBounds!.width).toBeLessThanOrEqual(width);
    await card.getByRole("button", { name: "Live look", exact: true }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toBeVisible();
    expect(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth)).toBe(true);
    const bounds = await dialog.boundingBox();
    expect(bounds!.x).toBeGreaterThanOrEqual(0);
    expect(bounds!.x + bounds!.width).toBeLessThanOrEqual(width);
    await expect(dialog.getByRole("button", { name: "Close camera preview" })).toBeVisible();
    await expect(dialog.getByRole("button", { name: "Next cam" })).toBeVisible();
    await dialog.getByRole("button", { name: "Close camera preview" }).click();
    await expect(dialog).toHaveCount(0);
  });
}

test("a failed local placeholder keeps its tile and does not fetch external images before a tap", async ({ page }) => {
  // Fulfilled at once, so the error fires before React hydrates the
  // server-rendered <img>: the case an onError handler alone never sees.
  const snapshots: string[] = [];
  await page.route("**/player/snapshot.php**", route => { snapshots.push(route.request().url()); return route.abort(); });
  await page.route("**/images/cam-placeholder.jpg", route => route.fulfill({ status: 404, contentType: "text/html", body: "" }));
  await page.goto("/resorts/ski-portillo/webcams");
  const summary = await page.getByTestId("webcams-summary").textContent();
  const listed = Number(summary?.match(/^(\d+) webcams? at/)?.[1]);
  expect(listed).toBeGreaterThan(0);
  const tiles = page.locator('ol[aria-label="Webcams"] > li');
  await expect(tiles).toHaveCount(listed);
  await expect(tiles.first().getByText("Preview unavailable · Tap to try")).toBeVisible();
  await expect(tiles.first().getByText(/Tap to load live cam/)).toHaveCount(0);
  await expect(tiles.first().locator('img[src*="cam-placeholder"]')).toHaveCount(0);
  expect(snapshots).toEqual([]);
  await expect(tiles).toHaveCount(listed);
});
