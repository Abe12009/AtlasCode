import { readFileSync } from 'node:fs';
import { test, expect, type Page } from '@playwright/test';
import { registerNewUser, expectAppShellVisible, uniqueUser } from './helpers';
import { resetAuthAttempts } from './reset-auth-attempts';

/**
 * Regression: a 401 that is not about the session signed the user out.
 *
 * The backend answers 401 for a wrong password at login, change-password and
 * delete-account, as well as for a dead session. The client used to clear the
 * token and hard-redirect to /login on every 401, so a mistyped password
 * reloaded the login page before its error could show, and threw a signed-in
 * user out of a perfectly valid session. Now only the session 401s
 * ("Could not validate credentials", "Not authenticated") end it.
 *
 * Viewport and theme are pinned so every assertion runs against one known
 * rendering.
 */
test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });

type Lang = 'en' | 'fr' | 'ar';
type Locale = {
  auth: { sign_in: string; invalid_credentials: string };
  common: { error: string };
  profile_page: { settings: string; delete_account: string; delete_account_type_to_confirm: string };
  settings: { change_password: string; current_password_incorrect: string };
};
const locale = (lng: Lang): Locale =>
  JSON.parse(readFileSync(new URL(`../src/locales/${lng}.json`, import.meta.url), 'utf8'));

const WRONG_PASSWORD = 'definitely-not-the-password';
/** The backend's own 401 detail for a bad login: English, whatever the UI language. */
const BACKEND_LOGIN_DETAIL = 'Incorrect email or password';

/**
 * registerNewUser leaves an init script that writes its token back into
 * localStorage on every page load, which would mask a logout. Carry on in a
 * fresh tab of the same context instead: same storage, no re-seeding.
 */
async function freshTab(seeded: Page, lng: Lang): Promise<Page> {
  const page = await seeded.context().newPage();
  await seeded.close();
  await page.addInitScript((l) => {
    localStorage.setItem('atlascode.theme', 'light');
    localStorage.setItem('i18nextLng', l);
  }, lng);
  return page;
}

/** An account that exists on the backend, without signing this page in. */
async function registerAccount(page: Page) {
  const user = uniqueUser();
  const body = { username: user.username, email: user.email, password: user.password, preferred_language: 'en' };
  let response = await page.request.post('/api/auth/register', { data: body });
  // Same per-IP registration cap registerNewUser works around (see helpers.ts).
  if (response.status() === 429) {
    resetAuthAttempts();
    response = await page.request.post('/api/auth/register', { data: body });
  }
  expect(response.ok(), `register returned ${response.status()}`).toBe(true);
  return user;
}
/** Set before the action; a full page load wipes it. */
async function plantMarker(page: Page) {
  await page.evaluate(() => {
    (window as unknown as { __e2eMarker?: string }).__e2eMarker = 'still-here';
  });
}
const markerSurvived = (page: Page) =>
  page.evaluate(() => (window as unknown as { __e2eMarker?: string }).__e2eMarker === 'still-here');

async function expectLanguage(page: Page, lng: Lang) {
  await expect(page.locator('html')).toHaveAttribute('lang', lng);
  await expect(page.locator('html')).toHaveAttribute('dir', lng === 'ar' ? 'rtl' : 'ltr');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
}

for (const lng of ['en', 'fr', 'ar'] as const) {
  test(`a) [${lng}] a wrong password at login shows the error without reloading the page`, async ({ page }) => {
    const L = locale(lng);
    // A real account, created through the API so this tab never holds a token.
    const user = await registerAccount(page);
    await page.addInitScript((l) => {
      localStorage.setItem('atlascode.theme', 'light');
      localStorage.setItem('i18nextLng', l);
    }, lng);
    await page.goto('/login');
    await expect(page.locator('#email')).toBeVisible();
    await expectLanguage(page, lng);
    expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBeNull();

    await page.locator('#email').fill(user.email);
    await page.locator('#password').fill(WRONG_PASSWORD);
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await plantMarker(page);

    const responsePromise = page.waitForResponse((r) => r.url().endsWith('/api/auth/login') && r.request().method() === 'POST');
    await page.getByRole('button', { name: L.auth.sign_in, exact: true }).click();
    const response = await responsePromise;
    // Precondition: the real backend refused the password with a 401.
    expect(response.status(), 'the login must really have drawn a 401').toBe(401);

    const alert = page.getByRole('alert').filter({ hasText: L.common.error });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await expect(alert).toBeVisible();
    // The message is chosen from the 401 and shown in the page's language,
    // not the backend's English detail passed through.
    await expect(alert).toContainText(L.auth.invalid_credentials);
    if (lng !== 'en') await expect(alert).not.toContainText(BACKEND_LOGIN_DETAIL);
    expect(await markerSurvived(page), 'the page must not have reloaded').toBe(true);
    expect(loads, 'no page load after the click').toBe(0);
    await expect(page.locator('#email')).toHaveValue(user.email);
    expect(new URL(page.url()).pathname).toBe('/login');
    console.log(`[seen] a) ${lng}: ${JSON.stringify((await alert.innerText()).trim())}`);
  });

  test(`b) [${lng}] a wrong current password keeps the user signed in and shows the error`, async ({ page: seeded }) => {
    const L = locale(lng);
    await registerNewUser(seeded);
    const page = await freshTab(seeded, lng);
    await page.goto('/app/profile');
    await expectAppShellVisible(page);
    await expectLanguage(page, lng);
    const token = await page.evaluate(() => localStorage.getItem('access_token'));
    expect(token, 'precondition: signed in').toBeTruthy();

    await page.getByRole('button', { name: L.profile_page.settings, exact: true }).click();
    await page.locator('input[autocomplete="current-password"]').fill(WRONG_PASSWORD);
    await page.locator('input[autocomplete="new-password"]').nth(0).fill('a-brand-new-password-1');
    await page.locator('input[autocomplete="new-password"]').nth(1).fill('a-brand-new-password-1');
    let loads = 0;
    page.on('load', () => { loads += 1; });
    await plantMarker(page);

    const responsePromise = page.waitForResponse((r) => r.url().endsWith('/api/auth/change-password'));
    await page.getByRole('button', { name: L.settings.change_password, exact: true }).click();
    const response = await responsePromise;
    // Preconditions: a real 401, on a request that carried the session token.
    expect(response.status()).toBe(401);
    expect(response.request().headers()['authorization']).toBe(`Bearer ${token}`);

    const alert = page.getByRole('alert').filter({ hasText: L.settings.current_password_incorrect });
    await expect(alert).toBeVisible({ timeout: 10000 });
    await page.waitForTimeout(500);
    await expect(alert).toBeVisible();
    expect(await markerSurvived(page), 'the page must not have reloaded').toBe(true);
    expect(loads).toBe(0);
    expect(new URL(page.url()).pathname).toBe('/app/profile');
    expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBe(token);
    console.log(`[seen] b) ${lng}: ${JSON.stringify((await alert.innerText()).trim())}`);
  });
}

test('c) a wrong password in delete account shows the error in the dialog and keeps the account', async ({ page: seeded }) => {
  const L = locale('en');
  const user = await registerNewUser(seeded);
  const page = await freshTab(seeded, 'en');
  await page.goto('/app/profile');
  await expectAppShellVisible(page);
  await expectLanguage(page, 'en');
  const token = await page.evaluate(() => localStorage.getItem('access_token'));
  expect(token, 'precondition: signed in').toBeTruthy();

  await page.getByRole('button', { name: L.profile_page.settings, exact: true }).click();
  await page.getByRole('button', { name: L.profile_page.delete_account, exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await dialog.locator('input[autocomplete="current-password"]').fill(WRONG_PASSWORD);
  await dialog.getByLabel(L.profile_page.delete_account_type_to_confirm).fill('DELETE');
  await plantMarker(page);

  const responsePromise = page.waitForResponse(
    (r) => r.url().endsWith('/api/auth/me') && r.request().method() === 'DELETE',
  );
  await dialog.getByRole('button', { name: L.profile_page.delete_account, exact: true }).click();
  const response = await responsePromise;
  expect(response.status()).toBe(401);
  expect(response.request().headers()['authorization']).toBe(`Bearer ${token}`);

  await expect(dialog.getByRole('alert')).toHaveText(L.settings.current_password_incorrect, { timeout: 10000 });
  expect(await markerSurvived(page), 'the page must not have reloaded').toBe(true);
  expect(new URL(page.url()).pathname).toBe('/app/profile');
  expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBe(token);

  // Still signed in on the server, and the account was not deleted.
  const me = await page.request.get('/api/auth/me', { headers: { Authorization: `Bearer ${token}` } });
  expect(me.status()).toBe(200);
  const relogin = await page.request.post('/api/auth/login', { data: { email: user.email, password: user.password } });
  expect(relogin.status(), 'the account must still exist').toBe(200);
});

test('d) a protected route with a dead token still lands on /login', async ({ page }) => {
  // Seed once per tab: re-seeding on every load would put the dead token back
  // after the redirect.
  await page.addInitScript(() => {
    localStorage.setItem('atlascode.theme', 'light');
    if (!sessionStorage.getItem('e2e-seeded')) {
      sessionStorage.setItem('e2e-seeded', '1');
      localStorage.setItem('access_token', 'not-a-valid-token');
    }
  });
  const responsePromise = page.waitForResponse((r) => r.url().endsWith('/api/auth/me'));

  await page.goto('/app/dashboard');

  const response = await responsePromise;
  // Precondition: the real backend was asked with the dead token and refused it.
  expect(response.status()).toBe(401);
  expect(response.request().headers()['authorization']).toBe('Bearer not-a-valid-token');
  await expect(page).toHaveURL(/\/login$/, { timeout: 10000 });
  expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBeNull();
});
