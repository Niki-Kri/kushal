import { z } from 'zod'
import type {
  CareProfile, CareProfilePage, Family, FamilyPage, Me, Membership, MembershipCreate,
  MembershipPage, Permission, ProfileCreate, TaskOccurrencePage, TimelineEventPage,
} from '../types/api'
import { memberRecord } from '../utils/validateMe'
import { ApiError, type ApiAdapter } from './api'
import { event, localDay, profile, task } from './dashboard'

const name = z.string().regex(/\S/)
const family = z.strictObject({
  family_id: z.guid(), name, timezone: profile.shape.timezone, owner_user_id: name,
})
const cursor = name.nullable()
const familyPage = z.strictObject({ items: z.array(family), next_cursor: cursor })
const listProfile = profile.extend({ pending_restorations: z.never().optional() })
const profilePage = z.object({ items: z.array(listProfile), next_cursor: cursor })
const memberPage = z.object({ items: z.array(memberRecord), next_cursor: cursor })

export function ownMembership(me: Me, id: string) {
  return me.memberships.find(m => m.family_id === id && m.active && m.user_id === me.user.user_id)
}

export function hasAccess(m: Membership, p: CareProfile, permission: Permission) {
  const grant = m.profile_grants.find(g => g.profile_id === p.profile_id)
  return m.active && m.family_id === p.family_id && p.consent_status === 'granted' &&
    (m.role !== 'self' || p.linked_user_id === m.user_id) &&
    !!grant?.permissions.includes('profile.read') && p.permitted_context.includes('profile.read') &&
    grant.permissions.includes(permission) && p.permitted_context.includes(permission)
}

async function collect<T>(fetchPage: (after?: string) => Promise<{ items: T[]; next_cursor: string | null }>,
  identify: (value: T) => string) {
  const seen = new Set<string>()
  const ids = new Set<string>()
  const rows: T[] = []
  let after: string | undefined
  do {
    const page = await fetchPage(after)
    for (const row of page.items) {
      const id = identify(row)
      if (ids.has(id)) throw new ApiError('response')
      ids.add(id)
      rows.push(row)
    }
    after = page.next_cursor ?? undefined
    if (after && seen.has(after)) throw new ApiError('response')
    if (after) seen.add(after)
  } while (after)
  return rows
}

export function listFamilies(api: ApiAdapter, me: Me, signal: AbortSignal) {
  return collect<Family>(after => api.request('listFamilies', {
    signal, query: after ? { cursor: after } : undefined,
    validate: (v): v is FamilyPage => {
      const page = familyPage.safeParse(v)
      return page.success && page.data.items.every(f => ownMembership(me, f.family_id))
    },
  }), f => f.family_id)
}

export type Household = {
  members: Membership[]
  profiles: CareProfile[]
  assignments: TaskOccurrencePage['items']
  timeline: TimelineEventPage['items']
}

const references: Record<TimelineEventPage['items'][number]['reference_type'], Permission> = {
  task: 'task.read', observation: 'observation.read', alert: 'alert.read', environment: 'environment.read',
}

export function listMembers(api: ApiAdapter, actor: Membership, signal: AbortSignal) {
  const { family_id } = actor
  const path = { family_id }
  return collect<Membership>(after => api.request('listMemberships', {
      path, signal, query: after ? { cursor: after } : undefined,
      validate: (v): v is MembershipPage => {
        const parsed = memberPage.safeParse(v)
        return parsed.success && parsed.data.items.every(m => m.family_id === family_id &&
          (m.user_id !== actor.user_id || (m.active && m.role === actor.role)))
      },
    }), m => m.user_id)
}

export async function listProfiles(api: ApiAdapter, actor: Membership, signal: AbortSignal) {
  const { family_id } = actor
  const path = { family_id }
  const rows = await (actor.profile_grants.some(g => g.permissions.includes('profile.read'))
      ? collect<CareProfile>(after => api.request('listProfiles', {
          path, signal, query: after ? { cursor: after } : undefined,
          validate: (v): v is CareProfilePage => {
            const page = profilePage.safeParse(v)
            return page.success && page.data.items.every(p => p.family_id === family_id)
          },
        }), p => p.profile_id) : [])
  return rows.map(row => profile.parse(row)).filter(p => hasAccess(actor, p, 'profile.read'))
}

export async function readHousehold(api: ApiAdapter, me: Me, family_id: string, signal: AbortSignal): Promise<Household> {
  const actor = ownMembership(me, family_id)
  if (!actor) throw new ApiError('permission')
  const path = { family_id }
  const [members, profiles] = await Promise.all([
    listMembers(api, actor, signal), listProfiles(api, actor, signal),
  ])
  const activity = await Promise.all(profiles.map(async p => {
    const query = { profile_id: p.profile_id }
    const matches = (row: typeof path & typeof query) => row.family_id === family_id && row.profile_id === p.profile_id
    const date = localDay(p.timezone, new Date())
    const [tasks, events] = await Promise.all([
      hasAccess(actor, p, 'task.read') ? collect<TaskOccurrencePage['items'][number]>(after => api.request('listTasks', {
        path, signal, query: { ...query, date, cursor: after },
        validate: (v): v is TaskOccurrencePage => z.object({
          items: z.array(task.refine(t => matches(t) && localDay(p.timezone, new Date(t.due_at)) === date)),
          next_cursor: cursor,
        }).safeParse(v).success,
      }), t => t.task_id) : undefined,
      hasAccess(actor, p, 'timeline.read') ? api.request('listTimeline', {
        path, query, signal,
        validate: (v): v is TimelineEventPage => z.object({
          items: z.array(event.refine(e => matches(e) && hasAccess(actor, p, references[e.reference_type]))),
          next_cursor: cursor,
        }).safeParse(v).success,
      }) : undefined,
    ])
    return { tasks: tasks ?? [], events: events?.items ?? [] }
  }))
  return {
    members: members.map(m => actor.role === 'admin' || m.user_id === me.user.user_id
      ? m : { ...m, profile_grants: [] }),
    profiles, assignments: activity.flatMap(a => a.tasks),
    timeline: activity.flatMap(a => a.events).sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at)),
  }
}

export type FamilyChange =
  | { kind: 'rename'; name: string }
  | { kind: 'profile'; profile_id: string; display_name: string; timezone: string }
  | { kind: 'createProfile'; body: ProfileCreate }
  | { kind: 'add' | 'edit'; body: MembershipCreate }
  | { kind: 'revoke'; user_id: string }

export function editable(actor: Membership, person: CareProfile) {
  return ['admin', 'parent', 'self'].includes(actor.role) && hasAccess(actor, person, 'profile.update')
}

export function manageable(actor: Membership, group: Family, target: Membership) {
  return actor.active && actor.role === 'admin' && actor.family_id === group.family_id &&
    target.family_id === group.family_id && target.active && target.user_id !== actor.user_id &&
    target.user_id !== group.owner_user_id
}

export async function changeFamily(api: ApiAdapter, me: Me, group: Family, data: Household, change: FamilyChange) {
  const { family_id } = group
  const actor = ownMembership(me, family_id)
  if (!actor || (me.active_demo && Date.parse(me.active_demo.expires_at) <= Date.now())) throw new ApiError('permission')
  const path = { family_id }
  if (change.kind === 'profile') {
    const person = data.profiles.find(p => p.profile_id === change.profile_id)
    if (!person || !editable(actor, person)) throw new ApiError('permission')
    const body = { display_name: change.display_name.trim(), timezone: change.timezone.trim() }
    if (!name.safeParse(body.display_name).success || !profile.shape.timezone.safeParse(body.timezone).success) throw new ApiError('request')
    await api.request('updateProfile', { path: { ...path, profile_id: person.profile_id }, body })
    return
  }
  if (change.kind === 'createProfile') {
    if (actor.role !== 'parent' && actor.role !== 'self') throw new ApiError('permission')
    const body = profile.pick({ display_name: true, profile_type: true, timezone: true }).parse(change.body)
    await api.request('createProfile', {
      path, body, validate: (v): v is CareProfile => {
        const result = listProfile.safeParse(v)
        return result.success && result.data.family_id === family_id && result.data.profile_type === body.profile_type
      },
    })
    return
  }
  if (actor.role !== 'admin') throw new ApiError('permission')
  if (change.kind === 'rename') {
    if (!change.name.trim()) throw new ApiError('request')
    await api.request('updateFamily', { path, body: { name: change.name.trim() },
      validate: (v): v is Family => family.safeParse(v).data?.family_id === family_id })
    return
  }
  const user_id = change.kind === 'revoke' ? change.user_id : change.body.user_id
  const target = data.members.find(m => m.user_id === user_id)
  if (user_id === actor.user_id || user_id === group.owner_user_id ||
    (change.kind === 'add' ? !!target : !target || !manageable(actor, group, target))) throw new ApiError('permission')
  if (change.kind === 'revoke') {
    await api.request('revokeMembership', { path: { ...path, user_id } })
    return
  }
  const { role, profile_grants } = change.body
  const proposed = memberRecord.safeParse({ ...actor, user_id, role, profile_grants })
  if (!proposed.success) throw new ApiError('request')
  // Never replace a grant collection that includes profiles outside the editor's view.
  for (const grant of [...profile_grants, ...(target?.profile_grants ?? [])]) {
    if (!data.profiles.some(p => p.profile_id === grant.profile_id && hasAccess(actor, p, 'profile.read'))) {
      throw new ApiError('permission')
    }
  }
  const validate = (v: unknown): v is Membership => {
    const parsed = memberRecord.safeParse(v)
    return parsed.success && parsed.data.family_id === family_id && parsed.data.user_id === user_id && parsed.data.role === role
  }
  if (change.kind === 'add') {
    await api.request('createMembership', { path, body: { user_id, role, profile_grants }, validate })
  } else {
    await api.request('updateMembership', { path: { ...path, user_id }, body: { role, profile_grants }, validate })
  }
}
