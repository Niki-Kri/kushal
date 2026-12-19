import { z } from 'zod'
import { ApiError, type ApiAdapter } from './api'
import { alert, profile, weather } from './dashboard'
import { allowed, profileScope } from './profileCare'
import type {
  AlertSummaryPage, CareProfile, EnvironmentCreate, EnvironmentReading, EnvironmentReadingPage,
  Me, Permission, WeatherResult,
} from '../types/api'

type Path = Pick<CareProfile, 'family_id' | 'profile_id'>
const matches = (path: Path, row: Path) =>
  path.family_id === row.family_id && path.profile_id === row.profile_id
const indoor = z.strictObject({
  family_id: z.guid(), profile_id: z.guid(), reading_id: z.guid(),
  source: z.enum(['manual', 'simulated']), location_scope: z.literal('indoor'),
  temp_c: z.number(), humidity_pct: z.number().min(0).max(100).optional(),
  observed_at: z.iso.datetime(), freshness: z.enum(['available', 'stale']),
})
const cursor = z.string().min(1).nullable()

export type Conditions = {
  person: CareProfile
  indoor: EnvironmentReadingPage | null
  outdoor: WeatherResult | null
  alerts?: AlertSummaryPage | null
}

export function environmentAccess(me: Me, person: CareProfile, permission: Permission = 'environment.read') {
  const scope = profileScope(me, person.profile_id, person.profile_type)
  return !!scope && allowed(scope, person, 'profile.read') && allowed(scope, person, 'environment.read') &&
    allowed(scope, person, permission) && (permission !== 'environment.create' ||
      ['parent', 'self', 'caregiver'].includes(scope.member.role))
}

function currentDemo(me: Me, path: Path) {
  const demo = me.active_demo
  return demo?.family_id === path.family_id && Date.parse(demo.expires_at) > Date.now()
}

async function optionalRead<T>(request: Promise<T>) {
  try {
    return await request
  } catch (error) {
    if (error instanceof ApiError && ['network', 'unavailable', 'limited', 'unsupported'].includes(error.kind)) return null
    throw error
  }
}

export async function readConditions(api: ApiAdapter, me: Me, path: Path, signal: AbortSignal): Promise<Conditions> {
  const grant = me.memberships.find(m => m.active && m.user_id === me.user.user_id && m.family_id === path.family_id)
    ?.profile_grants.find(g => g.profile_id === path.profile_id)
  if (!grant?.permissions.includes('profile.read') || !grant.permissions.includes('environment.read')) {
    throw new ApiError('permission')
  }
  const response = await api.request('getProfile', {
    path, signal, validate: (v): v is CareProfile => {
      const result = profile.safeParse(v)
      return result.success && matches(path, result.data) && environmentAccess(me, result.data)
    },
  })
  const person = profile.parse(response)
  const valid = (reading: EnvironmentReading) => matches(path, reading) &&
    (reading.source !== 'simulated' || currentDemo(me, path))
  const [inside, outside, alerts] = await Promise.all([
    optionalRead(api.request('listReadings', {
      path, signal, query: { location_scope: 'indoor', limit: 5 },
      validate: (v): v is EnvironmentReadingPage => z.object({
        next_cursor: cursor, items: z.array(indoor.refine(valid)),
      }).safeParse(v).success,
    })),
    optionalRead(api.request('getWeather', {
      path, signal, validate: (v): v is WeatherResult => {
        const result = weather.safeParse(v)
        if (!result.success) return false
        const { availability, reading } = result.data
        return reading ? valid(reading) && reading.freshness === availability : availability === 'unavailable'
      },
    })),
    environmentAccess(me, person, 'alert.read') ? optionalRead(api.request('listAlerts', {
      signal, path: { family_id: path.family_id }, query: { profile_id: path.profile_id },
      validate: (v): v is AlertSummaryPage => z.object({
        items: z.array(alert.refine(a => matches(path, a))), next_cursor: cursor,
        actionable_count: z.int().nonnegative(),
      }).safeParse(v).success,
    })) : undefined,
  ])
  return { person, indoor: inside, outdoor: outside, alerts }
}

// Use the server's explanation only for an open alert linked to this exact reading.
export function relatedReasons(alerts: AlertSummaryPage | null | undefined, reading: EnvironmentReading) {
  return alerts?.items.flatMap(a => matches(reading, a) && ['new', 'acknowledged', 'assigned'].includes(a.status)
    ? a.reasons.filter(reason => reason.evidence.some(e => e.type === 'environment' && e.id === reading.reading_id))
      .map(reason => ({ priority: a.priority, message: reason.message }))
    : []) ?? []
}

export type Measurement = Pick<EnvironmentCreate, 'temp_c' | 'humidity_pct'>

export async function recordIndoor(api: ApiAdapter, me: Me, person: CareProfile, values: Measurement) {
  if (!environmentAccess(me, person, 'environment.create') ||
    (me.active_demo?.family_id === person.family_id && !currentDemo(me, person))) throw new ApiError('permission')
  const { temp_c, humidity_pct } = values
  if (!Number.isFinite(temp_c) || (humidity_pct !== undefined &&
    (!Number.isFinite(humidity_pct) || humidity_pct < 0 || humidity_pct > 100))) throw new ApiError('request')
  const body: EnvironmentCreate = {
    location_scope: 'indoor', source: 'manual', observed_at: new Date().toISOString(), temp_c,
    ...(humidity_pct === undefined ? {} : { humidity_pct }),
  }
  await api.request('createReading', {
    path: { family_id: person.family_id, profile_id: person.profile_id }, body,
    validate: (v): v is EnvironmentReading => {
      const r = indoor.safeParse(v)
      return r.success && matches(person, r.data) && r.data.source === 'manual' &&
        r.data.temp_c === temp_c && r.data.humidity_pct === humidity_pct &&
        Date.parse(r.data.observed_at) === Date.parse(body.observed_at)
    },
  })
}
