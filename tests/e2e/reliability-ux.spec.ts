import { test, expect, type Locator } from '@playwright/test';

test('static server fallback has a useful document title', async ({ page }) => {
  const response = await page.goto('/500');
  expect(response?.status()).toBe(500);
  await expect(page).toHaveTitle('Temporarily unavailable | PeakCam');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('We couldn’t load this page.');
});

test('signup marker cleanup preserves other query parameters and the fragment', async ({ page }) => {
  await page.goto('/auth?welcome=signup&keep=yes#alerts');
  await expect(page).toHaveURL(/\/auth\?keep=yes#alerts$/);
  await page.reload();
  await expect(page).toHaveURL(/\/auth\?keep=yes#alerts$/);
});

for (const width of [390, 1440]) {
  test(`home skip link bypasses all repeated navigation at ${width}px`, async ({ page, browserName }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/');
    const tab = browserName === 'webkit' ? 'Alt+Tab' : 'Tab';
    await page.keyboard.press(tab);
    await expect(page.getByRole('link', { name: 'Skip to main content' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(page.locator('#main-content')).toBeFocused();
    await page.keyboard.press(tab);
    const search = page.getByPlaceholder(/Search \d+ resorts/);
    await expect(search).toBeFocused();
    // Audit #14: the field has a name of its own and sits in a search landmark.
    await expect(page.getByRole('search').getByRole('textbox', { name: 'Search resorts' })).toBeFocused();
    await expect(page.getByRole('search')).toHaveCount(1);
    await expect(search).toBeInViewport();
    // The fixed header must not obscure the destination.
    await expect.poll(async () => (await search.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(64);
  });
}

// Audit #11: the hero, its CTA and the first resort cards shipped with an
// inline `opacity:0` that only hydration removed. Opacity is read from the
// computed style (Playwright counts an opacity:0 element as visible), and
// multiplied up the tree so a dimmed wrapper fails too.
const effectiveOpacity = (locator: Locator) => locator.evaluate((element) => {
  let opacity = 1;
  for (let node: Element | null = element; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
  return opacity;
});

test('home hero, CTA and first resort card are visible without JavaScript', async ({ browser }) => {
  const context = await browser.newContext({ javaScriptEnabled: false, viewport: { width: 1280, height: 800 } });
  try {
    const page = await context.newPage();
    await page.goto('/');
    const heading = page.getByRole('heading', { level: 1, name: 'Where’s it good?' });
    await expect(heading).toBeVisible();
    await expect.poll(() => effectiveOpacity(heading)).toBe(1);
    const cta = page.locator('a[href="#conditions"]');
    await expect(cta).toBeVisible();
    await expect.poll(() => effectiveOpacity(cta)).toBe(1);
    const card = page.getByTestId('resort-card').first();
    // Scroll the card's content-visibility wrapper on screen first: a browser
    // does not update the style of content it is skipping, so an off-screen
    // card can report a stale mid-entrance opacity that is never painted.
    await card.evaluate((element) => element.parentElement?.scrollIntoView({ block: 'center' }));
    await expect.poll(() => effectiveOpacity(card)).toBe(1);
    await expect(card).toHaveCSS('transform', 'none');
    // The live-feed section is in the document flow, not a hidden streamed
    // segment that only an inline script reveals.
    await expect(page.getByRole('heading', { level: 2, name: 'Live feeds.' })).toBeVisible();
    await expect(page.locator('div[hidden][id^="S:"]')).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('home entrances are CSS animations that reduced motion switches off', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/');
  const heading = page.getByRole('heading', { level: 1, name: 'Where’s it good?' });
  const card = page.getByTestId('resort-card').first();
  // The control: the entrance classes resolve to real keyframes.
  await expect(heading).toHaveCSS('animation-name', 'hero-fade');
  await expect(card).toHaveCSS('animation-name', 'enter-rise');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect(heading).toHaveCSS('animation-name', 'none');
  await expect(card).toHaveCSS('animation-name', 'none');
  await expect.poll(() => effectiveOpacity(heading)).toBe(1);
});

// Audit #12: the "Dig deeper" showcase is in the DOM twice on purpose, under
// the "Best right now" strip from md up and after the second card on phones.
// Exactly one copy may be displayed at any width.
for (const [width, shown, hidden] of [[390, 'feature-showcase-inline', 'feature-showcase-wide'], [1440, 'feature-showcase-wide', 'feature-showcase-inline']] as const) {
  test(`home shows exactly one copy of the feature showcase at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 1000 });
    await page.goto('/');
    const sections = page.locator('section[aria-label="More PeakCam features"]');
    await expect(sections).toHaveCount(2);
    await expect(sections.filter({ visible: true })).toHaveCount(1);
    await expect(page.getByTestId(shown)).toBeVisible();
    await expect(page.getByTestId(shown).locator('section[aria-label="More PeakCam features"]')).toBeVisible();
    await expect(page.getByTestId(hidden)).toBeHidden();
    await expect(page.getByRole('region', { name: 'More PeakCam features' })).toHaveCount(1);
  });
}

// Audit #13: "The Goods" was defined only by a hover tooltip on the md+ chip.
// It is a toggle with an accessible description, a visible hint in the phone
// filter sheet, and a visible state on the result count while it is on.
test('"The Goods" says what it filters, reports its state and shows it on the result count', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const chip = page.getByRole('button', { name: 'The Goods' });
  const count = page.getByText(/Latest reports · \d+ of \d+/);
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveAccessibleDescription('Resorts whose conditions rating is Great or Good.');
  await expect(count).toHaveText('Latest reports · 9 of 9');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(count).toHaveText('Latest reports · 7 of 9 · Conditions: Great or Good only');
  await expect(page.locator('[data-resort-slug="keystone"]')).toHaveCount(0);

  // The sheet is a modal dialog, so it carries its own visible definition.
  await page.getByRole('button', { name: /^Filters/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Filters and sort' });
  await expect(sheet.getByText('The Goods: resorts whose conditions rating is Great or Good.')).toBeVisible();
  const sheetChip = sheet.getByRole('button', { name: 'The Goods' });
  await expect(sheetChip).toHaveAttribute('aria-pressed', 'true');
  await expect(sheetChip).toHaveAccessibleDescription('The Goods: resorts whose conditions rating is Great or Good.');
  await expect(sheet.getByRole('button', { name: 'Fair', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await sheetChip.click();
  await expect(sheetChip).toHaveAttribute('aria-pressed', 'false');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(count).toHaveText('Latest reports · 9 of 9');

  // From md up the phone chip is display:none: still one chip, same description.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveAccessibleDescription('Resorts whose conditions rating is Great or Good.');
});

// Audit #16: no production feed writes trail counts, so "Runs" was an em dash
// on every card. The stat is shown when the report has the count (Breckenridge
// in the fixture) and left out when it does not (Beaver Creek).
test('home cards show Runs only for a resort whose report carries the count', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const counted = page.locator('[data-resort-slug="breckenridge"]').getByTestId('resort-card-stats');
  await expect(counted.locator('> div')).toHaveCount(4);
  await expect(counted).toContainText('27/34');
  await expect(counted).toContainText('Runs');
  const unknown = page.locator('[data-resort-slug="beaver-creek"]').getByTestId('resort-card-stats');
  await expect(unknown.locator('> div')).toHaveCount(3);
  await expect(unknown).toContainText('Base');
  await expect(unknown).not.toContainText('Runs');
  await expect(unknown).not.toContainText('—');
  // The three cells share the row: the strip is as wide as its four-cell neighbour's.
  const [wide, narrow] = await Promise.all([counted.boundingBox(), unknown.boundingBox()]);
  expect(Math.abs((wide?.width ?? 0) - (narrow?.width ?? -99))).toBeLessThan(1);
});

// Audit #20: (a) the poster nav and the sticky header's nav both stay, each
// with its own label; (b) on a touch screen the poster links and the filter
// chips are at least 44px tall. Both projects emulate a coarse pointer.
test('home navs are labelled and touch targets reach 44px on a coarse pointer', async ({ page }) => {
  await page.goto('/');
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
  const height = async (locator: Locator) => (await locator.boundingBox())?.height ?? 0;

  // Phone: "The Goods" sits between two 44px buttons and used to be 40px.
  const chip = page.getByRole('button', { name: 'The Goods' });
  await expect.poll(() => height(chip)).toBeGreaterThanOrEqual(44);
  const poster = page.getByRole('navigation', { name: 'Page top navigation' });
  const header = page.getByRole('navigation', { name: 'Main navigation' });
  await expect(poster).toHaveCount(0);
  await expect(header).toHaveCount(0);
  await page.getByRole('button', { name: 'Toggle menu' }).click();
  await expect(header).toHaveCount(1);
  await page.getByRole('button', { name: 'Toggle menu' }).click();

  // Tablet portrait: the poster nav shows from md, the header's links from lg.
  await page.setViewportSize({ width: 820, height: 1180 });
  await expect(poster).toBeVisible();
  await expect(header).toHaveCount(0);
  const links = poster.getByRole('link').filter({ hasNotText: 'PeakCam' });
  expect(await links.count()).toBeGreaterThanOrEqual(5);
  for (const link of await links.all()) expect(await height(link), await link.innerText()).toBeGreaterThanOrEqual(44);
  await expect(poster.getByRole('link', { name: 'Sign In' })).toBeVisible();
  for (const name of ['Fresh Snow', 'The Goods', 'Any Condition', /All States/]) {
    expect(await height(page.getByRole('button', { name }))).toBeGreaterThanOrEqual(44);
  }

  // Desktop width: both navs are on the page, told apart by name.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(poster).toHaveCount(1);
  await expect(header).toHaveCount(1);
});

for (const width of [360, 390]) {
  test(`auth heading fits at 200 percent root text size at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.goto('/auth');
    await page.evaluate(() => { document.documentElement.style.fontSize = '200%'; });
    await page.evaluate(() => document.fonts.ready);
    const heading = page.getByRole('heading', { name: 'Keep your mountains in one place.' });
    await expect(heading).toBeVisible();
    const dimensions = await heading.evaluate((element) => {
      const bounds = element.getBoundingClientRect();
      const range = document.createRange();
      range.selectNodeContents(element);
      return { width: element.clientWidth, scrollWidth: element.scrollWidth,
        lines: [...range.getClientRects()].map(line => ({ left: line.left, right: line.right })),
        left: bounds.left, right: bounds.right };
    });
    const pageWidth = await page.evaluate(() => ({ viewport: window.innerWidth,
      document: document.documentElement.scrollWidth, body: document.body.scrollWidth }));
    expect(pageWidth.document).toBeLessThanOrEqual(pageWidth.viewport);
    expect(pageWidth.body).toBeLessThanOrEqual(pageWidth.viewport);
    expect(dimensions.scrollWidth).toBeLessThanOrEqual(dimensions.width + 1);
    for (const line of dimensions.lines) {
      expect(line.left).toBeGreaterThanOrEqual(dimensions.left - 1);
      expect(line.right).toBeLessThanOrEqual(dimensions.right + 1);
    }
  });
}

test('keyboard skip link moves focus to main and continues within it', async ({ page, browserName }) => {
  await page.goto('/auth');
  // WebKit follows macOS's default: Option+Tab includes links in navigation.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  const skip = page.getByRole('link', { name: 'Skip to main content' });
  await expect(skip).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(page.locator('#main-content')).toBeFocused();
  // WebKit follows macOS's default: Option+Tab includes links in navigation.
  await page.keyboard.press(browserName === 'webkit' ? 'Alt+Tab' : 'Tab');
  await expect(page.locator('main').getByRole('link', { name: 'PeakCam', exact: true })).toBeFocused();
});
