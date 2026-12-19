import type { QueryClient } from '@tanstack/react-query'
import { Amplify } from 'aws-amplify'
import { fetchAuthSession, signInWithRedirect, signOut } from 'aws-amplify/auth'
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito'
import { Hub, sessionStorage } from 'aws-amplify/utils'
import { AuthConfigError, getAuthConfig, type ManagedLoginSettings } from '../utils/authConfig'
import { clearQueryContext } from '../utils/queryClient'
import { ApiError, createApi, createApiAdapter, type ApiAdapter, type ApiContext } from './api'

type SessionEvent = 'signedIn' | 'signedOut' | 'accountChanged' | 'expired' | 'renewed' | 'signInFailed'

interface AuthOptions {
  client: QueryClient
  settings?: ManagedLoginSettings
  demo?: ApiContext['demo']
  onSessionEvent?: (event: SessionEvent) => void
}

// One service per real authorization scope. Unmount protected observers before disposal.
// Local fictional snapshots use the existing mock adapter without this service.
export async function createAuthService({ client, settings, demo, onSessionEvent }: AuthOptions) {
  const controller = new AbortController()
  const { signal } = controller
  let subject: string | undefined
  let recovery: Promise<void> | undefined
  let attempted = false

  function dispose() {
    if (signal.aborted) return
    unsubscribe()
    clearQueryContext(client, controller)
  }

  function end(event: SessionEvent) {
    if (signal.aborted) return
    dispose()
    onSessionEvent?.(event)
  }

  function ensureActive() {
    if (signal.aborted) throw new ApiError('cancelled')
  }

  async function readAccessToken(forceRefresh = false) {
    ensureActive()
    const session = await fetchAuthSession({ forceRefresh }).catch(() => {
      end('expired')
      throw new ApiError('authentication')
    })
    ensureActive()
    const token = session.tokens?.accessToken
    if (!token) {
      if (subject) end('expired')
      return null
    }
    const sub = token.payload.sub
    if (!sub || token.payload.token_use !== 'access') {
      end('expired')
      throw new ApiError('authentication')
    }
    if (subject && subject !== sub) {
      end('accountChanged')
      throw new ApiError('authentication')
    }
    subject = sub
    return token.toString()
  }

  const getAccessToken = () => readAccessToken()
  const adapter = await createApiAdapter({ getAccessToken, signal, demo })
  const config = getAuthConfig(adapter, settings)
  if (config.mode !== 'real') throw new AuthConfigError('VITE_USE_MOCKS')
  const { userPoolId, clientId, domain, managedLogin } = config.cognito

  const unsubscribe = Hub.listen('auth', ({ payload }) => {
    switch (payload.event) {
      case 'signedOut': end('signedOut'); break
      case 'tokenRefresh_failure': end('expired'); break
      case 'signInWithRedirect_failure': end('signInFailed'); break
      case 'signedIn':
        if (subject && subject !== payload.data.userId) end('accountChanged')
        else onSessionEvent?.('signedIn')
    }
  })

  try {
    Amplify.configure({
      Auth: { Cognito: {
        userPoolId, userPoolClientId: clientId,
        loginWith: { oauth: {
          domain, responseType: 'code', scopes: [...managedLogin.scopes],
          redirectSignIn: [managedLogin.callbackUrl],
          redirectSignOut: [managedLogin.logoutUrl],
        } },
      } },
    })
    cognitoUserPoolsTokenProvider.setKeyValueStorage(sessionStorage)
  } catch {
    unsubscribe()
    throw new AuthConfigError('Cognito managed login')
  }

  // Coalesce simultaneous 401s. Surface the original failure even after renewal:
  // callers must decide whether to issue a new request, especially for mutations.
  async function recover() {
    if (recovery) return recovery
    if (attempted) return end('expired')
    attempted = true
    recovery = readAccessToken(true).then(token => {
      if (token) onSessionEvent?.('renewed')
      else end('expired')
    }).catch(() => end('expired')).finally(() => { recovery = undefined })
    return recovery
  }

  function scopedApi(transport: Pick<ApiAdapter, 'request'>): ApiAdapter {
    const request: ApiAdapter['request'] = async (operation, options) => {
      ensureActive()
      try {
        const result = await transport.request(operation, options)
        ensureActive()
        if (operation !== 'getHealth') attempted = false
        return result
      } catch (error) {
        if (!signal.aborted && operation !== 'getHealth' && error instanceof ApiError && error.status === 401) {
          await recover()
        }
        throw error
      }
    }
    return { ...adapter, request }
  }

  return {
    api: scopedApi(adapter),
    // Bind a new transport to the verified /me revision without mutating in-flight requests.
    forDemo({ family_id, revision }: NonNullable<ApiContext['demo']>) {
      return scopedApi(createApi({ getAccessToken, signal, demo: { family_id, revision } }))
    },
    getAccessToken,
    async getSubject() {
      return (await readAccessToken()) ? subject : undefined
    },
    dispose,
    async signIn() {
      ensureActive()
      try {
        await signInWithRedirect()
      } catch {
        end('signInFailed')
        throw new ApiError('authentication')
      }
    },
    async logout() {
      ensureActive()
      dispose()
      try {
        await signOut()
      } catch {
        onSessionEvent?.('expired')
        throw new ApiError('authentication')
      }
      onSessionEvent?.('signedOut')
    },
  }
}
