import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import axios, { AxiosError, type AxiosAdapter, type AxiosResponse, type InternalAxiosRequestConfig } from 'axios';

/**
 * The response interceptor in src/api/client.ts, against the real client.
 *
 * src/test/setup.tsx replaces '../api/client' with a stub for every test file,
 * so the real module is loaded with vi.importActual. Requests never leave the
 * process: axios.defaults.adapter is swapped before the client is built, and
 * axios.create copies it into the client's instance.
 */
vi.mock('../navigation', () => ({ redirectToLogin: vi.fn() }));
import { redirectToLogin } from '../navigation';

/** A status to answer with, or 'network' for a request that never got a response. */
type Reply = { status: number; data?: unknown } | 'network';
let routes: Record<string, Reply> = {};
let sent: { method: string; url: string; authorization: string | undefined }[] = [];

const adapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  const method = (config.method ?? 'get').toUpperCase();
  const url = config.url ?? '';
  sent.push({ method, url, authorization: config.headers?.Authorization as string | undefined });
  const reply = routes[`${method} ${url}`] ?? { status: 404, data: { detail: 'Not Found' } };
  if (reply === 'network') throw new AxiosError('Network Error', 'ERR_NETWORK', config, {});
  const response: AxiosResponse = {
    data: reply.data ?? {},
    status: reply.status,
    statusText: '',
    headers: {},
    config,
  };
  if (reply.status >= 200 && reply.status < 300) return response;
  throw new AxiosError(`Request failed with status code ${reply.status}`, 'ERR_BAD_RESPONSE', config, null, response);
};

let apiClient: typeof import('../client').apiClient;
const originalAdapter = axios.defaults.adapter;

beforeAll(async () => {
  axios.defaults.adapter = adapter;
  ({ apiClient } = await vi.importActual<typeof import('../client')>('../client'));
});

afterAll(() => {
  axios.defaults.adapter = originalAdapter;
});

beforeEach(() => {
  vi.mocked(redirectToLogin).mockClear();
  routes = {};
  sent = [];
  localStorage.clear();
  sessionStorage.clear();
  localStorage.setItem('access_token', 'stored-token');
});

describe('apiClient on a 401', () => {
  it('clears the session and redirects without calling /auth/refresh', async () => {
    routes['GET /auth/profile'] = { status: 401, data: { detail: 'Could not validate credentials' } };

    await expect(apiClient.get('/auth/profile')).rejects.toMatchObject({ response: { status: 401 } });

    // The backend has no refresh route. The old interceptor still POSTed to
    // it -- with "Bearer null" once the token was gone -- and only redirected
    // because that call 404'd.
    expect(sent.map((r) => `${r.method} ${r.url}`)).toEqual(['GET /auth/profile']);
    expect(sent.some((r) => r.url.includes('/auth/refresh'))).toBe(false);
    expect(sent.some((r) => r.authorization === 'Bearer null')).toBe(false);
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(redirectToLogin).toHaveBeenCalledTimes(1);
  });

  it('sends the stored token on the request that drew the 401', async () => {
    routes['GET /auth/me'] = { status: 401 };
    await expect(apiClient.get('/auth/me')).rejects.toBeDefined();
    expect(sent[0].authorization).toBe('Bearer stored-token');
  });
});

/**
 * Only a 401 about the session ends it. The backend also answers 401 for a
 * wrong password at login, change-password and delete-account; redirecting on
 * those reloaded the page before it could show the error, and for a signed-in
 * user threw away a perfectly valid session.
 */
describe('apiClient on a 401 that is not about the session', () => {
  it.each([
    ['POST', '/auth/login', 'Incorrect email or password'],
    ['POST', '/auth/change-password', 'Current password is incorrect'],
    ['DELETE', '/auth/me', 'Current password is incorrect'],
  ])('%s %s answering 401 "%s" is rejected to the caller untouched', async (method, url, detail) => {
    routes[`${method} ${url}`] = { status: 401, data: { detail } };

    const call = method === 'DELETE' ? apiClient.delete(url, {}) : apiClient.post(url, {});
    await expect(call).rejects.toMatchObject({ response: { status: 401, data: { detail } } });

    // Precondition: the request really went out with the stored token, so the
    // 401 cannot be read as "there was no session to keep".
    expect(sent).toHaveLength(1);
    expect(sent[0].authorization).toBe('Bearer stored-token');
    expect(localStorage.getItem('access_token')).toBe('stored-token');
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});

describe('apiClient on a 401 about the session', () => {
  it.each(['Could not validate credentials', 'Not authenticated'])(
    'a 401 "%s" clears the token and redirects once',
    async (detail) => {
      routes['GET /dashboard'] = { status: 401, data: { detail } };
      await expect(apiClient.get('/dashboard')).rejects.toMatchObject({ response: { status: 401 } });
      expect(localStorage.getItem('access_token')).toBeNull();
      expect(redirectToLogin).toHaveBeenCalledTimes(1);
    },
  );
});

describe('apiClient on failures that say nothing about the token', () => {
  it.each([500, 502, 503])('keeps the token and does not redirect on a %i', async (status) => {
    routes['GET /auth/me'] = { status };
    await expect(apiClient.get('/auth/me')).rejects.toMatchObject({ response: { status } });
    expect(localStorage.getItem('access_token')).toBe('stored-token');
    expect(redirectToLogin).not.toHaveBeenCalled();
  });

  it('keeps the token and does not redirect on a network error', async () => {
    routes['GET /auth/me'] = 'network';
    const err = await apiClient.get('/auth/me').catch((e: AxiosError) => e);
    expect(err).toMatchObject({ code: 'ERR_NETWORK' });
    expect((err as AxiosError).response).toBeUndefined();
    expect(localStorage.getItem('access_token')).toBe('stored-token');
    expect(redirectToLogin).not.toHaveBeenCalled();
  });
});

describe('apiClient on a disabled account', () => {
  it('still clears the session, leaves the notice, and redirects', async () => {
    routes['GET /auth/me'] = { status: 403, data: { detail: 'This account has been disabled' } };
    await expect(apiClient.get('/auth/me')).rejects.toMatchObject({ response: { status: 403 } });
    expect(localStorage.getItem('access_token')).toBeNull();
    expect(sessionStorage.getItem('atlas_auth_notice')).toBe('This account has been disabled');
    expect(redirectToLogin).toHaveBeenCalledTimes(1);
  });
});
