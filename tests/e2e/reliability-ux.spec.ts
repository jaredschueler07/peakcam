import { test, expect, localCatalogOnly, type Locator } from './local-catalog';
import { isOffSeason } from '../../lib/map-utils';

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
    await localCatalogOnly(context);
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
// filter sheet, and a visible state on the result count while it is on. It
// filters on the Snow Score: the fixture scores Keystone 62 (conditions Fair)
// and Loveland 48 (conditions Good).
test('"The Goods" says what it filters, reports its state and shows it on the result count', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');
  const chip = page.getByRole('button', { name: 'The Goods' });
  const count = page.getByText(/Latest reports · \d+ of \d+/);
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveAccessibleDescription('Resorts whose Snow Score is Great or Good (55 or higher).');
  await expect(count).toHaveText('Latest reports · 9 of 9');
  await chip.click();
  await expect(chip).toHaveAttribute('aria-pressed', 'true');
  await expect(count).toHaveText('Latest reports · 7 of 9 · Snow Score: Great or Good only');
  await expect(page.locator('[data-resort-slug="keystone"]')).toHaveCount(1);
  await expect(page.locator('[data-resort-slug="loveland"]')).toHaveCount(0);
  await expect(page.locator('[data-resort-slug="beaver-creek"]')).toHaveCount(0);

  // The sheet is a modal dialog, so it carries its own visible definition.
  await page.getByRole('button', { name: /^Filters/ }).click();
  const sheet = page.getByRole('dialog', { name: 'Filters and sort' });
  await expect(sheet.getByText('Snow Score', { exact: true })).toBeVisible();
  await expect(sheet.getByText('The Goods: resorts whose Snow Score is Great or Good (55 or higher).')).toBeVisible();
  const sheetChip = sheet.getByRole('button', { name: 'The Goods' });
  await expect(sheetChip).toHaveAttribute('aria-pressed', 'true');
  await expect(sheetChip).toHaveAccessibleDescription('The Goods: resorts whose Snow Score is Great or Good (55 or higher).');
  await expect(sheet.getByRole('button', { name: 'Fair', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await sheetChip.click();
  await expect(sheetChip).toHaveAttribute('aria-pressed', 'false');
  await sheet.getByRole('button', { name: 'Done' }).click();
  await expect(count).toHaveText('Latest reports · 9 of 9');

  // From md up the phone chip is display:none: still one chip, same description.
  await page.setViewportSize({ width: 1440, height: 1000 });
  await expect(chip).toHaveCount(1);
  await expect(chip).toHaveAttribute('aria-pressed', 'false');
  await expect(chip).toHaveAccessibleDescription('Resorts whose Snow Score is Great or Good (55 or higher).');
});

// The Snow Score is a card's one verdict. The fixture scores every resort but
// Beaver Creek, which falls back to its conditions rating under that name.
test('a home card shows one verdict: the Snow Score, or the labelled conditions rating', async ({ page }) => {
  // The fixture's resorts are in Colorado: from May to October their cards say Off-season instead.
  test.skip(isOffSeason(39.4, new Date()), 'the cards show no verdict in the local summer');
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const verdict = (slug: string) => page.locator(`[data-resort-slug="${slug}"] [data-rating-system]`);
  await expect(verdict('vail')).toHaveText('Snow Score77 GREAT');
  await expect(verdict('vail')).toHaveAttribute('data-rating-system', 'score');
  await expect(verdict('beaver-creek')).toHaveText('ConditionsFAIR');
  await expect(verdict('beaver-creek')).toHaveAttribute('data-rating-system', 'conditions');
  // The status the score counted is in the caption; the conditions rating gets
  // its own line only where it outranks the score's word.
  await expect(verdict('winter-park')).toHaveText('Snow Score · Pre-season57 GOOD');
  await expect(verdict('loveland')).toHaveText('Snow Score48 FAIRConditions today: Good');
  await expect(page.getByTestId('snow-scores-unavailable')).toHaveCount(0);
});

test('the rating chips and the Best sort read the Snow Score', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page.goto('/');
  const cards = page.getByTestId('resort-card');
  const order = () => cards.evaluateAll((elements) => elements.map((element) => element.getAttribute('data-resort-slug')));
  await expect(cards).toHaveCount(9);

  // Popular: the curated two, then the Best order. Best: highest score first, the unscored resort last in its tier.
  const best = ['breckenridge', 'vail', 'arapahoe-basin', 'steamboat', 'keystone', 'copper-mountain', 'winter-park', 'loveland', 'beaver-creek'];
  await expect.poll(order).toEqual(['vail', 'breckenridge', ...best.slice(2)]);
  await page.getByRole('button', { name: 'Best', exact: true }).click();
  await expect.poll(order).toEqual(best);

  await expect(page.getByTestId('rating-filter-basis')).toHaveText('Snow Score');
  const chip = (name: string) => page.getByRole('button', { name, exact: true });
  await chip('Fair').click();
  await expect.poll(order).toEqual(['loveland', 'beaver-creek']);
  await chip('Great').click();
  await expect.poll(order).toEqual(['breckenridge', 'vail']);
  // Literal: a pre-season resort with a Good score stays in, under its caption.
  await chip('Good').click();
  await expect.poll(order).toEqual(['arapahoe-basin', 'steamboat', 'keystone', 'copper-mountain', 'winter-park']);
  await chip('Any Score').click();
  await expect(cards).toHaveCount(9);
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
  // This is an NRCS station observation, not a resort-reported base depth.
  await expect(unknown).toContainText('26″');
  await expect(unknown).toContainText('Station');
  await expect(unknown).toContainText('SNOTEL station snow depth');
  await expect(unknown).not.toContainText('Runs');
  await expect(unknown).not.toContainText('—');
  // The three cells share the row: the strip is as wide as its four-cell neighbour's.
  const [wide, narrow] = await Promise.all([counted.boundingBox(), unknown.boundingBox()]);
  expect(Math.abs((wide?.width ?? 0) - (narrow?.width ?? -99))).toBeLessThan(1);
  await page.locator('#resort-search').fill('Beaver Creek');
  await expect(page.getByTestId('resort-card')).toHaveCount(1);
  await expect(unknown).toContainText('Station');
  await expect(unknown).not.toContainText('Runs');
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
  for (const name of ['Fresh Snow', 'The Goods', 'Any Score', /All States/]) {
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

for (const width of [390, 1440]) {
  test(`resort search brings matches below the sticky filters at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/');
    const search = page.locator('#resort-search');
    const cards = page.getByTestId('resort-card');
    await expect(cards).toHaveCount(9);
    await search.fill('Colorado');
    await expect(page.getByRole('heading', { name: '9 resorts for “Colorado”' })).toBeVisible();
    await expect(page.getByTestId('feature-showcase-wide')).toHaveCount(0);
    await expect(page.getByTestId('feature-showcase-inline')).toHaveCount(0);
    await cards.last().scrollIntoViewIfNeeded();
    await search.fill('A-Basin');
    await expect(search).toBeFocused();
    await expect(cards).toHaveCount(1);
    await expect(cards).toHaveAttribute('data-resort-slug', 'arapahoe-basin');
    await expect(cards).toBeInViewport();
    const bar = (await page.locator('#main-content').boundingBox())!;
    const card = (await cards.boundingBox())!;
    expect(card.y).toBeGreaterThanOrEqual(bar.y + bar.height - 1);
    expect(card.y - (bar.y + bar.height)).toBeLessThan(150);
    await search.press('Enter');
    await expect(page.getByRole('heading', { name: '1 resort for “A-Basin”' })).toBeFocused();
    await page.getByRole('button', { name: 'Clear search', exact: true }).click();
    await expect(search).toBeFocused();
    await expect(cards).toHaveCount(9);
    await expect(page.getByRole('region', { name: 'More PeakCam features' })).toBeVisible();
  });
}

test('resort search deep links, sorting, filters and empty states', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto('/?q=keystone');
  const search = page.locator('#resort-search');
  const cards = page.getByTestId('resort-card');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  await expect(search).toHaveValue('keystone');
  await expect(cards).toHaveCount(1);
  await expect(cards).toBeInViewport();
  await button('Fair').click();
  await expect(cards).toHaveCount(0);
  await expect(page.getByText('No resorts found.')).toBeInViewport();
  await button('Clear all filters →').click();
  await expect(search).toHaveValue('keystone');
  await expect(cards).toHaveCount(1);
  await search.fill('CO');
  await expect(button('Relevance')).toHaveAttribute('aria-pressed', 'true');
  await button('Best').click();
  await expect(cards.first()).toHaveAttribute('data-resort-slug', 'breckenridge');
  await search.fill('zzzxzz');
  await expect(page.getByText('No resorts found.')).toBeInViewport();
  await search.press('Escape');
  await expect(search).toHaveValue('');
  await expect(button('Popular')).toHaveAttribute('aria-pressed', 'true');
});
