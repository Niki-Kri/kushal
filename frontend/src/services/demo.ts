import { z } from 'zod'
import type { DemoSession, Me, Scenario, SimulationResult } from '../types/api'
import { validateMeForSubject } from '../utils/validateMe'
import { ApiError, type ApiAdapter } from './api'
import { ownMembership } from './family'

export type Intent = { action: 'create' } | { action: 'reset' } | { action: 'simulate'; scenario: Scenario }
export type Attempt = { intent: Intent; key: string }

const subject = z.string().regex(/\S/)
const session = z.strictObject({
  session_id: z.guid(), family_id: z.guid(), owner_user_id: subject,
  revision: z.int().positive(), expires_at: z.iso.datetime(),
  permitted_participants: z.array(subject), can_simulate: z.boolean(), can_reset: z.boolean(),
})
const simulation = z.strictObject({
  session_id: z.guid(), revision: z.int().positive(), scenario: z.string(),
  evidence: z.array(z.strictObject({
    type: z.enum(['task', 'observation', 'routine', 'alert', 'environment']), id: z.guid(),
  })),
})

export function available(me: Me, action: Intent['action'], now: number) {
  const d = me.active_demo
  if (action === 'create') return !d
  if (!d || Date.parse(d.expires_at) <= now || !ownMembership(me, d.family_id)) return false
  return action === 'simulate' ? d.can_simulate : d.can_reset && d.owner_user_id === me.user.user_id
}

function validSession(value: unknown, me: Me): value is DemoSession {
  const parsed = session.safeParse(value)
  if (!parsed.success) return false
  const next = parsed.data
  const old = me.active_demo
  if (next.owner_user_id !== me.user.user_id || !next.permitted_participants.includes(next.owner_user_id) ||
      next.permitted_participants.length !== 2 || new Set(next.permitted_participants).size !== 2 || Date.parse(next.expires_at) <= Date.now()) return false
  return !old || (old.session_id === next.session_id && old.family_id === next.family_id &&
    Date.parse(old.expires_at) === Date.parse(next.expires_at) && next.revision === old.revision + 1)
}

export async function runDemo(api: ApiAdapter, me: Me, { intent, key }: Attempt, signal: AbortSignal) {
  if (api.mode !== 'real' || !available(me, intent.action, Date.now())) throw new ApiError('permission')
  const headers = { 'Idempotency-Key': key }
  const validate = (v: unknown): v is DemoSession => validSession(v, me)
  if (intent.action === 'create') {
    await api.request('createDemoSession', { headers, signal, validate })
    return
  }
  const d = me.active_demo
  if (!d) throw new ApiError('permission')
  const path = { session_id: d.session_id }
  const expected_revision = d.revision
  if (intent.action === 'reset') {
    await api.request('resetDemoSession', { path, headers, signal, body: { expected_revision }, validate })
    return
  }
  const scenario = intent.scenario
  const result = await api.request('simulateScenario', {
    path, headers, signal, body: { scenario, expected_revision },
    validate: (v): v is SimulationResult => {
      const parsed = simulation.safeParse(v)
      return parsed.success && parsed.data.session_id === d.session_id &&
        parsed.data.scenario === scenario && parsed.data.revision === expected_revision
    },
  })
  // A reset in another browser may have overtaken the simulation response.
  const current = await api.request('getCurrentAccount', { signal, validate: validateMeForSubject(me.user.user_id) })
  const latest = current.active_demo
  if (!latest || latest.session_id !== d.session_id || latest.family_id !== d.family_id ||
      latest.revision !== d.revision || latest.owner_user_id !== d.owner_user_id ||
      latest.can_reset !== d.can_reset || latest.can_simulate !== d.can_simulate ||
      Date.parse(latest.expires_at) !== Date.parse(d.expires_at) ||
      JSON.stringify(ownMembership(current, d.family_id)) !== JSON.stringify(ownMembership(me, d.family_id))) {
    throw new ApiError('revision')
  }
  // References carry no profile ID. Never infer a profile or expose raw IDs here.
  return { scenario, hasEvidence: result.evidence.length > 0 }
}
