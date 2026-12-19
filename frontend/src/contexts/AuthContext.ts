import { createContext } from 'react'
import type { createAuthService } from '../services/auth'
import type { Subject } from '../types/api'
import { validateMeForSubject } from '../utils/validateMe'

type AuthService = Awaited<ReturnType<typeof createAuthService>>

// Only the provider should supply the session subject and the protected /me response.
export function accountState(subject: Subject, response: unknown, api: AuthService['api']) {
  const matchesSession = validateMeForSubject(subject)
  if (!matchesSession(response)) {
    return { status: 'error', reason: 'invalidAccount', me: null } as const
  }
  return { status: 'authenticated', me: response, api } as const
}

export type AuthState =
  | ReturnType<typeof accountState>
  | { readonly status: 'loading' | 'signedOut' | 'expired' | 'signingOut'; readonly me: null }
  | {
      readonly status: 'error'
      readonly reason: 'configuration' | 'signInFailed' | 'forbidden' | 'unavailable'
      readonly me: null
    }

export type AuthContextValue = Readonly<{
  state: AuthState
  signIn: AuthService['signIn']
  logout: AuthService['logout']
}>

// A missing provider is distinct from a confirmed signed-out session.
export const AuthContext = createContext<AuthContextValue | undefined>(undefined)
