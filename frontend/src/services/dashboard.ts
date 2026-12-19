import { z } from 'zod'
import type {
  AlertSummaryPage, CareProfile, Permission, TaskOccurrencePage, TimelineEventPage, WeatherResult,
} from '../types/api'
import { permissions } from '../utils/validateMe'
import { ApiError, type ApiAdapter } from './api'

const id = z.guid()
const text = z.string().regex(/\S/)
const instant = z.iso.datetime()
const cursor = text.nullable()
const identity = { family_id: id, profile_id: id }
export const profile = z.object({
  ...identity, display_name: text, profile_type: z.enum(['baby', 'elderly']),
  timezone: text.refine(timeZone => {
    try { new Intl.DateTimeFormat('en', { timeZone }); return true } catch { return false }
  }),
  consent_status: z.enum(['pending', 'granted', 'revoked']),
  linked_user_id: text.nullable(), permitted_context: z.array(permissions),
})
const status = z.enum(['pending', 'completed', 'unconfirmed', 'skipped'])
export const task = z.object({
  ...identity, task_id: id, routine_id: id, due_at: instant, status,
  routine_summary: z.object({ title: text, routine_type: text }),
  assigned_user_id: text.nullable(), assignee_redacted: z.boolean(),
  completed_at: instant.nullable(), completed_by: text.nullable(), completion_actor_redacted: z.boolean(),
  version: z.int().positive(), can_complete: z.boolean(), can_skip: z.boolean(),
  history: z.array(z.object({
    action: z.enum(['complete', 'skip', 'unconfirmed']), actor_id: text.nullable(),
    actor_redacted: z.boolean(), performed_at: instant, resulting_status: status,
  })),
})
export const alert = z.object({
  ...identity, alert_id: id, type: text, priority: z.enum(['review', 'follow_up']),
  status: z.enum(['new', 'acknowledged', 'assigned', 'resolved', 'dismissed']),
  reasons: z.array(z.object({
    code: text, message: text, evidence: z.array(z.object({
      type: z.enum(['task', 'observation', 'environment', 'alert', 'routine']), id,
    })).min(1),
  })).min(1),
  suggested_action: text, assigned_user_id: text.nullable(), assignee_redacted: z.boolean(),
  created_at: instant, updated_at: instant, version: z.int().positive(),
})
export const event = z.object({
  ...identity, event_id: id, actor_id: text.nullable(), referenced_id: id, created_at: instant,
  summary: text, reference_type: z.enum(['observation', 'environment', 'task', 'alert']),
  event_type: z.enum(['observation_recorded', 'environment_recorded', 'task_unconfirmed',
    'task_completed', 'task_skipped', 'alert_created', 'alert_acknowledged', 'alert_assigned',
    'alert_resolved', 'alert_dismissed']),
})
export const weather = z.strictObject({
  availability: z.enum(['available', 'stale', 'unavailable']), location_scope: z.literal('outdoor'),
  reading: z.strictObject({
    ...identity, reading_id: id, location_scope: z.literal('outdoor'),
    source: z.enum(['simulated', 'provider']), temp_c: z.number(),
    humidity_pct: z.number().min(0).max(100).optional(),
    observed_at: instant, freshness: z.enum(['available', 'stale']),
  }).nullable(),
})

export type Summary = {
  profile: CareProfile
  date: string
  // Omitted means no grant. Null means an authorized read failed.
  tasks?: TaskOccurrencePage | null
  alerts?: AlertSummaryPage | null
  timeline?: TimelineEventPage | null
  weather?: WeatherResult | null
}

export function localDay(timeZone: string, date: Date) {
  return new Intl.DateTimeFormat('sv-SE', { timeZone }).format(date)
}

async function section<T>(allowed: boolean, read: () => Promise<T>) {
  if (!allowed) return undefined
  try {
    return await read()
  } catch (error) {
    // Never retain a partial profile after a possible authorization change.
    if (error instanceof ApiError && ['network', 'unavailable', 'limited', 'unsupported'].includes(error.kind)) return null
    throw error
  }
}

export async function loadSummary(api: ApiAdapter, path: Pick<CareProfile, 'family_id' | 'profile_id'>,
  grants: readonly Permission[], signal: AbortSignal): Promise<Summary> {
  if (!grants.includes('profile.read')) throw new ApiError('permission')
  const inScope = (item: typeof path) => item.family_id === path.family_id && item.profile_id === path.profile_id
  const response = await api.request('getProfile', {
    path, signal, validate: (value): value is CareProfile => {
      const result = profile.safeParse(value)
      return result.success && inScope(result.data) && result.data.permitted_context.includes('profile.read')
    },
  })
  // ConsentView is never a source of care data. Strip management-only fields before caching.
  if (!('family_id' in response)) throw new ApiError('permission', 403)
  const p = profile.parse(response)
  const date = localDay(p.timezone, new Date())
  const can = (permission: Permission) => p.consent_status === 'granted' &&
    grants.includes(permission) && p.permitted_context.includes(permission)
  const family = { family_id: path.family_id }
  const query = { profile_id: path.profile_id }
  const [tasks, alerts, timeline, conditions] = await Promise.all([
    section(can('task.read'), () => api.request('listTasks', {
      path: family, query: { ...query, date }, signal,
      validate: (v): v is TaskOccurrencePage => z.object({
        next_cursor: cursor, items: z.array(task.refine(t => inScope(t) && localDay(p.timezone, new Date(t.due_at)) === date)),
      }).safeParse(v).success,
    })),
    section(can('alert.read'), () => api.request('listAlerts', {
      path: family, query, signal,
      validate: (v): v is AlertSummaryPage => z.object({
        next_cursor: cursor, actionable_count: z.int().nonnegative(), items: z.array(alert.refine(inScope)),
      }).safeParse(v).success,
    })),
    section(can('timeline.read'), () => api.request('listTimeline', {
      path: family, query, signal,
      validate: (v): v is TimelineEventPage => z.object({
        next_cursor: cursor, items: z.array(event.refine(inScope)),
      }).safeParse(v).success,
    })),
    section(can('environment.read'), () => api.request('getWeather', {
      path, signal, validate: (v): v is WeatherResult => {
        const result = weather.safeParse(v)
        if (!result.success) return false
        const { reading, availability } = result.data
        return reading ? inScope(reading) && availability === reading.freshness : availability === 'unavailable'
      },
    })),
  ])
  return { profile: p, date, tasks, alerts, timeline, weather: conditions }
}
