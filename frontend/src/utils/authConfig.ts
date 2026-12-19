import type { ApiAdapter } from '../services/api'

// Supply only confirmed app-client settings, never return URLs from user input.
export interface ManagedLoginSettings {
  readonly callbackUrl: string
  readonly logoutUrl: string
  readonly scopes: readonly string[]
}

export interface CognitoConfig {
  readonly region: string
  readonly userPoolId: string
  readonly clientId: string
  readonly domain: string
  readonly managedLogin: ManagedLoginSettings
}

export type AuthConfig =
  | { mode: 'mock' }
  | { mode: 'real'; cognito: CognitoConfig }

export class AuthConfigError extends Error {
  constructor(field: string) {
    super(`Sign-in is unavailable. Check the public configuration for ${field}.`)
    this.name = 'AuthConfigError'
  }
}

function required(field: string, value: unknown, pattern: RegExp): string {
  if (typeof value !== 'string' || !pattern.test(value) || value.trim() !== value) {
    throw new AuthConfigError(field)
  }
  return value
}

function cognitoDomain(value: unknown): string {
  // Accept a DNS hostname or HTTPS origin. Amplify expects the hostname only.
  const field = 'VITE_COGNITO_DOMAIN'
  const host = required(field, value, /^(?:https:\/\/)?[a-z0-9.-]+\/?$/i)
    .replace(/^https:\/\//i, '').replace(/\/$/, '').toLowerCase()
  const labels = host.split('.')
  if (host.length > 253 || labels.length < 2 || !/^[a-z]{2,}$/.test(labels.at(-1) ?? '')
    || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) {
    throw new AuthConfigError(field)
  }
  return host
}

function destination(field: string, value: unknown): string {
  const raw = required(field, value, /^https?:\/\/[^/\s#@\\]+(?:\/[^\s#\\]*)?$/)
  if (!URL.canParse(raw)) throw new AuthConfigError(field)
  const url = new URL(raw)
  const local = import.meta.env.DEV && !import.meta.env.PROD &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.origin !== window.location.origin || url.username || url.password ||
    (url.protocol !== 'https:' && !local)) {
    throw new AuthConfigError(field)
  }
  return raw
}

// Lazy by design: public pages can render before Cognito is provisioned.
// The adapter owns mode selection. Mock mode never provides Cognito credentials.
export function getAuthConfig(
  adapter: Pick<ApiAdapter, 'mode'>,
  settings?: ManagedLoginSettings,
): AuthConfig {
  if (adapter.mode === 'mock') {
    if (import.meta.env.DEV && !import.meta.env.PROD && import.meta.env.VITE_USE_MOCKS === 'true') {
      return { mode: 'mock' }
    }
    throw new AuthConfigError('VITE_USE_MOCKS')
  }

  const region = required('VITE_COGNITO_REGION', import.meta.env.VITE_COGNITO_REGION,
    /^[a-z]{2}(?:-[a-z]+)+-[0-9]+$/)
  const userPoolId = required('VITE_COGNITO_USER_POOL_ID', import.meta.env.VITE_COGNITO_USER_POOL_ID,
    /^[\w-]+_[a-zA-Z0-9]+$/)
  if (!userPoolId.startsWith(region + '_') || userPoolId.length > 55) {
    throw new AuthConfigError('VITE_COGNITO_USER_POOL_ID')
  }
  const clientId = required('VITE_COGNITO_CLIENT_ID', import.meta.env.VITE_COGNITO_CLIENT_ID,
    /^[\w+]{1,128}$/)
  const domain = cognitoDomain(import.meta.env.VITE_COGNITO_DOMAIN)

  if (!settings) throw new AuthConfigError('managed login destinations and scopes')
  const callbackUrl = destination('callback URL', settings.callbackUrl)
  const logoutUrl = destination('logout URL', settings.logoutUrl)
  const { scopes } = settings
  if (!Array.isArray(scopes) || !scopes.length ||
    !scopes.every(scope => typeof scope === 'string' && /^[\x21\x23-\x5b\x5d-\x7e]+$/.test(scope))) {
    throw new AuthConfigError('OAuth scopes')
  }

  return {
    mode: 'real',
    cognito: {
      region, userPoolId, clientId, domain,
      managedLogin: { callbackUrl, logoutUrl, scopes: [...scopes] },
    },
  }
}
