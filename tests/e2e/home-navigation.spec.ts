import { expect, test, type Page } from "./local-catalog";

const search = (page: Page) => page.getByRole("search").getByRole("textbox", { name: "Search resorts" });
const vailResults = (page: Page) => page.getByRole("heading", { name: "1 resort for “Vail”" });
const conditions = (page: Page) => page.getByRole("heading", { name: "Today's conditions." });
const vail = (page: Page) => page.getByTestId("resort-card").getByRole("heading", { name: "Vail", exact: true });

test("a search typed before hydration survives startup and Back", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  let release!: () => void;
  const startup = new Promise<void>((resolve) => { release = resolve; });
  await page.route("**/_next/static/**", async (route) => {
    if (route.request().resourceType() === "script") await startup;
    await route.fallback();
  });
  try {
    await page.goto("/", { waitUntil: "commit" });
    await search(page).fill("Vail");
  } finally {
    release();
  }
  await expect(vailResults(page)).toBeVisible();
  await expect(search(page)).toHaveValue("Vail");
  await expect(page.getByTestId("resort-card")).toHaveCount(1);
  await vail(page).click();
  await expect(page.getByRole("heading", { level: 1, name: "Vail" })).toBeVisible();
  await page.goBack();
  await expect(search(page)).toHaveValue("Vail");
  await expect(vailResults(page)).toBeVisible();
});

for (const [width, height] of [[1360, 850], [390, 844]]) {
  test.describe(`Home search at ${width}px`, () => {
    test.use({ viewport: { width, height }, isMobile: width === 390, hasTouch: width === 390 });

    test("Enter reveals the matching resort and Back restores the search", async ({ page }) => {
      await page.goto("/");
      const historyLength = await page.evaluate(() => history.length);
      await search(page).pressSequentially("Vail");
      await expect(vailResults(page)).toHaveAttribute("aria-live", "polite");
      await search(page).press("Enter");
      await expect(vailResults(page)).toBeFocused();
      await expect(vail(page)).toBeInViewport({ ratio: 1 });
      await expect(page.getByTestId("resort-card")).toHaveCount(1);
      expect(await page.evaluate(() => history.length)).toBe(historyLength);

      const resortHeading = page.getByRole("heading", { level: 1, name: "Vail" });
      await vail(page).click();
      await expect(resortHeading).toBeVisible();
      // Back as soon as the detail renders. A smooth scroll from that page
      // used to continue over the restored results in WebKit.
      await page.goBack();
      await expect(page).toHaveURL("/");
      await expect(vailResults(page)).toBeVisible();
      await expect(search(page)).toHaveValue("Vail");
      await expect(page.getByTestId("resort-card")).toHaveCount(1);
      await expect(vail(page)).toBeInViewport({ ratio: 1 });
      if (width === 1360) {
        // Also return after the resort page has settled. Scroll anchoring can
        // leave a little less padding while all the content is still visible.
        await vail(page).click();
        const breadcrumb = page.getByRole("navigation", { name: "Breadcrumb" });
        await expect(resortHeading).toBeInViewport({ ratio: 1 });
        await expect(breadcrumb).toBeInViewport({ ratio: 1 });
        await expect.poll(() => breadcrumb.evaluate(async (nav) => {
          const top = nav.getBoundingClientRect().top;
          for (let frame = 0; frame < 3; frame++) {
            await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
            if (nav.getBoundingClientRect().top !== top) return false;
          }
          const header = document.querySelector("header");
          return !!header && top >= header.getBoundingClientRect().bottom;
        }), { message: "The breadcrumb should settle below the sticky header." }).toBe(true);
        await page.goBack();
        await expect(search(page)).toHaveValue("Vail");
        await expect(vail(page)).toBeInViewport({ ratio: 1 });
      }
      await page.getByRole("button", { name: "Clear search" }).click();
      await expect(search(page)).toBeFocused();
      await expect(page.getByTestId("resort-card")).toHaveCount(9);
    });
  });
}

test.describe("Desktop browsing history", () => {
  test.use({ viewport: { width: 1360, height: 850 }, isMobile: false, hasTouch: false });

  test("Back from Snow Report restores the actual home screen after a hash jump", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("link", { name: /See conditions/ }).click();
    await expect(page).toHaveURL("/#conditions");
    const report = page.getByRole("navigation", { name: "Main navigation" }).getByRole("link", { name: "Snow Report" });
    const reportHeading = page.getByRole("heading", { level: 1, name: "Snow Report" });
    // A native hash jump once left the report mounted even though the URL
    // had returned to home. Exercise that entry before any filter edits.
    await report.click();
    await expect(reportHeading).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/#conditions");
    await expect(conditions(page)).toBeVisible();
    await expect(reportHeading).toHaveCount(0);

    const selected = ["Live Cams", "The Goods", "Name"].map(name => page.getByRole("button", { name, exact: true }));
    for (const button of selected) await button.click();
    await expect(page.getByTestId("resort-card")).toHaveCount(3);
    await report.click();
    await expect(reportHeading).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/#conditions");
    await expect(conditions(page)).toBeVisible();
    for (const button of selected) await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(page.getByTestId("resort-card")).toHaveCount(3);
    await page.goForward();
    await expect(reportHeading).toBeVisible();
    await page.goBack();
    await expect(page.getByTestId("resort-card")).toHaveCount(3);
    await page.reload();
    await expect(page.getByTestId("resort-card")).toHaveCount(3);
  });

  test("a direct search can be revised and cleared without losing unrelated URL parts", async ({ page }) => {
    await page.goto("/?q=Vail&keep=yes#conditions");
    await expect(search(page)).toHaveValue("Vail");
    await expect(vail(page)).toBeInViewport();
    await expect(page).toHaveURL("/?q=Vail&keep=yes#conditions");
    await search(page).fill("no such resort xyz");
    await search(page).press("Enter");
    await expect(page.getByRole("heading", { name: "0 resorts for “no such resort xyz”" })).toBeFocused();
    await expect(page.getByText("No resorts found.", { exact: true })).toBeInViewport();
    await page.getByRole("button", { name: /Clear search →/ }).click();
    await expect(page).toHaveURL("/?keep=yes#conditions");
    await page.reload();
    await expect(search(page)).toHaveValue("");
    await expect(page.getByTestId("resort-card")).toHaveCount(9);
  });

  test("two Back steps from a compared resort restore the original home search", async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto("/");
    await page.getByRole("link", { name: /See conditions/ }).click();
    await expect(page).toHaveURL("/#conditions");
    await search(page).fill("Vail");
    await search(page).press("Enter");
    await expect(vail(page)).toBeInViewport({ ratio: 1 });
    await page.getByRole("button", { name: "Compare Vail with other resorts" }).click();
    await expect(page).toHaveURL("/compare?resorts=vail");
    await expect(page.getByRole("heading", { name: "Compare resorts." })).toBeVisible();
    const compare = page.getByRole("link", { name: "Vail", exact: true });
    await compare.scrollIntoViewIfNeeded();
    await expect(compare).toBeInViewport();
    await compare.click();
    await expect(page.getByRole("heading", { level: 1, name: "Vail" })).toBeVisible();
    await page.goBack();
    await expect(compare).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL("/#conditions");
    await expect(vailResults(page)).toBeVisible();
    await expect(search(page)).toHaveValue("Vail");
    await expect(page.getByTestId("resort-card")).toHaveCount(1);
  });
});
