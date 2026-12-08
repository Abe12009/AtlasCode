import { describe, it, expect, vi, beforeEach, afterEach, type MockInstance } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { signInWithPopup } from 'firebase/auth';
import { Login } from '../Login';
import { renderWithProviders } from '../../test/setup.tsx';
import { authApi } from '../../api/services';
import * as firebaseConfigModule from '../../config/firebase';
import en from '../../locales/en.json';
import fr from '../../locales/fr.json';
import ar from '../../locales/ar.json';

/**
 * What the login page shows when signing in fails, in every language.
 *
 * Messages are chosen from the HTTP status or the Firebase error code, never
 * from the backend's `detail` text, which is English-only and phrased for
 * developers. Each expectation reads its string out of the locale file, so a
 * test passes only when the user sees text in the language they picked.
 *
 * The real `lib/firebase` wrapper runs; only the Firebase SDK underneath it
 * is mocked. `firebase/auth` and `firebase/app` are dynamic imports there, so
 * this file's `vi.mock` reaches them. `config/firebase` is not: the shared
 * setup file has already loaded it through AuthProvider by the time these
 * mocks register, so `isFirebaseConfigured` is flipped with a getter spy.
 */

vi.mock('firebase/app', () => ({
  getApps: vi.fn(() => []),
  initializeApp: vi.fn(() => ({})),
}));
vi.mock('firebase/auth', () => ({
  getAuth: vi.fn(() => ({})),
  GoogleAuthProvider: class {},
  signInWithPopup: vi.fn(),
}));

const LOCALES = { en, fr, ar } as const;
type Lang = keyof typeof LOCALES;
const LANGS = Object.keys(LOCALES) as Lang[];

/** Shaped like the AxiosError the real client rejects with. */
function httpError(status: number, detail: string) {
  return Object.assign(new Error(`Request failed with status code ${status}`), {
    isAxiosError: true,
    code: status >= 500 ? 'ERR_BAD_RESPONSE' : 'ERR_BAD_REQUEST',
    response: { status, data: { detail } },
  });
}

/** No response at all: the server was unreachable. */
function networkError() {
  return Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });
}

/** Shaped like the FirebaseError the SDK rejects with. */
function firebaseError(code: string) {
  return Object.assign(new Error(`Firebase: Error (${code}).`), { name: 'FirebaseError', code });
}

async function renderLogin(lng: Lang) {
  const result = await renderWithProviders(<Login />, { initialLanguage: lng });
  // Wait for /auth/config so the Google button is in its settled state.
  await screen.findByRole('button', { name: 'Google' });
  return result;
}

async function submitPasswordForm(lng: Lang) {
  await userEvent.type(document.getElementById('email') as HTMLElement, 'someone@example.com');
  await userEvent.type(document.getElementById('password') as HTMLElement, 'not-the-password');
  await userEvent.click(screen.getByRole('button', { name: LOCALES[lng].auth.sign_in }));
}

async function expectError(lng: Lang, message: string, hiddenDetail?: string) {
  const alert = await screen.findByRole('alert');
  await waitFor(() => expect(alert).toHaveTextContent(message));
  expect(alert).toHaveTextContent(LOCALES[lng].common.error);
  if (hiddenDetail) expect(alert).not.toHaveTextContent(hiddenDetail);
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  sessionStorage.clear();
});

describe.each(LANGS)('Login password form errors [%s]', (lng) => {
  const L = LOCALES[lng];

  it('401: says the email or password is wrong, not the backend detail', async () => {
    vi.mocked(authApi.login).mockRejectedValue(httpError(401, 'Incorrect email or password'));
    await renderLogin(lng);
    await submitPasswordForm(lng);
    await expectError(lng, L.auth.invalid_credentials, lng === 'en' ? undefined : 'Incorrect email or password');
  });

  it('429: says there were too many attempts', async () => {
    vi.mocked(authApi.login).mockRejectedValue(httpError(429, 'Too many login attempts. Please try again later.'));
    await renderLogin(lng);
    await submitPasswordForm(lng);
    await expectError(lng, L.auth.too_many_attempts, 'Too many login attempts');
  });

  it('network error: says AtlasCode could not be reached', async () => {
    vi.mocked(authApi.login).mockRejectedValue(networkError());
    await renderLogin(lng);
    await submitPasswordForm(lng);
    await expectError(lng, L.auth.service_unreachable, 'Network Error');
  });

  it.each([500, 502, 503])('%i: says AtlasCode could not be reached', async (status) => {
    vi.mocked(authApi.login).mockRejectedValue(httpError(status, 'Internal Server Error'));
    await renderLogin(lng);
    await submitPasswordForm(lng);
    await expectError(lng, L.auth.service_unreachable, 'Internal Server Error');
  });

  it('any other status: falls back to the generic translated message, not the detail', async () => {
    vi.mocked(authApi.login).mockRejectedValue(httpError(422, 'value is not a valid email address'));
    await renderLogin(lng);
    await submitPasswordForm(lng);
    await expectError(lng, L.auth.login_failed, 'value is not a valid email address');
  });
});

describe.each(LANGS)('Login Google sign-in errors [%s]', (lng) => {
  const L = LOCALES[lng];
  let configured: MockInstance;

  beforeEach(() => {
    configured = vi.spyOn(firebaseConfigModule, 'isFirebaseConfigured', 'get').mockReturnValue(true);
  });
  afterEach(() => {
    configured.mockRestore();
  });

  /** Firebase signs the user in; the AtlasCode exchange then fails with `error`. */
  function exchangeFailsWith(error: unknown) {
    vi.mocked(signInWithPopup).mockResolvedValue({
      user: { getIdToken: vi.fn().mockResolvedValue('firebase-id-token') },
    } as never);
    vi.mocked(authApi.loginWithFirebase).mockRejectedValue(error);
  }

  async function clickGoogle() {
    await userEvent.click(screen.getByRole('button', { name: 'Google' }));
  }

  it('401 from /auth/firebase (rejected token): says Google sign-in could not be verified', async () => {
    exchangeFailsWith(httpError(401, 'Invalid Firebase ID token: Token expired'));
    await renderLogin(lng);
    await clickGoogle();
    await waitFor(() => expect(authApi.loginWithFirebase).toHaveBeenCalled());
    await expectError(lng, L.auth.google_rejected, 'Invalid Firebase ID token');
  });

  it('503 from /auth/firebase (not configured on the server): says Google sign-in is unavailable', async () => {
    exchangeFailsWith(httpError(503, 'Firebase authentication is not configured on this server'));
    await renderLogin(lng);
    await clickGoogle();
    await waitFor(() => expect(authApi.loginWithFirebase).toHaveBeenCalled());
    await expectError(lng, L.auth.google_unavailable, 'not configured');
  });

  it('500 from /auth/firebase: says AtlasCode could not be reached', async () => {
    exchangeFailsWith(httpError(500, 'Internal Server Error'));
    await renderLogin(lng);
    await clickGoogle();
    await waitFor(() => expect(authApi.loginWithFirebase).toHaveBeenCalled());
    await expectError(lng, L.auth.service_unreachable, 'Internal Server Error');
  });

  it('network error on /auth/firebase: says AtlasCode could not be reached', async () => {
    exchangeFailsWith(networkError());
    await renderLogin(lng);
    await clickGoogle();
    await waitFor(() => expect(authApi.loginWithFirebase).toHaveBeenCalled());
    await expectError(lng, L.auth.service_unreachable, 'Network Error');
  });

  it("Firebase's own network failure: says AtlasCode could not be reached", async () => {
    vi.mocked(signInWithPopup).mockRejectedValue(firebaseError('auth/network-request-failed'));
    await renderLogin(lng);
    await clickGoogle();
    await expectError(lng, L.auth.service_unreachable, 'Firebase');
    expect(authApi.loginWithFirebase).not.toHaveBeenCalled();
  });

  it('blocked popup: tells the user to allow pop-ups', async () => {
    vi.mocked(signInWithPopup).mockRejectedValue(firebaseError('auth/popup-blocked'));
    await renderLogin(lng);
    await clickGoogle();
    await expectError(lng, L.auth.google_popup_blocked, 'Firebase');
    expect(authApi.loginWithFirebase).not.toHaveBeenCalled();
  });

  it('email already owned by another sign-in method: says so', async () => {
    vi.mocked(signInWithPopup).mockRejectedValue(firebaseError('auth/account-exists-with-different-credential'));
    await renderLogin(lng);
    await clickGoogle();
    await expectError(lng, L.auth.google_account_exists, 'Firebase');
    expect(authApi.loginWithFirebase).not.toHaveBeenCalled();
  });

  it.each(['auth/popup-closed-by-user', 'auth/cancelled-popup-request'])(
    '%s: stays silent, the user chose to stop',
    async (code) => {
      vi.mocked(signInWithPopup).mockRejectedValue(firebaseError(code));
      await renderLogin(lng);
      await clickGoogle();
      await waitFor(() => expect(signInWithPopup).toHaveBeenCalled());
      // The handler has finished once the button is usable again.
      await waitFor(() => expect(screen.getByRole('button', { name: 'Google' })).toBeEnabled());
      expect(screen.queryByRole('alert')).not.toBeInTheDocument();
      expect(authApi.loginWithFirebase).not.toHaveBeenCalled();
    },
  );

  it('Firebase not configured in this build: says Google sign-in is unavailable', async () => {
    configured.mockReturnValue(false);
    await renderLogin(lng);
    await clickGoogle();
    await expectError(lng, L.auth.google_unavailable, 'not configured');
    expect(signInWithPopup).not.toHaveBeenCalled();
  });
});
