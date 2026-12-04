import { test, expect, type Page, type Request } from '@playwright/test';
import { registerNewUser, expectAppShellVisible } from './helpers';

/**
 * Regression: one failed request at app start signed the student out.
 *
 * AuthContext discarded the stored token on ANY failure of its start-up
 * /auth/me check. After a 502 the next request went out with no token, drew a
 * 401, and the client's 401 branch POSTed to /auth/refresh -- a route the
 * backend has never had -- with "Bearer null", got a 404, and hard-redirected
 * to /login. Now only an answer about the token itself (401, or 403 for a
 * disabled account) ends the session; anything else keeps the token and shows
 * a retry state in place of the page.
 *
 * Viewport and theme are pinned so the retry state is asserted against one
 * known rendering, not whatever the machine defaults to.
 */
test.use({ viewport: { width: 1280, height: 800 }, colorScheme: 'light' });

const THEME_KEY = 'atlascode.theme';

/** Every request the page makes that matters to the auth path. */
function watchAuthTraffic(page: Page) {
  const seen: string[] = [];
  page.on('request', (req: Request) => {
    const url = new URL(req.url());
    if (url.pathname.startsWith('/api/auth/') || url.pathname === '/login') {
      seen.push(`${req.method()} ${url.pathname} auth=${req.headers()['authorization'] ?? '-'}`);
    }
  });
  return seen;
}

test.describe('app start with a stored session', () => {
  test('a 502 on the first /auth/me keeps the student signed in and recovers on retry', async ({ page }) => {
    await page.addInitScript((key) => localStorage.setItem(key, 'light'), THEME_KEY);
    const user = await registerNewUser(page);
    const token = await page.evaluate(() => localStorage.getItem('access_token'));

    // Precondition: a real, working session -- the dashboard rendered with the
    // stored token. Without this the spec could "pass" for a user who was never
    // signed in.
    expect(token, 'registerNewUser must leave a token in localStorage').toBeTruthy();
    await expectAppShellVisible(page);
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

    // Fail /auth/me from the next app start until the test lets it through.
    // Not "only the first request": main.tsx renders under <StrictMode>, so in
    // dev the start-up effect runs twice and fires two /auth/me calls back to
    // back. A one-shot stub fails the first and lets the second recover the
    // session on its own, which would hide the retry state the test is about.
    let backendDown = true;
    let failed = 0;
    await page.route('**/api/auth/me', async (route) => {
      if (route.request().method() === 'GET' && backendDown) {
        failed += 1;
        await route.fulfill({ status: 502, contentType: 'text/plain', body: 'Bad Gateway' });
        return;
      }
      await route.continue();
    });
    const traffic = watchAuthTraffic(page);

    await page.goto('/app/dashboard');

    const retryState = page.getByTestId('session-unavailable');
    await expect(retryState).toBeVisible({ timeout: 10000 });
    // Precondition: the 502 was really served, and no /auth/me got through.
    // Otherwise the assertions below would hold vacuously on a normal start.
    expect(failed, 'the stubbed 502 must have been served').toBeGreaterThanOrEqual(1);
    expect(traffic.filter((t) => t.startsWith('GET /api/auth/me')).length).toBe(failed);

    await expect(retryState).toContainText("We couldn't reach AtlasCode.");
    await expect(page.getByTestId('session-retry')).toBeVisible();
    expect(new URL(page.url()).pathname).toBe('/app/dashboard');
    expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBe(token);
    expect(traffic.filter((t) => t.includes('/auth/refresh')), 'no refresh call').toEqual([]);
    expect(traffic.filter((t) => t.includes('auth=Bearer null')), 'no "Bearer null" request').toEqual([]);
    expect(traffic.filter((t) => t.startsWith('GET /login')), 'no navigation to /login').toEqual([]);

    // Still the retry state, not a late recovery: hold it for a beat.
    await page.waitForTimeout(500);
    await expect(retryState).toBeVisible();

    backendDown = false;
    await page.getByTestId('session-retry').click();

    await expect(retryState).toBeHidden({ timeout: 10000 });
    await expectAppShellVisible(page);
    await expect(page).toHaveURL(/\/app\/dashboard$/);
    expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBe(token);
    // The retry used the real backend and the same account.
    const me = await page.evaluate(async () => {
      const res = await fetch('/api/auth/me', {
        headers: { Authorization: `Bearer ${localStorage.getItem('access_token')}` },
      });
      return { status: res.status, email: (await res.json()).email };
    });
    expect(me).toEqual({ status: 200, email: user.email });
  });

  test('a token the backend rejects still ends the session at /login', async ({ page }) => {
    // Seed once per tab, not on every navigation: an init script that re-seeds
    // on each load would put the dead token back after the redirect.
    await page.addInitScript((key) => {
      localStorage.setItem(key, 'light');
      if (!sessionStorage.getItem('e2e-seeded')) {
        sessionStorage.setItem('e2e-seeded', '1');
        localStorage.setItem('access_token', 'not-a-valid-token');
      }
    }, THEME_KEY);
    const traffic = watchAuthTraffic(page);

    await page.goto('/app/dashboard');

    await expect(page).toHaveURL(/\/login$/, { timeout: 10000 });
    // Precondition: the real backend was asked and refused this token.
    expect(traffic.some((t) => t === 'GET /api/auth/me auth=Bearer not-a-valid-token')).toBe(true);
    await expect(page.getByTestId('session-unavailable')).toHaveCount(0);
    expect(await page.evaluate(() => localStorage.getItem('access_token'))).toBeNull();
    expect(traffic.filter((t) => t.includes('/auth/refresh'))).toEqual([]);
  });
});
