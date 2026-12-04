import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { CloudOff } from 'lucide-react';
import { useTranslation } from '../hooks/useTranslation';
import { useAuth } from '../contexts/AuthContext';
import { Button } from './ui';

/**
 * Shown in place of a protected page when the stored session could not be
 * checked -- the backend was unreachable or answered with a server error.
 *
 * The token is still stored, so this is not a sign-in prompt: "Try again"
 * re-checks it, and the student lands where they were going. "Sign out" is
 * there so that a backend which stays down can never trap anyone on this
 * screen. Same layout and tokens as RouteErrorBoundary's fallback, the
 * app's other full-page "this did not load" state.
 */
export function SessionUnavailable() {
  const { t } = useTranslation();
  const { retrySession, logout } = useAuth();
  const navigate = useNavigate();
  const [retrying, setRetrying] = useState(false);

  const retry = async () => {
    setRetrying(true);
    try {
      await retrySession();
    } finally {
      setRetrying(false);
    }
  };

  const signOut = () => {
    logout();
    navigate('/login', { replace: true });
  };

  return (
    <div
      className="flex min-h-[60vh] flex-col items-center justify-center gap-4 px-4 text-center"
      role="alert"
      data-testid="session-unavailable"
    >
      <div className="rounded-xl bg-warning-500/10 p-3 text-warning-400">
        <CloudOff className="h-7 w-7" aria-hidden="true" />
      </div>
      <p className="text-lg font-semibold text-text-primary">{t('errors.session_unavailable')}</p>
      <p className="max-w-md text-sm text-text-secondary">{t('errors.session_unavailable_detail')}</p>
      <div className="flex flex-wrap items-center justify-center gap-3">
        <Button onClick={retry} loading={retrying} data-testid="session-retry">
          {t('errors.session_retry')}
        </Button>
        <Button variant="ghost" onClick={signOut} data-testid="session-sign-out">
          {t('errors.session_sign_out')}
        </Button>
      </div>
    </div>
  );
}
