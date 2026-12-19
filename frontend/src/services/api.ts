import type {
  ApiPath, DemoSummary, ErrorCode, ErrorResponse, OperationId, PathParams,
  QueryParams, RequestBody, RequestHeaders, SuccessBody,
} from '../types/api'

// Runtime routing metadata from docs/openapi.yaml. Type-only imports disappear at build time.
const healthErrors = [429, 500, 503]
const accountErrors = [401, 403, 429, 500, 503]
const familyListErrors = [400, 401, 403, 422, 429, 500, 503]
const writeErrors = [400, 401, 403, 404, 409, 422, 429, 500, 503]
const readErrors = [400, 401, 403, 404, 422, 429, 500, 503]

function route(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', path: ApiPath,
  success: 200 | 201 | 204, query: string, headers: string, body: boolean, errors: number[]) {
  return { method, path, success, query: query.split(' '), headers: headers.split(' '), body, errors }
}

const routes = {
  getHealth: route('GET', '/health', 200, '', '', false, healthErrors),
  getCurrentAccount: route('GET', '/me', 200, '', '', false, accountErrors),
  listFamilies: route('GET', '/families', 200, 'cursor limit', '', false, familyListErrors),
  createFamily: route('POST', '/families', 201, '', '', true, writeErrors),
  getFamily: route('GET', '/families/{family_id}', 200, '', '', false, readErrors),
  updateFamily: route('PATCH', '/families/{family_id}', 200, '', 'X-Demo-Revision', true, writeErrors),
  listMemberships: route('GET', '/families/{family_id}/memberships', 200, 'cursor limit', '', false, readErrors),
  createMembership: route('POST', '/families/{family_id}/memberships', 201, '', 'X-Demo-Revision', true, writeErrors),
  updateMembership: route('PATCH', '/families/{family_id}/memberships/{user_id}', 200, '', 'X-Demo-Revision', true, writeErrors),
  revokeMembership: route('DELETE', '/families/{family_id}/memberships/{user_id}', 204, '', 'X-Demo-Revision', false, writeErrors),
  listProfiles: route('GET', '/families/{family_id}/profiles', 200, 'cursor limit', '', false, readErrors),
  createProfile: route('POST', '/families/{family_id}/profiles', 201, '', 'X-Demo-Revision', true, writeErrors),
  getProfile: route('GET', '/families/{family_id}/profiles/{profile_id}', 200, '', '', false, readErrors),
  updateProfile: route('PATCH', '/families/{family_id}/profiles/{profile_id}', 204, '', 'X-Demo-Revision', true, writeErrors),
  removeProfile: route('DELETE', '/families/{family_id}/profiles/{profile_id}', 204, '', 'X-Demo-Revision', false, writeErrors),
  listRoutines: route('GET', '/families/{family_id}/profiles/{profile_id}/routines', 200, 'cursor limit', '', false, readErrors),
  createRoutine: route('POST', '/families/{family_id}/profiles/{profile_id}/routines', 201, '', 'X-Demo-Revision', true, writeErrors),
  updateRoutine: route('PATCH', '/families/{family_id}/profiles/{profile_id}/routines/{routine_id}', 200, '', 'X-Demo-Revision', true, writeErrors),
  deactivateRoutine: route('DELETE', '/families/{family_id}/profiles/{profile_id}/routines/{routine_id}', 204, '', 'X-Demo-Revision', false, writeErrors),
  listTasks: route('GET', '/families/{family_id}/tasks', 200, 'cursor limit date profile_id', '', false, readErrors),
  completeTask: route('POST', '/families/{family_id}/tasks/{task_id}/complete', 200, '', 'X-Demo-Revision Idempotency-Key', true, writeErrors),
  skipTask: route('POST', '/families/{family_id}/tasks/{task_id}/skip', 200, '', 'X-Demo-Revision', true, writeErrors),
  listObservations: route('GET', '/families/{family_id}/profiles/{profile_id}/observations', 200, 'cursor limit observation_type start_at end_at', '', false, readErrors),
  createObservation: route('POST', '/families/{family_id}/profiles/{profile_id}/observations', 201, '', 'X-Demo-Revision Idempotency-Key', true, writeErrors),
  listReadings: route('GET', '/families/{family_id}/profiles/{profile_id}/environment', 200, 'cursor limit location_scope start_at end_at', '', false, readErrors),
  createReading: route('POST', '/families/{family_id}/profiles/{profile_id}/environment', 201, '', 'X-Demo-Revision', true, writeErrors),
  getWeather: route('GET', '/families/{family_id}/profiles/{profile_id}/weather', 200, '', '', false, readErrors),
  getInsights: route('GET', '/families/{family_id}/profiles/{profile_id}/insights', 200, '', '', false, readErrors),
  listTimeline: route('GET', '/families/{family_id}/timeline', 200, 'cursor limit profile_id start_at end_at', '', false, readErrors),
  listAlerts: route('GET', '/families/{family_id}/alerts', 200, 'cursor limit profile_id status start_at end_at', '', false, readErrors),
  getAlert: route('GET', '/families/{family_id}/alerts/{alert_id}', 200, '', '', false, readErrors),
  applyAlertAction: route('POST', '/families/{family_id}/alerts/{alert_id}/actions', 200, '', 'X-Demo-Revision', true, writeErrors),
  askAssistant: route('POST', '/families/{family_id}/assistant/messages', 200, '', '', true, readErrors),
  createDemoSession: route('POST', '/demo/sessions', 201, '', 'Idempotency-Key', false, writeErrors),
  simulateScenario: route('POST', '/demo/sessions/{session_id}/simulate', 200, '', 'Idempotency-Key', true, writeErrors),
  resetDemoSession: route('POST', '/demo/sessions/{session_id}/reset', 200, '', 'Idempotency-Key', true, writeErrors),
} satisfies Record<OperationId, ReturnType<typeof route>>

type WithKey = { 'Idempotency-Key': string }
export type ApiRequest<K extends OperationId> = {
  signal?: AbortSignal
} & (undefined extends QueryParams<K> ? { query?: QueryParams<K> } : { query: QueryParams<K> })
  & (PathParams<K> extends undefined ? { path?: never } : { path: PathParams<K> })
  & ([RequestBody<K>] extends [never] ? { body?: never } : { body: RequestBody<K> })
  & (RequestHeaders<K> extends WithKey ? { headers: WithKey } : { headers?: never })
  & (SuccessBody<K> extends void ? { validate?: never } : {
    validate: (value: unknown) => value is SuccessBody<K>
  })

// Create a new context on account, family or revision change and abort the old signal.
export interface ApiContext {
  getAccessToken?: () => Promise<string | null>
  demo?: Pick<DemoSummary, 'family_id' | 'revision'> | null
  signal?: AbortSignal
}

const messages = {
  mode: "Invalid VITE_USE_MOCKS configuration. Fictional data requires local development mode.",
  unsupported: "This operation or filter is unavailable in the fictional snapshot.",
  configuration: 'Check VITE_API_BASE_URL. Use HTTPS or a local HTTP development server.',
  request: 'The request parameters are invalid.',
  authentication: 'Please sign in again.',
  permission: 'Access is unavailable.',
  missing: 'The requested resource is unavailable.',
  validation: 'Check the submitted information.',
  conflict: 'The record has changed. Refresh before trying again.',
  revision: 'The demo has changed. Refresh the session.',
  limited: 'Too many requests. Try again later.',
  unavailable: 'The service is unavailable.',
  network: 'Could not reach the service.',
  cancelled: 'The request was cancelled.',
  response: 'The service returned an unexpected response.',
}
type Failure = keyof typeof messages
type Envelope = ErrorResponse['error']

export class ApiError extends Error {
  readonly kind: Failure
  readonly status?: number
  readonly code?: ErrorCode
  // Untrusted diagnostic metadata. Never render or log these values directly.
  #metadata?: Pick<Envelope, 'request_id' | 'details'>

  constructor(kind: Failure, status?: number, error?: Envelope) {
    super(messages[kind])
    this.name = 'ApiError'
    this.kind = kind
    this.status = status
    this.code = error?.code
    if (error) this.#metadata = { request_id: error.request_id, details: error.details }
  }

  get requestId() { return this.#metadata?.request_id }
  get details() { return this.#metadata?.details }
}

const codes: Record<ErrorCode, number> = {
  BAD_REQUEST: 400, INVALID_CURSOR: 400, DEMO_REVISION_REQUIRED: 400,
  IDEMPOTENCY_KEY_REQUIRED: 400, AUTHENTICATION_REQUIRED: 401,
  PERMISSION_DENIED: 403, DEMO_EXPIRED: 403, RESOURCE_NOT_FOUND: 404,
  STALE_VERSION: 409, STALE_DEMO_REVISION: 409, IDEMPOTENCY_CONFLICT: 409,
  IDEMPOTENCY_IN_PROGRESS: 409, INVALID_TRANSITION: 409, TASK_SUPERSEDED: 409,
  CONFLICT: 409, VALIDATION_ERROR: 422, RATE_LIMITED: 429, INTERNAL_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
}
const failures: Partial<Record<number, Failure>> = {
  400: 'request', 401: 'authentication', 403: 'permission', 404: 'missing',
  409: 'conflict', 422: 'validation', 429: 'limited', 500: 'unavailable', 503: 'unavailable',
}

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isEnvelope(value: unknown, status: number): value is ErrorResponse {
  if (!record(value) || Object.keys(value).length !== 1 || !record(value.error)) return false
  const error = value.error
  return Object.keys(error).length === 4 && Object.entries(codes).some(
    ([code, expected]) => error.code === code && status === expected,
  ) && text(error.message) && text(error.request_id) && Array.isArray(error.details)
    && error.details.every(item => record(item) && Object.keys(item).length === 2
      && text(item.field) && text(item.message))
}

function apiBase() {
  const raw: unknown = import.meta.env.VITE_API_BASE_URL
  if (!text(raw) || !/^https?:\/\/[^/]/i.test(raw) || /[?#\\\s]/.test(raw) || !URL.canParse(raw)) {
    throw new ApiError('configuration')
  }
  const url = new URL(raw)
  const local = import.meta.env.DEV && !import.meta.env.PROD &&
    ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
  if (url.username || url.password || (url.protocol !== 'https:' && !local)) {
    throw new ApiError('configuration')
  }
  const stage = url.pathname.replace(/\/+$/, '').replace(/(?:\/api\/v1)+$/, '')
  if (stage.split('/api/v1/').length > 1) throw new ApiError('configuration')
  return url.origin + stage + '/api/v1'
}

function requestUrl(spec: ReturnType<typeof route>, path: unknown, query: unknown) {
  const suffix = spec.path.replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = record(path) && path[key]
    if (!text(value) || value === '.' || value === '..') throw new ApiError('request')
    return encodeURIComponent(value)
  })
  const url = new URL(apiBase() + suffix)
  if (record(query)) {
    for (const [key, value] of Object.entries(query)) {
      if (value === undefined) continue
      if (!spec.query.includes(key) || !['string', 'number', 'boolean'].includes(typeof value)) {
        throw new ApiError('request')
      }
      url.searchParams.set(key, String(value))
    }
  }
  return url
}

function applicable(spec: ReturnType<typeof route>, code: ErrorCode) {
  switch (code) {
    case 'INVALID_CURSOR': return spec.query.includes('cursor')
    case 'IDEMPOTENCY_KEY_REQUIRED':
    case 'IDEMPOTENCY_CONFLICT':
    case 'IDEMPOTENCY_IN_PROGRESS': return spec.headers.includes('Idempotency-Key')
    case 'DEMO_REVISION_REQUIRED': return spec.headers.includes('X-Demo-Revision')
    case 'STALE_DEMO_REVISION': return spec.path === '/demo/sessions' || spec.headers.includes('X-Demo-Revision') || spec.path.includes('{session_id}')
    case 'TASK_SUPERSEDED': return spec.path.includes('{task_id}')
    case 'STALE_VERSION': return spec.path.includes('{task_id}') || spec.path.includes('{alert_id}')
    default: return true
  }
}

async function readResponse(response: Response, spec: ReturnType<typeof route>, validate?: (data: unknown) => boolean) {
  const { status } = response
  const { success } = spec
  if (status === 204 && success === 204) return
  let data: unknown
  if (response.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'application/json') {
    try { data = await response.json() } catch { data = undefined }
  }
  if (!response.ok) {
    const error = spec.errors.includes(status) && isEnvelope(data, status) && applicable(spec, data.error.code)
      ? data.error : undefined
    const kind = error?.code === 'STALE_DEMO_REVISION' ? 'revision' : failures[status] ?? 'response'
    throw new ApiError(kind, status, error)
  }
  if (status === success && record(data)) {
    try { if (validate?.(data)) return data } catch { /* Never expose validator internals. */ }
  }
  throw new ApiError('response', status)
}

export function createApi(context: ApiContext = {}) {
  function request<K extends OperationId>(operation: K, options: ApiRequest<NoInfer<K>>): Promise<SuccessBody<K>>
  async function request<K extends OperationId>(operation: K, options: ApiRequest<K>): Promise<unknown> {
    const signal = AbortSignal.any([context.signal, options.signal].filter((s): s is AbortSignal => !!s))
    let phase: Failure = 'request'
    try {
      signal.throwIfAborted()
      if (!Object.hasOwn(routes, operation)) throw new ApiError('request')
      const spec = routes[operation]
      if (operation === 'listTasks' && !(record(options.query) && 'date' in options.query && text(options.query.date))) {
        throw new ApiError('request')
      }
      const url = requestUrl(spec, options.path, options.query)
      const headers = new Headers()
      const key = options.headers?.['Idempotency-Key']
      if (spec.headers.includes('Idempotency-Key')) {
        if (!text(key) || key.trim() !== key) throw new ApiError('request')
        headers.set('Idempotency-Key', key)
      } else if (key !== undefined) throw new ApiError('request')

      const demo = context.demo
      if (demo && spec.headers.includes('X-Demo-Revision') && options.path && 'family_id' in options.path
        && options.path.family_id === demo.family_id) {
        if (!Number.isSafeInteger(demo.revision) || demo.revision < 1) throw new ApiError('request')
        headers.set('X-Demo-Revision', String(demo.revision))
      }
      if (spec.body !== (options.body !== undefined)) throw new ApiError('request')
      const body = spec.body ? JSON.stringify(options.body) : undefined
      if (body !== undefined) headers.set('Content-Type', 'application/json')
      if (operation !== 'getHealth') {
        phase = 'authentication'
        const token = await context.getAccessToken?.()
        signal.throwIfAborted()
        if (!text(token) || /\s/.test(token)) throw new ApiError('authentication')
        headers.set('Authorization', 'Bearer ' + token)
      }
      phase = 'network'
      const response = await fetch(url, {
        method: spec.method, headers, body, signal,
        redirect: 'error', credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer',
      })
      if (response.redirected || (response.url && new URL(response.url).origin !== url.origin)) {
        throw new ApiError('response')
      }
      const result = await readResponse(response, spec, options.validate)
      signal.throwIfAborted()
      return result
    } catch (error) {
      if (signal.aborted || (error instanceof Error && error.name === 'AbortError')) {
        throw new ApiError('cancelled')
      }
      if (error instanceof ApiError) throw error
      throw new ApiError(phase)
    }
  }
  return { request }
}

export type ApiAdapter = ReturnType<typeof createApi> & (
  | { mode: 'real'; label: null }
  | { mode: 'mock'; label: 'Fictional demo · Local snapshot' }
)

type AdapterContext = (ApiContext & { mockAccount?: never }) | {
  mockAccount: keyof typeof import('./mock').fictionalFixtures
  signal?: AbortSignal
  getAccessToken?: never
  demo?: never
}

// Select once per context. A real request failure never changes the selected mode.
export async function createApiAdapter(context: AdapterContext = {}): Promise<ApiAdapter> {
  const flag: unknown = import.meta.env.VITE_USE_MOCKS
  if (flag === undefined || flag === 'false') {
    if (context.mockAccount !== undefined) throw new ApiError('mode')
    return { mode: 'real', label: null, ...createApi(context) }
  }
  if (import.meta.env.DEV && !import.meta.env.PROD && flag === 'true') {
    if (context.getAccessToken || context.demo) throw new ApiError('mode')
    const account = context.mockAccount
    if (account !== 'rahul' && account !== 'meera') throw new ApiError('authentication')
    const { createMockApi } = await import('./mock')
    return {
      mode: 'mock',
      label: 'Fictional demo · Local snapshot',
      ...createMockApi(account, context.signal),
    }
  }
  throw new ApiError('mode')
}
