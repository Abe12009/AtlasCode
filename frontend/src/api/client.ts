import axios, { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import { redirectToLogin } from './navigation';

const API_BASE_URL = import.meta.env.VITE_API_URL || '/api';

/** Same base as API_BASE_URL, but as a ws(s):// URL for the Duel Arena
 * socket -- http(s) doesn't apply to a WebSocket upgrade. When
 * VITE_API_URL is unset (local dev), API_BASE_URL is the relative '/api'
 * that Vite's dev server proxies (see vite.config.ts, which also needs
 * `ws: true` on that proxy entry for this to actually reach the backend),
 * so the socket has to be built from the current page's own origin
 * instead of being resolvable as a URL on its own. */
export function getWsBaseUrl(): string {
  if (API_BASE_URL.startsWith('http')) {
    return API_BASE_URL.replace(/^http/, 'ws');
  }
  const wsProtocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${wsProtocol}//${window.location.host}${API_BASE_URL}`;
}

/** Read once by the Login page to show why the user landed there, instead of a silent redirect. */
export const AUTH_NOTICE_KEY = 'atlas_auth_notice';
const DISABLED_ACCOUNT_DETAIL = 'This account has been disabled';

/**
 * The only 401 details that mean the session itself is over. Both come from
 * backend/app/core/dependencies.py: "Could not validate credentials" is
 * get_current_user's credentials_exception (bad, expired or foreign token,
 * deleted account, unknown subject), and "Not authenticated" is what
 * OAuth2PasswordBearer (oauth2_scheme there) answers when the request has no
 * Authorization header. backend/tests/test_session_401_contract.py pins both,
 * so a rename there fails a test instead of silently disabling the logout.
 *
 * Every other 401 is about a credential the user just typed -- a wrong
 * password at login, change-password or delete-account, a rejected Firebase
 * token -- and goes back to the caller untouched, so the page can show it.
 */
const SESSION_401_DETAILS: readonly string[] = ['Could not validate credentials', 'Not authenticated'];

class ApiClient {
  private client: AxiosInstance;

  constructor() {
    this.client = axios.create({
      baseURL: API_BASE_URL,
      headers: {
        'Content-Type': 'application/json',
      },
    });

    this.client.interceptors.request.use(
      (config: InternalAxiosRequestConfig) => {
        const token = localStorage.getItem('access_token');
        if (token && config.headers) {
          config.headers.Authorization = `Bearer ${token}`;
        }
        return config;
      },
      (error) => Promise.reject(error)
    );

    this.client.interceptors.response.use(
      (response) => response,
      (error: AxiosError) => {
        if (
          error.response?.status === 403 &&
          (error.response.data as { detail?: string } | undefined)?.detail === DISABLED_ACCOUNT_DETAIL
        ) {
          localStorage.removeItem('access_token');
          sessionStorage.setItem(AUTH_NOTICE_KEY, DISABLED_ACCOUNT_DETAIL);
          redirectToLogin();
          return Promise.reject(error);
        }

        // A session 401 means the backend rejected the token itself: expired,
        // signed with another key, or naming an account that no longer
        // exists. There is no refresh endpoint to try -- the backend has never
        // had one -- so the session is over. Only those 401s do this: a wrong
        // password also draws a 401, and a network error or a 5xx says
        // nothing about the token; none of them may sign anyone out.
        const detail = (error.response?.data as { detail?: unknown } | undefined)?.detail;
        if (error.response?.status === 401 && typeof detail === 'string' && SESSION_401_DETAILS.includes(detail)) {
          localStorage.removeItem('access_token');
          redirectToLogin();
        }

        return Promise.reject(error);
      }
    );
  }

  async get<T>(url: string, params?: Record<string, unknown>): Promise<T> {
    const response = await this.client.get<T>(url, { params });
    return response.data;
  }

  async post<T>(url: string, data?: unknown): Promise<T> {
    const response = await this.client.post<T>(url, data);
    return response.data;
  }

  async patch<T>(url: string, data?: unknown): Promise<T> {
    const response = await this.client.patch<T>(url, data);
    return response.data;
  }

  async delete<T>(url: string, data?: unknown): Promise<T> {
    const response = await this.client.delete<T>(url, { data });
    return response.data;
  }

  setAuthToken(token: string | null) {
    if (token) {
      localStorage.setItem('access_token', token);
    } else {
      localStorage.removeItem('access_token');
    }
  }

  getAuthToken(): string | null {
    return localStorage.getItem('access_token');
  }
}

export const apiClient = new ApiClient();