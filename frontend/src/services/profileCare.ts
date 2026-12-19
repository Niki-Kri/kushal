import { z } from 'zod'
import type {
  CareProfile, Me, Observation, ObservationCreate, ObservationPage, Permission, ProfileType,
  TaskOccurrence, TaskOccurrencePage,
} from '../types/api'
import { changeSchedule, type RoutineChange } from './routines'
import { ApiError, type ApiAdapter } from './api'
import { localDay, profile, task } from './dashboard'

const careProfile = profile.extend({
  consent_status: z.literal('granted'),
  contact: z.string().regex(/\S/).optional(),
})
const observation = z.object({
  family_id: z.guid(), profile_id: z.guid(), observation_id: z.guid(),
  occurred_at: z.iso.datetime(), created_at: z.iso.datetime(), recorded_by: z.string().regex(/\S/),
  source: z.enum(['manual', 'sensor', 'simulated']),
}).and(z.discriminatedUnion('observation_type', [
  z.object({ observation_type: z.literal('feeding_ml'), value: z.number().positive(), unit: z.literal('ml') }),
  z.object({ observation_type: z.literal('feeding_event'), value: z.literal(true), unit: z.null() }),
  z.object({ observation_type: z.literal('diaper_change'), value: z.literal(true), unit: z.null() }),
  z.object({ observation_type: z.literal('check_in'), value: z.literal(true), unit: z.null() }),
  z.object({ observation_type: z.literal('activity_steps'), value: z.int().nonnegative(), unit: z.literal('steps') }),
  z.object({ observation_type: z.literal('sleep_minutes'), value: z.int().nonnegative(), unit: z.literal('minutes') }),
  z.object({ observation_type: z.literal('caregiver_note'), value: z.string().regex(/\S/).max(500), unit: z.null() }),
]))
const cursor = z.string().min(1).nullable()
const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase()
type Path = Pick<CareProfile, 'family_id' | 'profile_id'>
const matches = (path: Path, row: Path) =>
  same(path.family_id, row.family_id) && same(path.profile_id, row.profile_id)

export function profileScope(me: Me, id: string, type: ProfileType) {
  const members = me.memberships.filter(m => m.active && m.user_id === me.user.user_id &&
    m.profile_grants.some(g => same(g.profile_id, id) && g.permissions.includes('profile.read')))
  if (members.length !== 1) return
  const member = members[0]
  const grant = member.profile_grants.find(g => same(g.profile_id, id))
  if (!grant) return
  return { type, path: { family_id: member.family_id, profile_id: grant.profile_id }, member, grant }
}
export type Scope = NonNullable<ReturnType<typeof profileScope>>

export type CareData = {
  person: CareProfile
  date: string
  tasks?: TaskOccurrencePage
  log?: ObservationPage
}

export function allowed(scope: Scope, person: CareProfile, permission: Permission) {
  return matches(scope.path, person) && person.profile_type === scope.type && person.consent_status === 'granted' &&
    scope.grant.permissions.includes(permission) && person.permitted_context.includes(permission)
}

export function canRecord(scope: Scope, person: CareProfile) {
  return ['self', 'parent', 'caregiver'].includes(scope.member.role) &&
    allowed(scope, person, 'observation.read') && allowed(scope, person, 'observation.create')
}

export function canManage(scope: Scope, person: CareProfile) {
  return ['self', 'parent', 'caregiver'].includes(scope.member.role) &&
    allowed(scope, person, 'profile.read') && allowed(scope, person, 'routine.read') &&
    allowed(scope, person, 'routine.manage')
}

export function canAct(scope: Scope, person: CareProfile, item: TaskOccurrence, action: 'complete' | 'skip') {
  return ['self', 'parent', 'caregiver'].includes(scope.member.role) &&
    allowed(scope, person, 'task.read') && allowed(scope, person, action === 'complete' ? 'task.complete' : 'task.skip') &&
    matches(scope.path, item) && (action === 'complete' ? item.can_complete : item.can_skip) && !item.assignee_redacted &&
    (!item.assigned_user_id || item.assigned_user_id === scope.member.user_id) &&
    (item.status === 'pending' || item.status === 'unconfirmed')
}

function compatible(type: ProfileType, kind: Observation['observation_type']) {
  if (kind === 'caregiver_note' || kind === 'sleep_minutes') return true
  return type === 'baby' ? ['feeding_ml', 'feeding_event', 'diaper_change'].includes(kind)
    : kind === 'check_in' || kind === 'activity_steps'
}

export async function readCare(api: ApiAdapter, scope: Scope, signal: AbortSignal): Promise<CareData> {
  const { path } = scope
  const result = await api.request('getProfile', {
    path, signal, validate: (v): v is CareProfile => {
      const parsed = careProfile.safeParse(v)
      return parsed.success && allowed(scope, parsed.data, 'profile.read')
    },
  })
  const person = careProfile.parse(result)
  const date = localDay(person.timezone, new Date())
  const [tasks, log] = await Promise.all([
    allowed(scope, person, 'task.read') ? api.request('listTasks', {
      signal, path: { family_id: path.family_id }, query: { profile_id: path.profile_id, date },
      validate: (v): v is TaskOccurrencePage => z.object({
        next_cursor: cursor, items: z.array(task.refine(t => matches(path, t) &&
          localDay(person.timezone, new Date(t.due_at)) === date)),
      }).safeParse(v).success,
    }) : undefined,
    allowed(scope, person, 'observation.read') ? readLog(api, scope, signal, date, person.timezone) : undefined,
  ])
  return { person, date, tasks, log }
}

// Records arrive newest first. Fetch through the first older local day so a
// cursor cannot turn a partially loaded day into an apparent gap.
async function readLog(api: ApiAdapter, scope: Scope, signal: AbortSignal, date: string, timezone: string) {
  const first = new Date(date + 'T00:00:00Z')
  first.setUTCDate(first.getUTCDate() - 6)
  const start = first.toISOString().slice(0, 10)
  const seen = new Set<string>()
  const items: Observation[] = []
  const schema = z.object({
    next_cursor: cursor, items: z.array(observation.refine(o =>
      matches(scope.path, o) && compatible(scope.type, o.observation_type))),
  })
  let next: string | undefined
  do {
    const page: ObservationPage = await api.request('listObservations', {
      path: scope.path, signal, query: next ? { cursor: next } : undefined,
      validate: (v): v is ObservationPage => schema.safeParse(v).success,
    })
    items.push(...page.items)
    next = page.next_cursor ?? undefined
    if (!next || scope.type !== 'baby' ||
      page.items.some(o => localDay(timezone, new Date(o.occurred_at)) < start)) break
    if (seen.has(next)) throw new ApiError('response')
    seen.add(next)
  } while (next)
  return { items, next_cursor: next ?? null }
}

export type Entry =
  | RoutineChange
  | { kind: 'skip'; item: TaskOccurrence; note: string }
  | { kind: 'task'; item: TaskOccurrence }
  | { kind: 'check_in' | 'feeding_event' | 'diaper_change' }
  | { kind: 'feeding_ml' | 'sleep_minutes'; value: number }
  | { kind: 'activity_steps'; value: number }
  | { kind: 'caregiver_note'; value: string }

export async function saveCare(api: ApiAdapter, scope: Scope, person: CareProfile, entry: Entry) {
  const { path } = scope
  if (!allowed(scope, person, 'profile.read')) throw new ApiError('permission')
  if (entry.kind === 'createRoutine' || entry.kind === 'updateRoutine' || entry.kind === 'deactivateRoutine') {
    if (!canManage(scope, person)) throw new ApiError('permission')
    return changeSchedule(api, person, entry, scope.member.user_id)
  }
  if (entry.kind === 'skip') {
    const { item } = entry
    if (!canAct(scope, person, item, 'skip')) throw new ApiError('permission')
    const note = entry.note.trim()
    if (!note) throw new ApiError('request')
    await api.request('skipTask', {
      path: { family_id: path.family_id, task_id: item.task_id },
      body: { expected_version: item.version, note },
      validate: (value): value is TaskOccurrence => {
        const t = task.safeParse(value)
        return t.success && matches(path, t.data) && t.data.task_id === item.task_id &&
          t.data.status === 'skipped' && t.data.version > item.version
      },
    })
    return
  }
  const headers = { 'Idempotency-Key': crypto.randomUUID() }
  if (entry.kind === 'task') {
    const { item } = entry
    if (!canAct(scope, person, item, 'complete')) throw new ApiError('permission')
    await api.request('completeTask', {
      headers, path: { family_id: path.family_id, task_id: item.task_id },
      body: { expected_version: item.version },
      validate: (value): value is TaskOccurrence => {
        const t = task.safeParse(value)
        return t.success && matches(path, t.data) && t.data.task_id === item.task_id &&
          t.data.status === 'completed' && !!t.data.completed_at && t.data.version > item.version
      },
    })
    return
  }
  if (!canRecord(scope, person) || !compatible(scope.type, entry.kind)) throw new ApiError('permission')
  const base = { occurred_at: new Date().toISOString(), source: 'manual' } as const
  let body: ObservationCreate
  switch (entry.kind) {
    case 'feeding_ml':
      if (!Number.isFinite(entry.value) || entry.value <= 0) throw new ApiError('request')
      body = { ...base, observation_type: entry.kind, value: entry.value, unit: 'ml' }
      break
    case 'sleep_minutes':
    case 'activity_steps':
      if (!Number.isSafeInteger(entry.value) || entry.value < 0) throw new ApiError('request')
      body = entry.kind === 'sleep_minutes'
        ? { ...base, observation_type: entry.kind, value: entry.value, unit: 'minutes' }
        : { ...base, observation_type: entry.kind, value: entry.value, unit: 'steps' }
      break
    case 'caregiver_note': {
      const value = entry.value.trim()
      if (!value || value.length > 500) throw new ApiError('request')
      body = { ...base, observation_type: entry.kind, value, unit: null }
      break
    }
    case 'feeding_event':
    case 'diaper_change':
    case 'check_in':
      body = { ...base, observation_type: entry.kind, value: true, unit: null }
      break
  }
  await api.request('createObservation', {
    path, headers, body, validate: (value): value is Observation => {
      const o = observation.safeParse(value)
      return o.success && matches(path, o.data) && o.data.recorded_by === scope.member.user_id &&
        o.data.source === 'manual' && o.data.observation_type === body.observation_type &&
        o.data.value === body.value && Date.parse(o.data.occurred_at) === Date.parse(body.occurred_at)
    },
  })
}
