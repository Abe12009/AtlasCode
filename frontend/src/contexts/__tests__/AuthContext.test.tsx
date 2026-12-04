import React from 'react'
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { useAuth } from '../AuthContext'
import { renderWithProviders } from '../../test/setup.tsx'
import { authApi } from '../../api/services'

describe('AuthContext', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
  })

  it('provides login function', async () => {
    authApi.login.mockResolvedValue({ access_token: 'test-token', token_type: 'bearer' })
    authApi.getMe.mockResolvedValue({ id: 1, email: 'test@example.com', username: 'testuser', preferred_language: 'en', is_active: true, created_at: new Date().toISOString() })
    authApi.getProfile.mockResolvedValue({ user_id: 1, xp: 0, streak: 0, completed_lessons: 0, completed_projects: 0, level: 1 })

    function TestComponent() {
      const { login } = useAuth()
      return <button onClick={() => login('test@example.com', 'password')}>Login</button>
    }

    await renderWithProviders(<TestComponent />)

    await userEvent.click(screen.getByText('Login'))

    await waitFor(() => {
      expect(localStorage.getItem('access_token')).toBe('test-token')
    })
  })

  it('provides logout function', async () => {
    authApi.getMe.mockResolvedValue({ id: 1, email: 'test@example.com', username: 'testuser', preferred_language: 'en', is_active: true, created_at: new Date().toISOString() })
    authApi.getProfile.mockResolvedValue({ user_id: 1, xp: 0, streak: 0, completed_lessons: 0, completed_projects: 0, level: 1 })
    
    localStorage.setItem('access_token', 'test-token')

    let logoutFn: () => void

    function TestComponent() {
      const { logout } = useAuth()
      logoutFn = logout
      return <button onClick={logout}>Logout</button>
    }

    await renderWithProviders(<TestComponent />)

    // Call logout directly
    logoutFn!()

    await waitFor(() => {
      expect(localStorage.getItem('access_token')).toBeNull()
    })
  })

  it('provides register function', async () => {
    authApi.register.mockResolvedValue({ access_token: 'test-token', token_type: 'bearer' })
    authApi.getMe.mockResolvedValue({ id: 1, email: 'test@example.com', username: 'testuser', preferred_language: 'en', is_active: true, created_at: new Date().toISOString() })
    authApi.getProfile.mockResolvedValue({ user_id: 1, xp: 0, streak: 0, completed_lessons: 0, completed_projects: 0, level: 1 })

    function TestComponent() {
      const { register } = useAuth()
      return <button onClick={() => register({ email: 'test@example.com', username: 'testuser', password: 'password123', preferred_language: 'en' })}>Register</button>
    }

    await renderWithProviders(<TestComponent />)

    await userEvent.click(screen.getByText('Register'))

    await waitFor(() => {
      expect(localStorage.getItem('access_token')).toBe('test-token')
    })
  })
})

/**
 * What a failed /auth/me at app start does to the stored session.
 *
 * It used to discard the token on ANY failure. A single 502 or dropped
 * connection while the app booted therefore signed the student out: the next
 * request went out with no token, drew a 401, and the client sent them to
 * /login. Only an answer about the token itself may end the session.
 */
describe('AuthContext: a failed session check at app start', () => {
  const TOKEN = 'stored-token'
  const me = { id: 1, email: 'test@example.com', username: 'testuser', preferred_language: 'en', is_active: true, created_at: new Date().toISOString() }
  const profile = { user_id: 1, xp: 0, streak: 0, completed_lessons: 0, completed_projects: 0, level: 1 }

  const httpError = (status: number, detail?: string) =>
    Object.assign(new Error(`Request failed with status code ${status}`), {
      isAxiosError: true,
      response: { status, data: detail === undefined ? {} : { detail } },
    })
  // What axios rejects with when no response arrived at all.
  const networkError = () => Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' })

  function Probe() {
    const { user, loading, sessionUnavailable, retrySession } = useAuth()
    const state = loading ? 'loading' : user ? 'signed-in' : sessionUnavailable ? 'unavailable' : 'signed-out'
    return (
      <>
        <span data-testid="state">{state}</span>
        <button onClick={() => retrySession()}>retry</button>
      </>
    )
  }

  beforeEach(() => {
    vi.clearAllMocks()
    // mockReset, not just clearAllMocks: a test that fails before consuming a
    // queued mock*Once would otherwise hand that answer to the next test.
    authApi.getMe.mockReset()
    authApi.getProfile.mockReset()
    authApi.getProfile.mockResolvedValue(profile)
    localStorage.clear()
    sessionStorage.clear()
    localStorage.setItem('access_token', TOKEN)
  })

  const settled = async () => {
    await waitFor(() => expect(screen.getByTestId('state')).not.toHaveTextContent('loading'))
    return screen.getByTestId('state').textContent
  }

  it('keeps the token on a network error and offers a retry', async () => {
    authApi.getMe.mockRejectedValueOnce(networkError())
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('unavailable')
    expect(localStorage.getItem('access_token')).toBe(TOKEN)
  })

  it.each([500, 502, 503])('keeps the token on a %i from /auth/me', async (status) => {
    authApi.getMe.mockRejectedValueOnce(httpError(status))
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('unavailable')
    expect(localStorage.getItem('access_token')).toBe(TOKEN)
  })

  it('keeps the token when /auth/me succeeds but /auth/profile fails with a 5xx', async () => {
    authApi.getMe.mockResolvedValueOnce(me)
    authApi.getProfile.mockRejectedValueOnce(httpError(502))
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('unavailable')
    expect(localStorage.getItem('access_token')).toBe(TOKEN)
  })

  it('recovers on retry once the backend answers', async () => {
    authApi.getMe.mockRejectedValueOnce(httpError(502)).mockResolvedValueOnce(me)
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('unavailable')

    await userEvent.click(screen.getByText('retry'))

    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('signed-in'))
    expect(localStorage.getItem('access_token')).toBe(TOKEN)
    expect(authApi.getMe).toHaveBeenCalledTimes(2)
  })

  // The guard on the other side: a token the backend rejects is dead, and
  // keeping it would leave the student stuck on a retry that cannot succeed.
  it('clears the token on a 401 (expired, deleted account, unknown subject)', async () => {
    authApi.getMe.mockRejectedValueOnce(httpError(401, 'Could not validate credentials'))
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('signed-out')
    expect(localStorage.getItem('access_token')).toBeNull()
  })

  it('clears the token and leaves the notice on a 403 for a disabled account', async () => {
    authApi.getMe.mockRejectedValueOnce(httpError(403, 'This account has been disabled'))
    await renderWithProviders(<Probe />)
    expect(await settled()).toBe('signed-out')
    expect(localStorage.getItem('access_token')).toBeNull()
    expect(sessionStorage.getItem('atlas_auth_notice')).toBe('This account has been disabled')
  })
})