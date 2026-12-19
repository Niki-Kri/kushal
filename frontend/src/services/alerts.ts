import { z } from 'zod'
import type { AlertAction, AlertDetail, AlertStatus, AlertSummary, AlertSummaryPage,
  CareProfile, Membership, Permission, QueryParams } from '../types/api'
import { ApiError, type ApiAdapter } from './api'
import { alert } from './dashboard'
import { hasAccess } from './family'

export const labels: Record<AlertStatus, string> = {
  new: 'New', acknowledged: 'Acknowledged · open', assigned: 'Assigned · open',
  resolved: 'Resolved', dismissed: 'Dismissed',
}
const result = { acknowledge: 'acknowledged', assign: 'assigned', resolve: 'resolved', dismiss: 'dismissed' } as const
const required: Record<AlertSummary['reasons'][number]['evidence'][number]['type'], Permission> = {
  task: 'task.read', environment: 'environment.read', observation: 'observation.read',
  routine: 'routine.read', alert: 'alert.read',
}
const text = z.string().regex(/\S/)
type Row = z.infer<typeof alert>
function consistent(a: Row) {
  if (a.assignee_redacted && a.assigned_user_id !== null) return false
  const assigned = a.assignee_redacted || a.assigned_user_id !== null
  return a.status === 'dismissed' || assigned === (a.status === 'assigned' || a.status === 'resolved')
}
const summary = alert.strict().refine(consistent)
const page = z.strictObject({ items: z.array(summary), next_cursor: text.nullable(), actionable_count: z.int().nonnegative() })
const detail = alert.strict().extend({
  history: z.array(z.strictObject({
    action: z.enum(['acknowledge', 'assign', 'resolve', 'dismiss']), actor_id: text.nullable(),
    actor_redacted: z.boolean(), performed_at: alert.shape.created_at, note: text.optional(),
    assigned_user_id: text.nullable().optional(), assignee_redacted: z.boolean(), resulting_status: alert.shape.status,
  })),
})

export function visible(actor: Membership, p: CareProfile, a: Row) {
  return a.family_id === p.family_id && a.profile_id === p.profile_id && hasAccess(actor, p, 'alert.read') &&
    a.reasons.every(r => r.evidence.every(e => hasAccess(actor, p, required[e.type])))
}

// permitted_context describes the caller only. The server rechecks each target at commit.
export function eligible(m: Membership, p: CareProfile) {
  const grant = m.profile_grants.find(g => g.profile_id === p.profile_id)
  return m.active && m.role !== 'admin' && m.family_id === p.family_id && p.consent_status === 'granted' &&
    (m.role !== 'self' || p.linked_user_id === m.user_id) && !!grant?.permissions.includes('profile.read') &&
    grant.permissions.includes('alert.read') && grant.permissions.includes('alert.resolve')
}

export function permitted(actor: Membership, p: CareProfile, a: AlertSummary, action: AlertAction['action']) {
  if (actor.role === 'admin' || !visible(actor, p, a) || !hasAccess(actor, p, `alert.${action}`)) return false
  switch (action) {
    case 'acknowledge': return a.status === 'new'
    case 'assign': return a.status === 'acknowledged'
    case 'resolve': return a.status === 'assigned' && !a.assignee_redacted && actor.user_id === a.assigned_user_id
    case 'dismiss': return a.status !== 'resolved' && a.status !== 'dismissed'
  }
}

export type Filters = NonNullable<QueryParams<'listAlerts'>>
export function matches(a: Row, q: Filters) {
  return (!q.profile_id || q.profile_id === a.profile_id) && (!q.status || q.status === a.status) &&
    (!q.start_at || Date.parse(a.created_at) >= Date.parse(q.start_at)) &&
    (!q.end_at || Date.parse(a.created_at) < Date.parse(q.end_at))
}

export function listAlerts(api: ApiAdapter, actor: Membership, profiles: CareProfile[], query: Filters, signal: AbortSignal) {
  if (!profiles.some(p => (!query.profile_id || query.profile_id === p.profile_id) && hasAccess(actor, p, 'alert.read')))
    throw new ApiError('permission')
  return api.request('listAlerts', {
    path: { family_id: actor.family_id }, query, signal,
    validate: (v): v is AlertSummaryPage => {
      const data = page.safeParse(v)
      return data.success && data.data.items.every(a => matches(a, query) && profiles.some(p => visible(actor, p, a)))
    },
  })
}

export function validDetail(v: unknown, actor: Membership, p: CareProfile, a: Pick<AlertSummary, 'alert_id' | 'version' | 'status'>): v is AlertDetail {
  const parsed = detail.safeParse(v)
  if (!parsed.success) return false
  const d = parsed.data
  if (!consistent(d) ||
      d.alert_id !== a.alert_id || d.version !== a.version || d.status !== a.status || !visible(actor, p, d)) return false
  let state: AlertStatus = 'new'
  let assigned = false
  for (const h of d.history) {
    if (h.actor_redacted !== (h.actor_id === null) || h.resulting_status !== result[h.action] ||
        state === 'resolved' || state === 'dismissed') return false
    if (h.action === 'assign') {
      if (state !== 'acknowledged' || h.assignee_redacted !== d.assignee_redacted ||
          h.assigned_user_id !== d.assigned_user_id || (!h.assignee_redacted && !h.assigned_user_id)) return false
      assigned = true
    } else if (h.assignee_redacted || h.assigned_user_id) return false
    if (h.action === 'acknowledge' && state !== 'new') return false
    if (h.action === 'resolve' && (state !== 'assigned' || h.actor_id !== d.assigned_user_id || !h.note)) return false
    if (h.action === 'dismiss' && !h.note) return false
    state = h.resulting_status
  }
  return state === d.status && assigned === (d.assignee_redacted || d.assigned_user_id !== null)
}

export async function applyAction(api: ApiAdapter, actor: Membership, p: CareProfile, a: AlertDetail,
  targets: string[], body: AlertAction) {
  if (api.mode !== 'real' || !permitted(actor, p, a, body.action) || body.expected_version !== a.version ||
      (body.action === 'assign' && !targets.includes(body.assigned_user_id)) ||
      ((body.action === 'resolve' || body.action === 'dismiss') && !body.note.trim())) throw new ApiError('permission')
  await api.request('applyAlertAction', {
    path: { family_id: actor.family_id, alert_id: a.alert_id }, body,
    validate: (v): v is AlertDetail => validDetail(v, actor, p, {
      alert_id: a.alert_id, status: result[body.action], version: a.version + 1,
    }) && (body.action !== 'assign' || v.assignee_redacted || v.assigned_user_id === body.assigned_user_id),
  })
}
