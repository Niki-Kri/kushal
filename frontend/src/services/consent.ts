import { z } from 'zod'
import type { CareProfile, Consent, ConsentUpdate, ConsentView, RestorationAuthorizationPatch, Me, Membership, MembershipPage, PendingRestoration, Permission } from '../types/api'
import { denied, memberRecord, permissions } from '../utils/validateMe'
import { ApiError, type ApiAdapter } from './api'
import { profile } from './dashboard'
import { hasAccess, ownMembership } from './family'

export type Scope = { family_id: string; profile_id: string }
export type Review = {
  family: string
  subject: string
  status: Consent
  name?: string
  management?: Required<ConsentView>
}
export type Directory = { members: Membership[]; approvals: PendingRestoration[] }
export type Change =
  | { kind: 'status'; value: Consent }
  | { kind: 'restrict'; user: string }
  | { kind: 'approve'; user: string; rights: Permission[] }
  | { kind: 'withdraw' | 'apply'; id: string }

export const transitions: Record<Consent, Consent[]> = {
  granted: ['revoked'], revoked: ['pending'], pending: ['granted', 'revoked'],
}
const subject = z.string().regex(/\S/)
const rights = z.array(permissions).refine(v => new Set(v).size === v.length)
const approval = z.strictObject({
  authorization_id: z.guid(), family_id: z.guid(), profile_id: z.guid(), user_id: subject,
  permissions: rights.refine(v => v.length > 0), issued_at: z.iso.datetime(), expires_at: z.iso.datetime(),
}).refine(a => {
  const lifetime = Date.parse(a.expires_at) - Date.parse(a.issued_at)
  return lifetime > 0 && lifetime <= 86400000
})
const limits = z.array(z.strictObject({ user_id: subject, permissions: rights }))
  .refine(rows => new Set(rows.map(r => r.user_id)).size === rows.length)
const management = z.strictObject({
  profile_id: z.guid(), consent_status: profile.shape.consent_status,
  sharing_limits: limits, pending_restorations: z.array(approval),
})
const full = profile.strict().extend({
  contact: subject.optional(), sharing_limits: limits.optional(), pending_restorations: z.array(approval).optional(),
})

function authorize(me: Me, path: Scope) {
  const actor = ownMembership(me, path.family_id)
  if (!actor || !actor.profile_grants.some(g => g.profile_id === path.profile_id) ||
      (me.active_demo && Date.parse(me.active_demo.expires_at) <= Date.now())) throw new ApiError('permission')
  return actor
}

// Keep management responses out of TanStack Query and ordinary profile projections.
export async function readConsent(api: ApiAdapter, me: Me, path: Scope, signal: AbortSignal): Promise<Review> {
  const actor = authorize(me, path)
  const record = await api.request('getProfile', {
    path, signal, validate: (v): v is CareProfile | ConsentView => {
      const parsed = full.safeParse(v)
      if (!parsed.success) return management.safeParse(v).success
      const p = parsed.data
      return hasAccess(actor, p, 'profile.read') && !!p.sharing_limits === !!p.pending_restorations
    },
  })
  if (record.profile_id !== path.profile_id || ('family_id' in record && record.family_id !== path.family_id))
    throw new ApiError('response')
  const view: Review = { family: path.family_id, subject: actor.user_id, status: record.consent_status, name: 'display_name' in record ? record.display_name : undefined }
  if (record.sharing_limits && record.pending_restorations) {
    const pending = record.pending_restorations
    if (pending.some(a => a.family_id !== path.family_id || a.profile_id !== path.profile_id) ||
        new Set(pending.map(a => a.user_id)).size !== pending.length) throw new ApiError('response')
    view.management = { profile_id: path.profile_id, consent_status: view.status,
      sharing_limits: record.sharing_limits, pending_restorations: pending }
  }
  return view
}

const directoryPage = z.strictObject({
  items: z.array(memberRecord), next_cursor: subject.nullable(), pending_restorations: z.array(approval).optional(),
})

export async function directory(api: ApiAdapter, me: Me, family_id: string, signal: AbortSignal): Promise<Directory> {
  const actor = ownMembership(me, family_id)
  if (!actor) throw new ApiError('permission')
  const members: Membership[] = []
  const approvals: PendingRestoration[] = []
  const seen = new Set<string>()
  let cursor: string | undefined
  do {
    const page: MembershipPage = await api.request('listMemberships', {
      path: { family_id }, signal, query: cursor ? { cursor } : undefined,
      validate: (v): v is MembershipPage => directoryPage.safeParse(v).success,
    })
    if (page.items.some(m => m.family_id !== family_id) || page.pending_restorations?.some(a =>
      actor.role !== 'admin' || a.family_id !== family_id || !page.items.some(m => m.active && m.user_id === a.user_id)))
      throw new ApiError('response')
    members.push(...page.items.filter(m => m.active))
    approvals.push(...page.pending_restorations ?? [])
    cursor = page.next_cursor ?? undefined
    if (cursor && seen.has(cursor)) throw new ApiError('response')
    if (cursor) seen.add(cursor)
  } while (cursor)
  if (new Set(members.map(m => m.user_id)).size !== members.length ||
      new Set(approvals.map(a => a.authorization_id)).size !== approvals.length) throw new ApiError('response')
  return { members, approvals }
}

export async function changeConsent(api: ApiAdapter, me: Me, path: Scope, view: Review | undefined,
  people: Directory | undefined, change: Change, signal: AbortSignal) {
  const actor = ownMembership(me, path.family_id)
  if (api.mode !== 'real' || !actor || (me.active_demo && Date.parse(me.active_demo.expires_at) <= Date.now()))
    throw new ApiError('permission')
  const current = (a: PendingRestoration) => a.family_id === path.family_id && a.profile_id === path.profile_id &&
    Date.parse(a.expires_at) > Date.now()
  if (change.kind === 'apply') {
    const pending = people?.approvals.find(a => a.authorization_id === change.id && current(a))
    if (!pending || !people?.members.some(m => m.active && m.family_id === path.family_id && m.user_id === pending.user_id) || actor.role !== 'admin' || actor.user_id === pending.user_id ||
        view?.management?.pending_restorations.some(a => a.authorization_id === change.id))
      throw new ApiError('permission')
    const { family_id, user_id } = pending
    await api.request('updateMembership', {
      signal, path: { family_id, user_id }, body: { apply_restoration: { authorization_id: change.id } },
      validate: (v): v is Membership => {
        const result = memberRecord.safeParse(v)
        return result.success && result.data.active && result.data.family_id === family_id && result.data.user_id === user_id
      },
    })
    return
  }
  authorize(me, path)
  const manager = view?.management
  if (!manager || view?.family !== path.family_id || view.subject !== actor.user_id || manager.profile_id !== path.profile_id) throw new ApiError('permission')
  const patch = (body: ConsentUpdate | RestorationAuthorizationPatch) =>
    api.request('updateProfile', { signal, path, body })
  if (change.kind === 'status' && transitions[manager.consent_status].includes(change.value))
    return patch({ consent_status: change.value })
  if (change.kind === 'withdraw' && manager.pending_restorations.some(a => a.authorization_id === change.id && current(a)))
    return patch({ restoration_authorization: { authorization_id: change.id, withdraw: true } })
  if (change.kind === 'restrict' || change.kind === 'approve') {
    const target = people?.members.find(m => m.family_id === path.family_id && m.active && m.user_id === change.user)
    const existing = manager.sharing_limits.find(r => r.user_id === change.user)
    if (change.kind === 'restrict' && (target || existing)) {
      const sharing_limits = manager.sharing_limits.filter(r => r.user_id !== change.user)
      return patch({ sharing_limits: [...sharing_limits, { user_id: change.user, permissions: [] }] })
    }
    if (change.kind === 'approve' && target && manager.consent_status === 'granted' && change.rights.length &&
        rights.safeParse(change.rights).success && change.rights.every(p => !denied[target.role].has(p)))
      return patch({ restoration_authorization: { user_id: change.user, permissions: change.rights } })
  }
  throw new ApiError('permission')
}
