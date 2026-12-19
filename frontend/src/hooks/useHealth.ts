import { queryOptions, skipToken, useQuery } from '@tanstack/react-query'
import type { ApiAdapter } from '../services/api'
import type { Health } from '../types/api'
import { queryKeys } from '../utils/queryKeys'

export function isHealth(value: unknown): value is Health {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    && Object.keys(value).length === 1 && Object.hasOwn(value, 'status')
    && 'status' in value && value.status === 'ready'
}

export function healthOptions(api: ApiAdapter) {
  return queryOptions({
    queryKey: queryKeys.health(api.mode),
    queryFn: api.mode === 'mock' ? skipToken : ({ signal }) =>
      api.request('getHealth', { signal, validate: isHealth }),
  })
}

export function useHealth(api: ApiAdapter) {
  const query = useQuery(healthOptions(api))
  return api.mode === 'mock'
    ? { status: 'not_checked', mode: api.mode } as const
    : query
}
