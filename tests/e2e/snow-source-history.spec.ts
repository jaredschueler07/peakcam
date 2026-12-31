import { expect, test } from "./local-catalog";

test("an unnamed SNOTEL station and an empty daily archive tell a consistent story", async ({ page }) => {
  // Breckenridge has a report and station ID, but the test ID has no name in the station index.
  const report = "/resorts/breckenridge/snow-report";
  await page.goto(report);
  await expect(page).toHaveTitle("Breckenridge Snow Report — Measured Conditions | PeakCam");
  await expect(page.locator('meta[name="description"]')).toHaveAttribute("content", /NRCS SNOTEL station/);
  await expect(page.getByRole("row").filter({ hasText: "42″" })).toContainText("SNOTEL");
  const explanation = page.getByRole("region", { name: "Where these numbers come from" });
  await expect(explanation).toContainText("NRCS SNOTEL station");
  await expect(explanation.getByRole("link")).toHaveAttribute("href", "/methodology#snotel");
  await expect(page.getByRole("main")).not.toContainText(/has no NRCS station|No daily model estimates/);

  await page.getByRole("navigation", { name: "Resort pages" }).getByRole("link", { name: "History" }).click();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Breckenridge snow history");
  await expect(page.getByText(/No daily measurements yet this season/)).toBeVisible();
  const season = page.getByRole("region", { name: "This season at a glance" });
  await expect(season).toContainText("once daily snowfall is available");
  await expect(season.locator("dl")).toHaveCount(0);
  await expect(page.locator("#season-curve-title")).toHaveCount(0);
  await expect(page.getByRole("main")).not.toContainText(/0 days measured|0 inches by|steady/);
  await season.getByRole("link", { name: "View the Breckenridge snow report" }).click();
  await expect(page).toHaveURL(report);
  await expect(explanation).toBeVisible();
});
