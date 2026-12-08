import { errorStatus } from './apiError';
import { FirebaseNotConfiguredError } from './firebase';

/**
 * Which message the login page shows for a failed sign-in, as a locale key.
 *
 * Chosen from the HTTP status or the Firebase error code only, never from the
 * backend's `detail`: that text is English whatever language the user picked,
 * and it is worded for developers ("Invalid Firebase ID token: ..."), not for
 * the person at the keyboard.
 */

/** A request that never got an HTTP answer: offline, DNS, CORS, aborted. */
function isNoResponse(error: unknown): boolean {
  const e = error as { isAxiosError?: boolean; response?: unknown } | null | undefined;
  return e?.isAxiosError === true && e.response === undefined;
}

function isUnreachable(error: unknown): boolean {
  const status = errorStatus(error);
  return isNoResponse(error) || (status !== undefined && status >= 500);
}

/** POST /auth/login. */
export function passwordLoginErrorKey(error: unknown): string {
  const status = errorStatus(error);
  if (status === 401) return 'auth.invalid_credentials';
  if (status === 429) return 'auth.too_many_attempts';
  if (isUnreachable(error)) return 'auth.service_unreachable';
  return 'auth.login_failed';
}

/**
 * The Google popup, then POST /auth/firebase.
 *
 * Returns null when there is nothing to report: the user closed the popup, or
 * opened a second one that superseded the first.
 */
export function googleSignInErrorKey(error: unknown): string | null {
  if (error instanceof FirebaseNotConfiguredError) return 'auth.google_unavailable';

  switch ((error as { code?: unknown } | null | undefined)?.code) {
    case 'auth/popup-closed-by-user':
    case 'auth/cancelled-popup-request':
      return null;
    case 'auth/popup-blocked':
      return 'auth.google_popup_blocked';
    case 'auth/account-exists-with-different-credential':
      return 'auth.google_account_exists';
    case 'auth/network-request-failed':
      return 'auth.service_unreachable';
  }

  const status = errorStatus(error);
  // The backend could not verify the Firebase ID token.
  if (status === 401) return 'auth.google_rejected';
  // Firebase is not configured on the server.
  if (status === 503) return 'auth.google_unavailable';
  if (isUnreachable(error)) return 'auth.service_unreachable';
  // 409 (the email belongs to an account this identity may not claim, or the
  // provider gave no email) and anything else unexpected.
  return 'auth.login_failed';
}
