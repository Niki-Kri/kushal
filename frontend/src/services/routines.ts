import { z } from 'zod'
import type { CareProfile, Routine, RoutineCreate, RoutinePage } from '../types/api'
import { ApiError, type ApiAdapter } from './api'

const text = z.string().regex(/\S/, 'Enter a value.')
export const schedule = z.strictObject({
  title: text,
  routine_type: text,
  local_time: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Choose a valid time.'),
  weekdays: z.array(z.int().min(1).max(7)).min(1, 'Choose at least one day.')
    .refine(days => new Set(days).size === days.length, 'Choose each day only once.'),
  grace_minutes: z.int().nonnegative(),
  timezone: text,
  assigned_user_id: text.nullable(),
})
const routine = schedule.extend({
  routine_id: z.guid(), family_id: z.guid(), profile_id: z.guid(), active: z.boolean(),
})

export type RoutineChange =
  | { kind: 'createRoutine'; body: RoutineCreate }
  | { kind: 'updateRoutine'; item: Routine; body: RoutineCreate }
  | { kind: 'deactivateRoutine'; item: Routine }

function belongs(person: CareProfile, item: Routine) {
  return item.family_id === person.family_id && item.profile_id === person.profile_id
}

export async function listSchedules(api: ApiAdapter, person: CareProfile, signal: AbortSignal) {
  const { family_id, profile_id } = person
  const schema = z.object({
    items: z.array(routine.refine(item => belongs(person, item))),
    next_cursor: text.nullable(),
  })
  const items: Routine[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page: RoutinePage = await api.request('listRoutines', {
      path: { family_id, profile_id }, signal, query: cursor ? { cursor } : undefined,
      validate: (value): value is RoutinePage => schema.safeParse(value).success,
    })
    items.push(...page.items)
    cursor = page.next_cursor ?? undefined
    if (cursor && seen.has(cursor)) throw new ApiError('response')
    if (cursor) seen.add(cursor)
  } while (cursor)
  return items
}

// Only called after the profile service verifies the effective management grant.
export async function changeSchedule(api: ApiAdapter, person: CareProfile, change: RoutineChange, subject: string) {
  const { family_id, profile_id } = person
  const path = { family_id, profile_id }
  const item = change.kind === 'createRoutine' ? undefined : change.item
  if (item && (!belongs(person, item) || !item.active)) throw new ApiError('permission')
  if (change.kind === 'deactivateRoutine') {
    await api.request('deactivateRoutine', { path: { ...path, routine_id: change.item.routine_id } })
    return
  }
  const parsed = schedule.safeParse(change.body)
  if (!parsed.success || parsed.data.timezone !== person.timezone) throw new ApiError('request')
  const body = parsed.data
  const assigned = body.assigned_user_id
  if (assigned !== null && assigned !== subject && assigned !== item?.assigned_user_id) throw new ApiError('permission')
  const validate = (value: unknown): value is Routine => {
    const result = routine.safeParse(value)
    return result.success && belongs(person, result.data) && result.data.timezone === person.timezone &&
      (!item || result.data.routine_id === item.routine_id)
  }
  if (item) {
    await api.request('updateRoutine', { path: { ...path, routine_id: item.routine_id }, body, validate })
  } else {
    await api.request('createRoutine', { path, body, validate })
  }
}
