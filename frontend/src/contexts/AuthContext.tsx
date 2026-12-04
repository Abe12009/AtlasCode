import { createContext, useContext, useState, useEffect, type ReactNode } from 'react';
import { authApi } from '../api/services';
import type { User, StudentProfile } from '../types';
import { apiClient, AUTH_NOTICE_KEY } from '../api/client';
import { signInWithGoogle, sendPasswordResetEmail } from '../lib/firebase';

interface AuthContextType {
  user: User | null;
  profile: StudentProfile | null;
  loading: boolean;
  login: (email: string, password: string) => Promise<void>;
  register: (data: { email: string; username: string; password: string; preferred_language: string }) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  sendPasswordReset: (email: string) => Promise<void>;
  logout: () => void;
  refreshProfile: () => Promise<void>;
  refreshUser: () => Promise<void>;
  /** True when a stored token could not be checked because the backend was
   * unreachable or failed (network error, 5xx, ...). The token is kept: this
   * says nothing about whether it is still valid. */
  sessionUnavailable: boolean;
  /** Check the stored token again after `sessionUnavailable`. */
  retrySession: () => Promise<void>;
}

const DISABLED_ACCOUNT_DETAIL = 'This account has been disabled';

/**
 * Whether a failed /auth/me or /auth/profile means the session is over.
 *
 * Only two answers say that, and both come from the backend looking at the
 * token itself (app/core/dependencies.py:get_current_user):
 *  - 401: the token did not decode, has expired, or names a user that does
 *    not exist (a deleted account, an unknown subject);
 *  - 403 "This account has been disabled": the account was suspended.
 * Everything else -- no response at all, a 5xx, a 502 from a proxy, a 404 from
 * the wrong server -- is about the request, not the token, and must not sign
 * anyone out.
 */
function isDeadSession(err: unknown): boolean {
  const response = (err as { response?: { status?: number; data?: { detail?: string } } }).response;
  if (!response) return false;
  if (response.status === 401) return true;
  return response.status === 403 && response.data?.detail === DISABLED_ACCOUNT_DETAIL;
}

/** Exchange a Firebase ID token for an AtlasCode session. */
async function loginWithFirebaseCredential(idToken: string): Promise<void> {
  const preferred_language = (localStorage.getItem('i18nextLng') || 'en').split('-')[0];
  const timezone_offset_minutes = -new Date().getTimezoneOffset();
  const response = await authApi.loginWithFirebase({ id_token: idToken, preferred_language, timezone_offset_minutes });
  apiClient.setAuthToken(response.access_token);
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<StudentProfile | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionUnavailable, setSessionUnavailable] = useState(false);

  const loadUser = async () => {
    const token = apiClient.getAuthToken();
    if (!token) {
      setSessionUnavailable(false);
      setLoading(false);
      return;
    }

    try {
      const userData = await authApi.getMe();
      const profileData = await authApi.getProfile();
      setUser(userData);
      setProfile(profileData);
      setSessionUnavailable(false);
    } catch (err: unknown) {
      setUser(null);
      setProfile(null);
      if (isDeadSession(err)) {
        const detail = (err as { response?: { data?: { detail?: string } } }).response?.data?.detail;
        if (detail === DISABLED_ACCOUNT_DETAIL) {
          sessionStorage.setItem(AUTH_NOTICE_KEY, detail);
        }
        apiClient.setAuthToken(null);
        setSessionUnavailable(false);
      } else {
        // Keep the token. Discarding it here is what used to turn one failed
        // request at app start into a logout: the next request went out with
        // no token, drew a 401, and the client sent the user to /login.
        setSessionUnavailable(true);
      }
    } finally {
      setLoading(false);
    }
  };

  const retrySession = async () => {
    setLoading(true);
    await loadUser();
  };

  useEffect(() => {
    loadUser();
  }, []);

  const login = async (email: string, password: string) => {
    const response = await authApi.login({ email, password });
    apiClient.setAuthToken(response.access_token);
    await loadUser();
  };

  const register = async (data: { email: string; username: string; password: string; preferred_language: string }) => {
    const response = await authApi.register(data);
    apiClient.setAuthToken(response.access_token);
    await loadUser();
  };

  const loginWithGoogle = async () => {
    const credential = await signInWithGoogle();
    const idToken = await credential.user.getIdToken();
    await loginWithFirebaseCredential(idToken);
    await loadUser();
  };

  const sendPasswordReset = async (email: string) => {
    await sendPasswordResetEmail(email);
  };

  const logout = () => {
    apiClient.setAuthToken(null);
    setUser(null);
    setProfile(null);
    setSessionUnavailable(false);
  };

  const refreshProfile = async () => {
    if (user) {
      const profileData = await authApi.getProfile();
      setProfile(profileData);
    }
  };

  const refreshUser = async () => {
    if (apiClient.getAuthToken()) {
      const userData = await authApi.getMe();
      setUser(userData);
    }
  };

  return (
    <AuthContext.Provider
      value={{
        user,
        profile,
        loading,
        login,
        register,
        loginWithGoogle,
        sendPasswordReset,
        logout,
        refreshProfile,
        refreshUser,
        sessionUnavailable,
        retrySession,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return context;
}