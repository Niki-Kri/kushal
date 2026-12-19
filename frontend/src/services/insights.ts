import { z } from 'zod'
import type {
  CareProfile, EvidenceReference, Insight, Insights, Me, Observation, ObservationPage, Permission,
} from '../types/api'
import { ApiError, type ApiAdapter } from './api'
import { profile } from './dashboard'
import { allowed, profileScope } from './profileCare'

const requiredRead: Record<EvidenceReference['type'], Permission> = {
  observation: 'observation.read', task: 'task.read', environment: 'environment.read',
  routine: 'routine.read', alert: 'alert.read',
}

const schema = z.strictObject({
  metric: z.enum(['activity_steps', 'sleep_minutes']),
  unit: z.enum(['steps', 'minutes']),
  observed_value: z.number().nonnegative().nullable(),
  baseline: z.number().nonnegative().nullable(),
  comparison_period: z.strictObject({ start: z.iso.datetime(), end: z.iso.datetime() }),
  valid_prior_records: z.int().min(0).max(14),
  missing_data: z.boolean(),
  status: z.enum(['comparable', 'insufficient_history', 'unconfirmed']),
  flags: z.array(z.string().regex(/\S/)),
  evidence: z.array(z.strictObject({
    type: z.enum(['observation', 'task', 'environment', 'alert', 'routine']), id: z.guid(),
  })),
}).refine(item => {
  const { start, end } = item.comparison_period
  if (Date.parse(start) >= Date.parse(end) || Date.parse(end) > Date.now()) return false
  if ((item.metric === 'activity_steps') !== (item.unit === 'steps')) return false
  if (item.status === 'unconfirmed') {
    return item.missing_data && item.observed_value === null && item.baseline === null
  }
  if (item.missing_data || item.observed_value === null) return false
  return item.status === 'comparable'
    ? item.valid_prior_records >= 7 && item.baseline !== null
    : item.valid_prior_records < 7 && item.baseline === null
})
const response = z.strictObject({ items: z.array(schema) })

export function canReadInsights(me: Me, person: CareProfile, item?: Insight) {
  const scope = profileScope(me, person.profile_id, person.profile_type)
  if (!scope || !allowed(scope, person, 'profile.read') || !allowed(scope, person, 'insight.read') ||
      !allowed(scope, person, 'observation.read')) return false
  if (!item) return true
  return (item.metric !== 'activity_steps' || person.profile_type === 'elderly') &&
    item.evidence.every(ref => allowed(scope, person, requiredRead[ref.type]))
}

type Path = Pick<CareProfile, 'family_id' | 'profile_id'>
const sameProfile = (path: Path, row: Path) =>
  path.family_id === row.family_id && path.profile_id === row.profile_id

const point = z.object({
  family_id: z.guid(), profile_id: z.guid(), observation_id: z.guid(),
  observation_type: z.enum(['activity_steps', 'sleep_minutes']),
  unit: z.enum(['steps', 'minutes']), value: z.int().nonnegative(),
  source: z.enum(['manual', 'sensor', 'simulated']),
  occurred_at: z.iso.datetime(), created_at: z.iso.datetime(), recorded_by: z.string().regex(/\S/),
})

export type Series = {
  item: Insight
  points: Pick<Observation, 'observation_id' | 'occurred_at' | 'source' | 'value'>[]
}
export type ProfileInsights = { person: CareProfile; series: Series[] }

// Only project explicitly cited measurements. Never fill gaps or compute a new baseline.
export function evidenceSeries(person: CareProfile, item: Insight, rows: Observation[]): Series {
  const ids = new Set(item.evidence.filter(e => e.type === 'observation').map(e => e.id))
  const points: Series['points'] = []
  for (const row of rows) {
    if (sameProfile(person, row) && row.observation_type === item.metric && row.unit === item.unit &&
        Date.parse(row.occurred_at) < Date.parse(item.comparison_period.end) && ids.delete(row.observation_id)) {
      const { observation_id, occurred_at, value, source } = row
      points.push({ observation_id, occurred_at, value, source })
    }
  }
  points.sort((a, b) => Date.parse(a.occurred_at) - Date.parse(b.occurred_at))
  return { item, points }
}

export async function readInsights(api: ApiAdapter, me: Me, path: Path, signal: AbortSignal): Promise<ProfileInsights> {
  const member = me.memberships.find(m => m.active && m.user_id === me.user.user_id && m.family_id === path.family_id)
  const grant = member?.profile_grants.find(g => g.profile_id === path.profile_id)
  if (!grant?.permissions.includes('profile.read') || !grant.permissions.includes('insight.read') ||
    !grant.permissions.includes('observation.read')) throw new ApiError('permission')
  const result = await api.request('getProfile', {
    signal, path, validate: (value): value is CareProfile => {
      const parsed = profile.safeParse(value)
      return parsed.success && sameProfile(path, parsed.data) && canReadInsights(me, parsed.data)
    },
  })
  const person = profile.parse(result)
  const data = await api.request('getInsights', {
    signal, path, validate: (value): value is Insights => {
      const parsed = response.safeParse(value)
      return parsed.success && parsed.data.items.every(item =>
        item.metric !== 'activity_steps' || person.profile_type === 'elderly')
    },
  })
  const series = await Promise.all(data.items.map(async item => {
    if (!canReadInsights(me, person, item)) throw new ApiError('permission')
    if (!item.evidence.some(ref => ref.type === 'observation')) return { item, points: [] }
    const end = item.comparison_period.end
    const page = z.object({
      next_cursor: z.string().nullable(),
      items: z.array(point.refine(row => sameProfile(path, row) && row.observation_type === item.metric &&
        row.unit === item.unit && Date.parse(row.occurred_at) < Date.parse(end) &&
        (row.source !== 'simulated' || (me.active_demo?.family_id === path.family_id &&
          Date.parse(me.active_demo.expires_at) > Date.now())))),
    })
    // Bound the history read. Unresolved citations remain explicitly labelled.
    const records = await api.request('listObservations', {
      path, signal, query: { observation_type: item.metric, end_at: end, limit: 100 },
      validate: (value): value is ObservationPage => page.safeParse(value).success,
    })
    return evidenceSeries(person, item, records.items)
  }))
  return { person, series }
}
