import type * as Api from '../types/api'
import { ApiError, type ApiRequest, type ApiAdapter } from './api'

// Fictional local snapshot at 2026-12-18T12:13Z. IDs follow the YAML examples
// for readability only. They are not credentials or deployed backend identifiers.
const id = (n: number) => `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const family_id = id(1)
const sunita = { family_id, profile_id: id(2) }
const aarav = { family_id, profile_id: id(12) }
const timezone = 'Asia/Kolkata'
const started = '2026-12-18T12:00:00Z'
const caregiver = 'fictional-meera'
const owner = 'fictional-rahul'

const families = {
  items: [{ family_id, name: 'Fictional winter household', owner_user_id: owner, timezone }],
  next_cursor: null,
} satisfies Api.FamilyPage

const demo = {
  family_id, session_id: id(3), owner_user_id: owner, revision: 1,
  expires_at: '2026-12-19T12:00:00Z', can_simulate: true,
} satisfies Omit<Api.DemoSummary, 'can_reset'>

const profiles = [
  { ...sunita, display_name: 'Sunita', profile_type: 'elderly' },
  { ...aarav, display_name: 'Aarav', profile_type: 'baby' },
] satisfies Pick<Api.CareProfile, 'family_id' | 'profile_id' | 'display_name' | 'profile_type'>[]

const shared = [
  'profile.read', 'observation.read', 'task.read', 'environment.read',
  'timeline.read', 'insight.read', 'alert.read', 'assistant.use',
] satisfies Api.Permission[]

// On the wire these are separate /me and profile responses. No consent-manager view.
function account(user_id: string, display_name: string, role: Api.Role,
  permissions: Api.Permission[], can_reset: boolean) {
  const active_demo = { ...demo, can_reset }
  return {
    me: {
      user: { user_id, display_name, preferred_language: 'en', created_at: started },
      memberships: [{
        family_id, user_id, role, active: true, joined_at: started,
        profile_grants: profiles.map(({ profile_id }) => ({ profile_id, permissions })),
      }],
      active_demo,
    } satisfies Api.Me,
    profiles: {
      items: profiles.map(profile => ({
        ...profile, timezone, consent_status: 'granted', linked_user_id: null,
        permitted_context: permissions,
      })),
      next_cursor: null,
    } satisfies Api.CareProfilePage,
  }
}

const routine_summary = { title: 'Daily check-in', routine_type: 'check_in' } satisfies Api.RoutineSummary
const routine = {
  ...sunita, ...routine_summary, routine_id: id(7), local_time: '17:31',
  timezone, weekdays: [1, 2, 3, 4, 5, 6, 7], grace_minutes: 10,
  assigned_user_id: caregiver, active: true,
} satisfies Api.Routine

const task = {
  ...sunita, task_id: id(6), routine_id: routine.routine_id, routine_summary,
  due_at: '2026-12-18T12:01:00Z', status: 'unconfirmed', version: 2,
  completed_at: null, completed_by: null, completion_actor_redacted: false,
  assigned_user_id: caregiver, assignee_redacted: false, can_skip: false,
  history: [{
    action: 'unconfirmed', performed_at: '2026-12-18T12:11:00Z',
    actor_id: null, actor_redacted: false, resulting_status: 'unconfirmed',
  }],
} satisfies Omit<Api.TaskOccurrence, 'can_complete'>

// Historical totals are fictional seed records, not submissions to the API.
const activity = [800, 2000, 2100, 1900, 2200, 1800, 2050, 1950].map((value, i) => ({
  ...sunita, observation_id: i === 0 ? id(4) : id(20 + i),
  observation_type: 'activity_steps', value, unit: 'steps', source: 'manual',
  occurred_at: `2026-12-${18 - i}T12:05:00Z`,
  created_at: `2026-12-${18 - i}T12:06:00Z`, recorded_by: caregiver,
} satisfies Api.Observation))

const babyRecord = { ...aarav, recorded_by: caregiver, source: 'manual' } as const
const babyObservations = {
  items: [
    { ...babyRecord, observation_id: id(13), observation_type: 'feeding_event',
      value: true, unit: null, occurred_at: '2026-12-18T12:02:00Z', created_at: '2026-12-18T12:03:00Z' },
    { ...babyRecord, observation_id: id(14), observation_type: 'sleep_minutes',
      value: 60, unit: 'minutes', occurred_at: '2026-12-18T09:59:00Z', created_at: '2026-12-18T12:01:00Z' },
  ], next_cursor: null,
} satisfies Api.ObservationPage

// A simulated backend reading, never a manual EnvironmentCreate payload.
const reading = {
  ...sunita, reading_id: id(5), source: 'simulated', location_scope: 'indoor',
  temp_c: 13, observed_at: '2026-12-18T12:07:00Z', freshness: 'available',
} satisfies Api.EnvironmentReading

const evidence = activity.map(item => ({
  type: 'observation', id: item.observation_id,
} satisfies Api.EvidenceReference))
const taskRef = { type: 'task', id: task.task_id } satisfies Api.EvidenceReference
const insights = {
  items: [{
    metric: 'activity_steps', observed_value: 800, baseline: 2000, unit: 'steps',
    comparison_period: { start: '2026-12-18T11:06:00Z', end: '2026-12-18T12:06:00Z' },
    valid_prior_records: 7, evidence, missing_data: false, status: 'comparable',
    flags: ['LOW_RECORDED_ACTIVITY'],
  }],
} satisfies Api.Insights

const opened = '2026-12-18T12:12:00Z'
const alert = {
  ...sunita, alert_id: id(8), type: 'context_follow_up', priority: 'follow_up', status: 'new',
  reasons: [
    { code: 'LOW_RECORDED_ACTIVITY', message: 'Recorded steps were below the comparable baseline.', evidence },
    { code: 'CHECK_IN_NOT_RECORDED', message: 'No confirmation was recorded by the end of the grace period.', evidence: [taskRef] },
    { code: 'INDOOR_CONTEXT', message: 'A simulated indoor reading crossed the demo threshold.',
      evidence: [{ type: 'environment', id: reading.reading_id }] },
  ],
  suggested_action: 'Check in with Sunita or her caregiver.',
  assigned_user_id: null, assignee_redacted: false, created_at: opened, updated_at: opened, version: 1,
} satisfies Api.AlertSummary

const timeline = {
  items: [
    { ...sunita, event_id: id(9), event_type: 'alert_created', reference_type: 'alert',
      referenced_id: alert.alert_id, actor_id: null, created_at: opened, summary: 'Follow-up requested.' },
    { ...sunita, event_id: id(10), event_type: 'task_unconfirmed', reference_type: 'task',
      referenced_id: task.task_id, actor_id: null, created_at: task.history[0].performed_at,
      summary: 'Check-in confirmation pending.' },
    { ...sunita, event_id: id(11), event_type: 'environment_recorded', reference_type: 'environment',
      referenced_id: reading.reading_id, actor_id: null, created_at: reading.observed_at,
      summary: 'Simulated indoor reading recorded.' },
    { ...sunita, event_id: id(15), event_type: 'observation_recorded', reference_type: 'observation',
      referenced_id: activity[0].observation_id, actor_id: caregiver, created_at: activity[0].created_at,
      summary: 'Activity recorded.' },
  ], next_cursor: null,
} satisfies Api.TimelineEventPage

// Shared authorized responses only. Keys group fixtures locally, not on the wire.
const common = {
  families, timeline,
  observations: {
    [sunita.profile_id]: { items: activity, next_cursor: null } satisfies Api.ObservationPage,
    [aarav.profile_id]: babyObservations,
  },
  sunitaReadings: { items: [reading], next_cursor: null } satisfies Api.EnvironmentReadingPage,
  sunitaInsights: insights,
  alertDetail: { ...alert, history: [] } satisfies Api.AlertDetail,
  assistant: {
    status: 'answered', source: 'local_fallback', references: [taskRef],
    answer: 'Sunita’s check-in is unconfirmed.',
    limitations: ['Fictional demo summary. An absent confirmation does not establish missed care.'],
  } satisfies Api.AssistantResponse,
  insufficientHistory: {
    status: 'insufficient_information', answer: null, source: null, references: [],
    limitations: ['Fictional demo. There are too few sleep records to compare trends.'],
  } satisfies Api.AssistantResponse,
}

export const fictionalFixtures = {
  rahul: {
    ...common,
    ...account(owner, 'Rahul', 'remote_member', [...shared, 'alert.acknowledge', 'alert.assign'], true),
    session: { ...demo, can_reset: true, permitted_participants: [owner, caregiver] } satisfies Api.DemoSession,
    tasks: { items: [{ ...task, can_complete: false }], next_cursor: null } satisfies Api.TaskOccurrencePage,
    alerts: { items: [alert], next_cursor: null, actionable_count: 1 } satisfies Api.AlertSummaryPage,
  },
  meera: {
    ...common,
    ...account(caregiver, 'Meera', 'caregiver', [
      ...shared, 'routine.read', 'task.complete', 'observation.create', 'environment.create', 'alert.resolve',
    ], false),
    sunitaRoutines: { items: [routine], next_cursor: null } satisfies Api.RoutinePage,
    tasks: { items: [{ ...task, can_complete: true }], next_cursor: null } satisfies Api.TaskOccurrencePage,
    // Resolution requires assignment. This new alert is still unassigned.
    alerts: { items: [alert], next_cursor: null, actionable_count: 0 } satisfies Api.AlertSummaryPage,
  },
}

// Fixed authorized projections, not an authentication or authorization service.
type Snapshot = (typeof fictionalFixtures)[keyof typeof fictionalFixtures]

function readSnapshot(view: Snapshot, operation: Api.OperationId, path: Record<string, string>,
  query: Record<string, unknown>): unknown {
  const membership = view.me.memberships[0]
  const grant = membership.profile_grants.find(item => item.profile_id === path.profile_id)
  const allowed = (permission: Api.Permission, profileId: string) =>
    membership.profile_grants.some(item =>
      item.profile_id === profileId && item.permissions.includes(permission))

  if (!membership.active || membership.user_id !== view.me.user.user_id) throw new ApiError('permission', 403)
  if (operation !== 'getCurrentAccount' && operation !== 'listFamilies'
    && path.family_id !== membership.family_id) throw new ApiError('missing', 404)

  if (typeof query.profile_id === 'string' &&
    !membership.profile_grants.some(item => item.profile_id === query.profile_id)) {
    throw new ApiError('missing', 404)
  }

  // Unsupported pagination and filters must never return the unfiltered dataset.
  const filters = Object.keys(query).filter(key => query[key] !== undefined)
  if (filters.length && !(
    filters.length === 1 && (
      (operation === 'listTasks' && filters[0] === 'date') ||
      (operation === 'listTimeline' && filters[0] === 'profile_id')
    )
  )) throw new ApiError('unsupported')

  switch (operation) {
    case 'getCurrentAccount': return view.me
    case 'listFamilies': return view.families
    case 'listProfiles':
      if (!view.profiles.items.every(p => allowed('profile.read', p.profile_id))) break
      return view.profiles
    case 'getProfile': {
      const profile = view.profiles.items.find(p => p.profile_id === path.profile_id)
      if (!profile || !grant?.permissions.includes('profile.read')) throw new ApiError('missing', 404)
      return profile
    }
    case 'listTasks':
      if (query.date !== '2026-12-18') throw new ApiError('unsupported')
      if (!view.tasks.items.every(t => allowed('task.read', t.profile_id))) break
      return view.tasks
    case 'listObservations':
      if (!grant?.permissions.includes('observation.read')) throw new ApiError('missing', 404)
      if (!Object.hasOwn(view.observations, path.profile_id)) throw new ApiError('unsupported')
      return view.observations[path.profile_id]
    case 'listTimeline':
      if (query.profile_id !== sunita.profile_id) throw new ApiError('unsupported')
      if (!allowed('timeline.read', sunita.profile_id)) break
      return view.timeline
    case 'listAlerts':
      if (!view.alerts.items.every(item => allowed('alert.read', item.profile_id))) break
      return view.alerts
    case 'getAlert':
      if (path.alert_id !== view.alertDetail.alert_id ||
        !allowed('alert.read', view.alertDetail.profile_id)) throw new ApiError('missing', 404)
      return view.alertDetail
    default: throw new ApiError('unsupported')
  }
  throw new ApiError('permission', 403)
}

const snapshotReads = new Set<Api.OperationId>([
  'getCurrentAccount', 'listFamilies', 'listProfiles', 'getProfile', 'listTasks',
  'listObservations', 'listTimeline', 'listAlerts', 'getAlert',
])

export function createMockApi(account: keyof typeof fictionalFixtures, signal?: AbortSignal) {
  if (!import.meta.env.DEV || import.meta.env.PROD || import.meta.env.VITE_USE_MOCKS !== 'true') {
    throw new ApiError('mode')
  }
  if (!Object.hasOwn(fictionalFixtures, account)) throw new ApiError('authentication')
  const view = fictionalFixtures[account]
  const request: ApiAdapter['request'] = async <K extends Api.OperationId>(
    operation: K, options: ApiRequest<NoInfer<K>>,
  ): Promise<Api.SuccessBody<K>> => {
    if (signal?.aborted || options.signal?.aborted) throw new ApiError('cancelled')
    if (!snapshotReads.has(operation)) throw new ApiError('unsupported')
    if (options.body !== undefined || options.headers !== undefined) throw new ApiError('request')
    const data = structuredClone(readSnapshot(view, operation, options.path ?? {}, options.query ?? {}))
    try {
      if (options.validate?.(data)) return data
    } catch {
      // Match the HTTP transport: never expose validation internals.
    }
    throw new ApiError('response', 200)
  }
  return { request }
}
