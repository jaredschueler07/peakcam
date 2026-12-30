import { test, expect, type Page } from '@playwright/test';
const fixture = 'http://127.0.0.1:3119';
async function requests(page: Page) { return (await page.request.get(`${fixture}/_test/requests`)).json(); }
async function signIn(page: Page) {
  await page.goto('/auth?next=/account');
  await page.getByLabel('Email address', { exact: true }).fill('fixture@example.invalid');
  await page.getByLabel('Password', { exact: true }).fill('Fixture-password-2026');
  await page.locator('form').getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Your account.'})).toBeVisible();
}
test.beforeEach(async ({ page }) => { await page.request.get(`${fixture}/_test/reset`); });

test('protected account redirects logged-out visitors and preserves their destination', async ({page}) => {
  await page.goto('/account');
  await expect(page).toHaveURL(/\/auth\?next=%2Faccount$/);
  await expect(page.getByRole('button',{name:'Save password',exact:true})).toHaveCount(0);
});

test('signup resend uses confirmation endpoint and cooldown survives changing modes', async ({page}) => {
  await page.clock.install();
  await page.goto('/auth');
  await page.getByRole('button',{name:'Sign up',exact:true}).click();
  await page.getByLabel('Email address',{exact:true}).fill('fixture@example.invalid');
  await page.getByLabel('Password',{exact:true}).fill('Fixture-password-2026');
  await page.getByRole('button',{name:'Create account',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('needs confirmation');
  await expect(page.getByRole('button',{name:/Resend in/})).toBeDisabled();
  await page.clock.runFor(61_000);
  await page.getByRole('button',{name:'Resend email',exact:true}).click();
  await expect.poll(async()=> (await requests(page)).filter((x:{path:string})=>x.path==='/auth/v1/resend').length).toBe(1);
  expect((await requests(page)).filter((x:{path:string})=>x.path==='/auth/v1/signup')).toHaveLength(1);
  await page.getByRole('button',{name:'Back to sign in',exact:true}).click();
  await page.getByRole('button',{name:'Resend account confirmation',exact:true}).click();
  await expect(page.getByRole('button',{name:/Try again in/})).toBeDisabled();
});

test('email codes handle expiration, establish a session and never enter the URL', async ({page}) => {
  await page.goto('/auth?next=/account');
  await page.getByRole('button',{name:'Email me a sign-in code instead'}).click();
  await page.getByLabel('Email address',{exact:true}).fill('fixture@example.invalid');
  await page.getByRole('button',{name:'Email sign-in code',exact:true}).click();
  await page.getByLabel('Sign-in code',{exact:true}).fill('000000');
  await page.getByRole('button',{name:'Verify code',exact:true}).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('expired or has already been used');
  await page.getByLabel('Sign-in code',{exact:true}).fill('123456');
  await page.getByRole('button',{name:'Verify code',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Your account.'})).toBeVisible();
  expect(page.url()).not.toContain('123456');
  expect(page.url()).not.toContain('token');
});

test('account password validation and all-device logout use the authenticated session', async ({page}) => {
  await signIn(page);
  await page.getByLabel('New password',{exact:true}).fill('Fixture-new-password');
  await page.getByLabel('Confirm new password',{exact:true}).fill('different');
  await page.getByRole('button',{name:'Save password',exact:true}).click();
  await expect(page.locator('main').getByRole('alert')).toHaveText('Passwords don’t match.');
  expect((await requests(page)).filter((x:{method:string})=>x.method==='PUT')).toHaveLength(0);
  await page.getByLabel('Confirm new password',{exact:true}).fill('Fixture-new-password');
  await page.getByRole('button',{name:'Save password',exact:true}).click();
  await expect(page.getByRole('status')).toHaveText('Your new password is ready to use.');
  await page.getByRole('button',{name:'Sign out all devices',exact:true}).click();
  await expect(page).toHaveURL(/\/auth$/);
  expect((await requests(page)).some((x:{path:string,scope:string})=>x.path==='/auth/v1/logout'&&x.scope==='global')).toBe(true);
  await page.goto('/account');
  await expect(page).toHaveURL(/\/auth\?next=%2Faccount$/);
});

test('sign-in errors are actionable without reflecting private provider details', async ({page}) => {
  await page.goto('/auth');
  await page.getByLabel('Email address',{exact:true}).fill('wrong@example.invalid');
  await page.getByLabel('Password',{exact:true}).fill('Fixture-password');
  await page.locator('form').getByRole('button',{name:'Sign in',exact:true}).click();
  await expect(page.locator('main').getByRole('alert')).toContainText('email or password is incorrect');
  await expect(page.locator('main').getByRole('alert')).not.toContainText('Private backend');
});

test('account deletion explains the email fallback without a session', async ({ page }) => {
  const response = await page.goto('/account/delete');
  const headers = response?.headers();
  expect(headers?.['content-security-policy']).toContain("frame-ancestors 'self'");
  expect(headers?.['content-security-policy-report-only']).not.toContain('frame-ancestors');
  expect(headers?.['x-frame-options']).toBe('SAMEORIGIN');
  await expect(page.getByRole('heading', { name: 'Delete your PeakCam account' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Sign in to PeakCam' })).toHaveAttribute('href', '/auth?next=%2Faccount%2Fdelete');
  await expect(page.getByRole('link', { name: 'hello@peakcam.io' }).first()).toHaveAttribute('href', 'mailto:hello@peakcam.io');
  await expect(page.getByRole('button', { name: 'Request deletion' })).toHaveCount(0);
  await expect(page.locator('meta[name="robots"]')).toHaveAttribute('content', /noindex/);
});

test('account deletion needs a separate review and confirmation and restores its receipt', async ({ page }) => {
  await signIn(page);
  const account = { account_id: '11111111-1111-4111-8111-111111111111', processing_days: 5 };
  let submissions = 0;
  await page.route('**/api/account/deletion', async route => {
    const request = route.request();
    if (request.method() === 'POST') {
      expect(request.postDataJSON()).toEqual({ ...account, confirm: true });
      submissions++;
    }
    await route.fulfill({ json: { ...account, requested_at: submissions ? '2026-12-22T12:10:00Z' : null } });
  });
  await page.getByRole('link', { name: 'Review account deletion' }).click();
  const review = page.getByRole('button', { name: 'Review deletion request' });
  await review.click();
  await expect(page.getByText(/Allow up to 5 days for permanent deletion/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(review).toBeVisible();
  expect(submissions).toBe(0);
  await review.click();
  await page.getByRole('button', { name: 'Request deletion', exact: true }).click();
  const receipt = page.getByText(/Request received on/);
  await expect(receipt).toBeVisible();
  // A tap on the server HTML used to be lost on a slow reload. Hold the
  // browser's scripts until we have checked the actual server-rendered button.
  let resume!: () => void;
  const scripts = new Promise<void>(resolve => { resume = resolve; });
  await page.route('**/_next/static/chunks/**', async route => {
    if (route.request().resourceType() === 'script') await scripts;
    await route.continue();
  });
  try {
    await page.reload({ waitUntil: 'commit' });
    await expect(review).toBeVisible();
    await expect(review).toBeDisabled();
  } finally {
    resume();
  }
  await expect(review).toBeEnabled();
  await review.click();
  await expect(receipt).toBeVisible();
  expect(submissions).toBe(1);
});
