import { z } from 'zod'
import type { Me, Permission, Role, Subject } from '../types/api'

const nonblank = z.string().regex(/\S/)
const instant = z.iso.datetime().regex(/:\d{2}:\d{2}(?:\.\d+)?Z$/)
export const roles = z.enum(['admin', 'parent', 'self', 'caregiver', 'remote_member'])
export const permissions = z.enum([
  'profile.read', 'profile.update', 'routine.read', 'routine.manage',
  'task.read', 'task.complete', 'task.skip', 'observation.read', 'observation.create',
  'environment.read', 'environment.create', 'insight.read', 'timeline.read',
  'alert.read', 'alert.acknowledge', 'alert.assign', 'alert.resolve', 'alert.dismiss',
  'assistant.use',
])

// C03: reject impossible grants. Eligibility alone never grants access.
export const denied: Record<Role, ReadonlySet<Permission>> = {
  admin: new Set(['routine.manage', 'task.complete', 'task.skip', 'observation.create',
    'environment.create', 'alert.acknowledge', 'alert.assign', 'alert.resolve', 'alert.dismiss']),
  caregiver: new Set(['profile.update']),
  remote_member: new Set(['profile.update', 'routine.manage', 'task.complete', 'task.skip',
    'observation.create', 'environment.create']),
  parent: new Set(),
  self: new Set(),
}

export const memberRecord = z.strictObject({
  family_id: z.guid(),
  user_id: nonblank,
  role: roles,
  active: z.boolean(),
  joined_at: instant,
  profile_grants: z.array(z.strictObject({
    profile_id: z.guid(),
    permissions: z.array(permissions).refine(items => new Set(items).size === items.length),
  })),
}).refine(member => {
  const ids = new Set<string>()
  for (const grant of member.profile_grants) {
    const id = grant.profile_id.toLowerCase()
    if (ids.has(id) || grant.permissions.some(permission => denied[member.role].has(permission))) {
      return false
    }
    ids.add(id)
  }
  return true
})

const account = z.strictObject({
  user: z.strictObject({
    user_id: nonblank,
    display_name: nonblank,
    preferred_language: nonblank,
    created_at: instant,
  }),
  memberships: z.array(memberRecord.refine(m => m.active)),
  active_demo: z.strictObject({
    session_id: z.guid(),
    family_id: z.guid(),
    owner_user_id: nonblank,
    expires_at: instant,
    revision: z.int().positive(),
    can_simulate: z.boolean(),
    can_reset: z.boolean(),
  }).nullable(),
}).refine(({ user, memberships, active_demo: demo }) => {
  const families = new Set<string>()
  for (const member of memberships) {
    const id = member.family_id.toLowerCase()
    if (member.user_id !== user.user_id || families.has(id)) return false
    families.add(id)
  }
  return !demo || (families.has(demo.family_id.toLowerCase()) &&
    (!demo.can_reset || demo.owner_user_id === user.user_id))
}) satisfies z.ZodType<Me>

// Structural validation for wire JSON and fixed fictional snapshots. No access decision.
export function isMe(value: unknown): value is Me {
  return account.safeParse(value).success
}

// Bind the real /me validator to the authenticated session, never to form or URL data.
export function validateMeForSubject(subject: Subject) {
  return (value: unknown): value is Me =>
    isMe(value) && value.user.user_id === subject &&
    (!value.active_demo || Date.parse(value.active_demo.expires_at) > Date.now())
}
