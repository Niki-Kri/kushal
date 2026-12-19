import { skipToken, type QueryFunction } from '@tanstack/react-query'
import type { ApiAdapter } from '../services/api'
import type { DemoSummary, QueryParams, ResourceId, Subject } from '../types/api'

type Mode = ApiAdapter['mode']
export interface AuthorizedScope {
  mode: Mode
  accountId: Subject
  familyId: ResourceId | null
  profileId: ResourceId | null
  demo: Pick<DemoSummary, 'session_id' | 'revision'> | null
}

type Read = 'getCurrentAccount' | 'listFamilies' | 'listProfiles' | 'getProfile'
  | 'listTasks' | 'listObservations' | 'listTimeline' | 'listAlerts' | 'getAlert'

type Filters<K extends Read> = K extends 'getAlert'
  ? { alert_id: ResourceId }
  : QueryParams<K>

// Only identifiers and approved GET filters belong in keys, never session objects.
function scopeKey(scope: AuthorizedScope) {
  return ['protected', scope.mode, scope.accountId, scope.familyId, scope.profileId,
    scope.demo?.session_id ?? null, scope.demo?.revision ?? null] as const
}

export const queryKeys = {
  health: (mode: Mode) => ['public', mode, 'getHealth'] as const,
  scope: scopeKey,
  read<K extends Read>(scope: AuthorizedScope, operation: K, filters: Filters<NoInfer<K>>) {
    const params: Record<string, string | number> = {}
    for (const key of ['alert_id', 'profile_id', 'date', 'cursor', 'limit', 'start_at', 'end_at',
      'observation_type', 'status']) {
      const value: unknown = filters && Reflect.get(filters, key)
      if (typeof value === 'string' || typeof value === 'number') params[key] = value
    }
    return [...scopeKey(scope), operation, params] as const
  },
}

// Pass null until both identity and the operation's access grants are confirmed.
export function protectedRead<K extends Read, T>(
  scope: AuthorizedScope | null,
  operation: K,
  filters: Filters<NoInfer<K>>,
  queryFn: QueryFunction<T>,
) {
  const needsFamily = operation !== 'getCurrentAccount' && operation !== 'listFamilies'
  const needsProfile = operation === 'getProfile' || operation === 'listObservations'
  if (!scope?.accountId || (needsFamily && !scope.familyId) || (needsProfile && !scope.profileId)) {
    return { queryKey: ['disabled', operation], queryFn: skipToken } as const
  }
  return { queryKey: queryKeys.read(scope, operation, filters), queryFn } as const
}
