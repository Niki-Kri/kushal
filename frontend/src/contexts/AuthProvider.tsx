import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { ApiError } from '../services/api'
import { createAuthService } from '../services/auth'
import { AuthConfigError, type ManagedLoginSettings } from '../utils/authConfig'
import { isMe } from '../utils/validateMe'
import { accountState, AuthContext, type AuthContextValue, type AuthState } from './AuthContext'

type Props = { children: ReactNode; settings?: ManagedLoginSettings }
type Service = Awaited<ReturnType<typeof createAuthService>>
type Actions = Pick<AuthContextValue, 'signIn' | 'logout'>

function failure(error: unknown): AuthState {
  if (error instanceof AuthConfigError) return { status: 'error', reason: 'configuration', me: null }
  if (error instanceof ApiError) {
    if (error.status === 403) return { status: 'error', reason: 'forbidden', me: null }
    if (error.status === 401 || error.kind === 'authentication') return { status: 'expired', me: null }
    if (error.kind === 'response') return { status: 'error', reason: 'invalidAccount', me: null }
    if (error.kind === 'configuration' || error.kind === 'mode') {
      return { status: 'error', reason: 'configuration', me: null }
    }
  }
  return { status: 'error', reason: 'unavailable', me: null }
}

export function AuthProvider(props: Props) {
  // Different managed-login settings must never render the previous account.
  return <Session key={JSON.stringify(props.settings)} {...props} />
}

function Session({ children, settings }: Props) {
  const client = useQueryClient()
  const [state, setState] = useState<AuthState>({ status: 'loading', me: null })
  const actions = useRef<Actions | null>(null)
  const [config] = useState(settings)

  useEffect(() => {
    let service: Service | undefined
    let pending: Promise<Service> | undefined
    let active = true
    let version = 0
    let signingOut = false
    let signingIn = false

    // Invalidate in-flight reads before publishing a new session or logout.
    async function restore(retried = false) {
      const current = ++version
      setState({ status: 'loading', me: null })
      try {
        const auth = await connect()
        if (!active || current !== version) return
        const subject = await auth.getSubject()
        if (!active || current !== version) return
        if (!subject) {
          client.clear()
          setState({ status: 'signedOut', me: null })
          return
        }
        const me = await auth.api.request('getCurrentAccount', { validate: isMe })
        if (!active || current !== version) return
        const next = accountState(subject, me, auth.api)
        if (next.status !== 'authenticated') client.clear()
        setState(next.status === 'authenticated' && next.me.active_demo
          ? { ...next, api: auth.forDemo(next.me.active_demo) }
          : next)
      } catch (error) {
        if (!active || current !== version) return
        // The service handles refresh. Replay only this safe read, at most once.
        if (!retried && error instanceof ApiError && error.status === 401) {
          void restore(true)
          return
        }
        client.clear()
        setState(failure(error))
      }
    }

    async function connect() {
      if (service) return service
      pending ??= initialize().finally(() => { pending = undefined })
      return pending
    }

    async function initialize() {
      const auth = await createAuthService({
        client, settings: config,
        onSessionEvent(event) {
          if (!active || signingOut || event === 'renewed') return
          ++version
          signingIn = false
          if (event !== 'signedIn') service = undefined // already disposed by auth.ts
          if (event === 'signedIn' || event === 'accountChanged') {
            client.clear()
            void restore()
          } else if (event === 'signInFailed') {
            setState({ status: 'error', reason: 'signInFailed', me: null })
          } else {
            setState({ status: event, me: null })
          }
        },
      })
      if (!active) auth.dispose()
      else service = auth
      return auth
    }

    actions.current = {
      async signIn() {
        if (!active || signingOut || signingIn) return
        signingIn = true
        const current = ++version
        setState({ status: 'loading', me: null })
        try {
          const auth = await connect()
          if (active && current === version) await auth.signIn()
        } catch (error) {
          if (active && current === version) setState(failure(error))
        } finally {
          signingIn = false
        }
      },
      async logout() {
        if (!active || signingOut) return
        signingOut = true
        ++version
        setState({ status: 'signingOut', me: null })
        client.clear()
        try {
          const auth = await connect()
          if (!active) return
          await auth.logout()
          if (active) setState({ status: 'signedOut', me: null })
        } catch (error) {
          if (active) setState(failure(error))
        } finally {
          service = undefined
          signingOut = false
        }
      },
    }
    void restore()
    return () => {
      active = false
      actions.current = null
      if (service) service.dispose()
      else client.clear()
    }
  }, [client, config])

  return (
    <AuthContext.Provider value={{
      state,
      signIn: async () => {
        if (state.status === 'signedOut' || state.status === 'expired' || state.status === 'error') {
          await actions.current?.signIn()
        }
      },
      logout: async () => { await actions.current?.logout() },
    }}>
      {children}
    </AuthContext.Provider>
  )
}
