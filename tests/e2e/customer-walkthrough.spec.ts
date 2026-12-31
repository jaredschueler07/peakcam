import { expect, signIn, test, type Page } from "./local-catalog";

test("powder alerts find a full state and a nickname and keep selected mountains", async ({ page }) => {
  await page.goto("/alerts");
  const search = page.getByRole("textbox", { name: "Search resorts" });
  const basin = page.getByRole("button", { name: "Arapahoe Basin CO", exact: true });
  await search.fill("Colorado");
  await expect(basin).toBeVisible();
  await page.getByRole("button", { name: "Vail CO", exact: true }).click();
  await search.fill("A-basin");
  await expect(page.getByRole("button", { name: "Vail CO", exact: true })).toHaveCount(0);
  await basin.click();
  await search.fill("CO");
  await expect(basin).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByText("2 resorts selected")).toBeVisible();
  await search.fill("not a ski area");
  await expect(page.getByText("No resorts found.")).toBeVisible();
  await search.fill("ABasin");
  await expect(basin).toHaveAttribute("aria-pressed", "true");

  // Only the local test service recognizes this simulated email link.
  await page.getByRole("button", { name: /Continue →/ }).click();
  await page.getByRole("textbox", { name: "Email address" }).fill("alerts@example.invalid");
  await page.getByRole("button", { name: "Activate alerts" }).click();
  await expect(page.getByRole("heading", { name: "Check your inbox." })).toBeVisible();
  const settings = await page.context().newPage();
  await settings.goto("/alerts/manage?token=c_" + "1".repeat(64));
  await settings.getByRole("button", { name: "Confirm alerts" }).click();
  const filter = settings.getByRole("textbox", { name: "Filter resorts" });
  await filter.fill("Colorado");
  const vail = settings.getByRole("button", { name: "Remove Vail", exact: true });
  await expect(vail).toBeVisible();
  await filter.fill("A-basin");
  await expect(vail).toHaveCount(0);
  await expect(settings.getByRole("button", { name: "Remove Arapahoe Basin" })).toBeVisible();
  await filter.fill("Breck");
  await settings.getByRole("button", { name: "Add Breckenridge" }).click();
  await settings.getByRole("button", { name: "Save changes" }).click();
  await expect(settings.getByRole("button", { name: "Saved", exact: true })).toBeVisible();
});

test("the detailed rider report only asks guests to sign in", async ({ page }) => {
  await signIn(page);
  await page.goto("/resorts/breckenridge");
  const prompt = page.getByText(/Sign in for a full report/);
  const signOut = page.getByRole("button", { name: "Sign out", exact: true });
  await expect(signOut).toBeVisible();
  await expect(prompt).toHaveCount(0);
  const report = page.locator("form").filter({ has: page.getByLabel("Notes (optional)") });
  for (const option of ["Packed", "Foggy", "Breezy", "Groomed"]) {
    await report.getByRole("button", { name: option, exact: true }).click();
  }
  await expect(report.getByRole("button", { name: "Submit Report", exact: true })).toBeEnabled();
  await signOut.click();
  await expect(prompt).toBeVisible();
  await expect(page.getByRole("button", { name: "Sign in to Submit Report" })).toBeVisible();
  await expect(signOut).toHaveCount(0);
});

test("an empty dashboard offers a way to get started without unusable controls", async ({ page }) => {
  await page.goto("/dashboard");
  await expect(page.getByRole("link", { name: /Sign in to My Peak/ })).toBeVisible();
  const controls = page.getByRole("button", { name: /Customize layout|List layout|Grid layout/ });
  await expect(controls).toHaveCount(0);
  await signIn(page);
  await page.goto("/dashboard");
  await expect(page.getByText("Your dashboard is empty.")).toBeVisible();
  await expect(controls).toHaveCount(0);
});

async function saveMountain(page: Page, name: string) {
  await page.goto("/resorts/" + name.toLowerCase());
  const save = page.getByRole("button", { name: "Save " + name + " to your mountains" });
  await expect(save).toHaveAttribute("title", "Save " + name + " to your mountains");
  const write = page.waitForResponse((res) => res.url().includes("/user_favorites") && res.request().method() === "POST");
  await save.click();
  expect((await write).ok()).toBeTruthy();
  await expect(page.getByRole("button", { name: "Remove " + name + " from your saved mountains" })).toBeVisible();
}

test("My Peak remembers desktop view and order, keeps phones in list view and removes a favorite", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await signIn(page);
  await saveMountain(page, "Vail");
  await saveMountain(page, "Breckenridge");
  await page.goto("/dashboard");
  const list = page.getByRole("button", { name: "List layout", exact: true });
  const grid = page.getByRole("button", { name: "Grid layout", exact: true });
  const names = page.locator("section h3").filter({ hasText: /Vail|Breckenridge/ });
  await expect(list).toHaveAccessibleDescription("Currently showing the grid.");
  await list.click();
  await expect(names).toHaveText(["Vail", "Breckenridge"]);
  await page.reload();
  await expect(grid).toBeVisible();
  await expect(grid).toHaveAccessibleDescription("Currently showing the list.");
  await expect(grid).not.toHaveAttribute("aria-pressed", /.+/);
  await expect(names).toHaveText(["Vail", "Breckenridge"]);
  await page.getByRole("button", { name: "Customize layout" }).click();
  const write = page.waitForResponse((res) => res.url().includes("/dashboard_layouts") && res.request().method() === "POST");
  await page.getByRole("button", { name: "Move down" }).first().click();
  expect((await write).ok()).toBeTruthy();
  await page.getByRole("button", { name: "Finish editing" }).click();
  await page.reload();
  await expect(names).toHaveText(["Breckenridge", "Vail"]);
  await grid.click();
  await expect(list).toBeVisible();
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await expect(names).toHaveText(["Breckenridge", "Vail"]);
  await expect(list.or(grid)).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 850 });
  await expect(list).toBeVisible();
  await page.goto("/resorts/vail");
  const remove = page.getByRole("button", { name: "Remove Vail from your saved mountains" });
  const deletion = page.waitForResponse((res) => res.url().includes("/user_favorites") && res.request().method() === "DELETE");
  await remove.click();
  expect((await deletion).ok()).toBeTruthy();
  await page.goto("/dashboard");
  await list.click();
  await expect(names).toHaveText(["Breckenridge"]);
  // The camera has a separate load button at the center of the card.
  await page.getByRole("link", { name: "Open Breckenridge" }).click({ position: { x: 62, y: 34 } });
  await expect(page).toHaveURL("/resorts/breckenridge");
  await expect(page.getByRole("button", { name: "Remove Breckenridge from your saved mountains" })).toBeVisible();
});

test("the layout switch works for this visit when browser preference storage is blocked", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 850 });
  await signIn(page);
  await saveMountain(page, "Vail");
  await page.addInitScript(() => {
    // Keep the test session intact and deny just this UI preference.
    for (const method of ["getItem", "setItem"] as const) {
      const blocked = new Proxy(Storage.prototype[method], {
        apply(target, storage, args) {
          if (args[0] === "peakcam:dashboard-view") throw new DOMException("Storage disabled", "SecurityError");
          return Reflect.apply(target, storage, args);
        },
      });
      Object.defineProperty(Storage.prototype, method, { value: blocked });
    }
  });
  await page.goto("/dashboard");
  await page.getByRole("button", { name: "List layout", exact: true }).click();
  await expect(page.locator("section h3").filter({ hasText: "Vail" })).toBeVisible();
  await page.getByRole("button", { name: "Grid layout", exact: true }).click();
  await expect(page.getByRole("button", { name: "List layout", exact: true })).toBeVisible();
});
