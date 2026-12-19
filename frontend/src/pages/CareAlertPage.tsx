import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { BellRing, Eye } from 'lucide-react'
import { AppLayout } from '../components/layout/AppLayout'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Input } from '../components/common/Input'
import { Skeleton } from '../components/common/Skeleton'
import type { AuthState } from '../contexts/AuthContext'
import type { AlertAction, AlertDetail, AlertStatus, AlertSummaryPage, CareProfile, Family, Me, Membership } from '../types/api'
import { ApiError } from '../services/api'
import { hasAccess, listFamilies, listMembers, listProfiles, ownMembership } from '../services/family'
import { applyAction, eligible, labels, listAlerts, permitted, validDetail, visible, type Filters } from '../services/alerts'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>
type Selection = { family?: string; filters: Filters; expanded?: string }
const policy = { gcTime: 0, staleTime: 0, refetchOnWindowFocus: true, retry: false }
const select = 'mt-2 block w-full min-h-12 rounded-control border border-muted/40 bg-surface px-3 font-normal'
const stamp = (value: string, timeZone: string) => new Date(value).toLocaleString(undefined, { timeZone, dateStyle: 'medium', timeStyle: 'short' })

export default function CareAlertPage({ session, logout }: { session: Session; logout: () => void }) {
  const { api, me } = session
  const client = useQueryClient()
  const [selection, set] = useState<Selection>({ filters: {} })
  const { filters, expanded } = selection
  const [now, tick] = useState(Date.now)
  const expiry = me.active_demo ? Date.parse(me.active_demo.expires_at) : null
  const expired = expiry !== null && now >= expiry
  useEffect(() => {
    if (expiry === null || expired) return
    const timer = setTimeout(() => tick(Date.now()), Math.min(expiry - Date.now(), 2147483647))
    return () => clearTimeout(timer)
  }, [expiry, expired, now])
  const scope = { mode: api.mode, accountId: me.user.user_id, familyId: null, profileId: null, demo: me.active_demo }
  const families = useQuery({
    ...policy, queryKey: [...queryKeys.scope(scope), 'listFamilies'], enabled: !expired,
    queryFn: ({ signal }) => listFamilies(api, me, signal),
  })
  const groups = families.data?.filter(f => ownMembership(me, f.family_id)?.profile_grants
    .some(g => g.permissions.includes('alert.read'))) ?? []
  const family = selection.family ?? groups[0]?.family_id
  const actor = family && groups.some(f => f.family_id === family) ? ownMembership(me, family) : undefined
  const key = queryKeys.scope({ ...scope, familyId: family ?? null, profileId: filters.profile_id ?? null })
  const invalid = !!(filters.start_at && filters.end_at && filters.start_at >= filters.end_at)
  const data = useQuery({
    ...policy, queryKey: [...key, 'careAlert', filters, expanded],
    enabled: !!actor && !expired && !families.isError && !invalid,
    queryFn: async ({ signal }) => {
      if (!actor) throw new ApiError('permission')
      const profiles = (await listProfiles(api, actor, signal)).filter(p => hasAccess(actor, p, 'alert.read'))
      if (!profiles.length) return { profiles }
      const page = await listAlerts(api, actor, profiles, filters, signal)
      const item = page.items.find(a => a.alert_id === expanded)
      const person = profiles.find(p => p.profile_id === item?.profile_id)
      if (!item || !person) return { profiles, page }
      const detail = await api.request('getAlert', {
        path: { family_id: actor.family_id, alert_id: item.alert_id }, signal,
        validate: (v): v is AlertDetail => validDetail(v, actor, person, item),
      })
      const targets = permitted(actor, person, detail, 'assign')
        ? (await listMembers(api, actor, signal)).filter(m => eligible(m, person)).map(m => m.user_id) : []
      return { profiles, page, detail, targets }
    },
  })
  const lock = useRef(false)
  const mutation = useMutation({
    gcTime: 0, retry: false, networkMode: 'always',
    mutationFn: async (body: AlertAction) => {
      const d = data.data?.detail
      const p = data.data?.profiles.find(row => row.profile_id === d?.profile_id)
      if (!actor || !d || !p || (expiry && Date.now() >= expiry)) throw new ApiError('permission')
      await applyAction(api, actor, p, d, data.data?.targets ?? [], body)
    },
    onSettled: async () => {
      await client.invalidateQueries({ queryKey: key.slice(0, 4) })
      lock.current = false
    },
  })
  const failure = mutation.error ?? families.error ?? data.error
  const lost = expired || (selection.family && families.isSuccess && !actor) ||
    (failure instanceof ApiError && [401, 403, 404].includes(failure.status ?? 0))
  const error = lost ? 'Access could not be verified. Refresh your session.'
    : failure instanceof ApiError && failure.status === 409 ? 'This alert changed. Refresh and review it before acting.'
    : mutation.isError ? 'Change unconfirmed. Refresh before trying again.'
    : failure || families.isPaused || data.isPaused ? 'Alerts could not be loaded.' : undefined
  const loading = families.isFetching || data.isFetching || mutation.isPending
  const shown = !loading && !error && actor && !invalid ? data.data : undefined
  return <AlertsView me={me} logout={logout} groups={lost ? [] : groups} selection={selection}
    change={next => {
      if (lock.current) return
      if (next.family !== family && family) client.removeQueries({ queryKey: key.slice(0, 4) })
      mutation.reset()
      set(next)
    }} {...shown} loading={loading} error={error} saved={mutation.isSuccess}
    refresh={() => window.location.reload()} save={api.mode === 'real' ? body => {
      if (lock.current || !shown) return
      lock.current = true
      mutation.mutate(body, { onSuccess: () => set({ family, filters: { ...filters, cursor: undefined } }) })
    } : undefined} />
}

type Save = (body: AlertAction) => void
type Props = {
  me: Me; logout: () => void; groups: Family[]; selection: Selection; change: (next: Selection) => void
  profiles?: CareProfile[]; page?: AlertSummaryPage; detail?: AlertDetail; targets?: string[]
  error?: string; loading: boolean; saved?: boolean; refresh: () => void; save?: Save
}

export function AlertsView({ me, logout, groups, selection, change, profiles = [], page: results, detail,
  targets = [], error, loading, saved, refresh, save }: Props) {
  const { filters } = selection
  const family = selection.family ?? groups[0]?.family_id
  const actor = family ? ownMembership(me, family) : undefined
  const filter = (patch: Filters) => change({ family, filters: { ...filters, cursor: undefined, ...patch } })
  const invalid = !!(filters.start_at && filters.end_at && filters.start_at >= filters.end_at)
  const page = invalid ? undefined : results
  return <AppLayout title="CareAlert" me={me} profiles={profiles} onLogout={logout}>
    <div className="grid min-w-0 gap-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div><h2 className="font-serif text-4xl font-normal">CareAlert center</h2>
          <p className="mt-2 text-muted">Acknowledging an alert leaves it open for follow-up.</p></div>
        {page && <Card variant="soft" className="text-sm">
          <strong className="text-2xl text-brand">{page.actionable_count}</strong> open for your action
          <p>Across all dates and statuses</p>
        </Card>}
      </div>
      {error ? <Alert variant="warning" announcement="status" action={<Button onClick={refresh}>Refresh</Button>}>{error}</Alert> :
        <>
          <Card variant="outlined">
            <fieldset disabled={loading} className="grid min-w-0 gap-4 text-sm font-semibold sm:grid-cols-2 xl:grid-cols-4">
              <legend className="sr-only">Filter alerts</legend>
              {groups.length > 1 && <label>Family<select className={select} value={family}
                onChange={e => change({ family: e.target.value, filters: {} })}>
                {groups.map(g => <option key={g.family_id} value={g.family_id}>{g.name}</option>)}
              </select></label>}
              <label>Profile<select className={select} value={filters.profile_id ?? ''}
                onChange={e => filter({ profile_id: e.target.value || undefined })}>
                <option value="">All profiles</option>
                {profiles.map(p => <option key={p.profile_id} value={p.profile_id}>{p.display_name}</option>)}
              </select></label>
              <label>Status<select className={select} value={filters.status ?? ''}
                onChange={e => filter({ status: (e.target.value || undefined) as AlertStatus | undefined })}>
                <option value="">All statuses</option>
                {Object.entries(labels).map(([s, name]) => <option key={s} value={s}>{name}</option>)}
              </select></label>
              {(['start_at', 'end_at'] as const).map(field => <Input key={field} type="date"
                label={field === 'start_at' ? 'From (UTC)' : 'Before (UTC)'} value={filters[field]?.slice(0, 10) ?? ''}
                onChange={e => filter({ [field]: e.target.value ? e.target.value + 'T00:00:00Z' : undefined })} />)}
            </fieldset>
          </Card>
          {saved && <Alert variant="success" announcement="status">Alert updated.</Alert>}
          {loading ? <div role="status"><span className="sr-only">Loading alerts</span><Skeleton className="h-48" /></div>
            : invalid ? <Alert variant="warning">Choose an end date after the start date.</Alert>
            : !page?.items.length && <EmptyState title={profiles.length ? 'No matching alerts' : 'No accessible profiles'}
                illustrationSrc="/images/states/empty-alerts.png" />}
          {actor && page?.items.map(a => {
            const p = profiles.find(row => row.profile_id === a.profile_id)
            if (!p || !visible(actor, p, a)) return null
            const open = detail?.alert_id === a.alert_id
            const follow = a.priority === 'follow_up'
            return <Card as="article" key={a.alert_id}>
              <div className="flex flex-wrap items-center gap-3">
                <h3 className="mr-auto text-2xl">{p.display_name}</h3>
                <Badge variant={follow ? 'warning' : 'information'} icon={follow ? BellRing : Eye}>{follow ? 'Follow-up' : 'Review'}</Badge>
                <Badge variant={a.status === 'resolved' ? 'success' : 'neutral'}>{labels[a.status]}</Badge>
              </div>
              <p className="text-sm text-muted">Opened {stamp(a.created_at, p.timezone)} · Updated {stamp(a.updated_at, p.timezone)} ({p.timezone})</p>
              <ul className="list-disc space-y-2 pl-5 marker:text-brand">
                {a.reasons.map((r, i) => <li key={i}>{r.message}</li>)}
              </ul>
              {a.status !== 'resolved' && a.status !== 'dismissed' &&
                <p className="rounded-control bg-surface-soft p-4 text-brand"><strong>Suggested next step</strong> · {a.suggested_action}</p>}
              <Button variant="outline" aria-expanded={open} onClick={() => change({ family, filters, expanded: open ? undefined : a.alert_id })}>
                {open ? 'Close details' : 'View history and actions'}
              </Button>
              {open && detail && <FollowUp key={detail.version} actor={actor} p={p} d={detail} targets={targets} save={save} />}
            </Card>
          })}
          <div className="flex flex-wrap gap-3">
            {filters.cursor && <Button variant="outline" onClick={() => filter({})}>First page</Button>}
            {page?.next_cursor && <Button onClick={() => filter({ cursor: page.next_cursor ?? undefined })}>Next page</Button>}
            <Button variant="ghost" disabled={loading} onClick={() => change({ family, filters: {} })}>Clear filters</Button>
          </div>
        </>}
    </div>
  </AppLayout>
}

function FollowUp({ actor, p, d, targets, save }: {
  actor: Membership; p: CareProfile; d: AlertDetail; targets: string[]; save?: Save
}) {
  const expected_version = d.version
  const can = (action: AlertAction['action']) => permitted(actor, p, d, action)
  return <div className="grid gap-4 border-t border-muted/20 pt-4">
    <h4>Supporting records</h4>
    <ul className="grid gap-2 text-sm text-muted">
      {d.reasons.map((r, index) => <li key={index}>{r.message} · {r.evidence.length} {r.evidence.length === 1 ? 'record' : 'records'}
        {' ('}{[...new Set(r.evidence.map(e => e.type))].join(', ')}{')'}</li>)}
    </ul>
    <h4>Follow-up history</h4>
    {!d.history.length && <p>No actions recorded.</p>}
    {d.history.map((h, i) => <div key={i}>
      <strong className="capitalize">{h.resulting_status}</strong> · {stamp(h.performed_at, p.timezone)} · {h.actor_id ?? 'Private actor'}
      {h.note && <p>{h.note}</p>}
    </div>)}
    {(d.assigned_user_id || d.assignee_redacted) && <p>Assigned to {d.assigned_user_id ?? 'a private member'}</p>}
    {!save && <p>Read-only preview · Changes are disabled.</p>}
    {can('acknowledge') && <Button disabled={!save} onClick={() => save?.({ action: 'acknowledge', expected_version })}>Acknowledge</Button>}
    {can('assign') && (targets.length ? <form className="grid gap-3" onSubmit={e => {
      e.preventDefault()
      save?.({ action: 'assign', expected_version, assigned_user_id: String(new FormData(e.currentTarget).get('target')) })
    }}>
      <label>Follow-up member<select required disabled={!save} name="target" className={select}>
        <option value="">Choose a member</option>
        {targets.map(id => <option key={id}>{id}</option>)}
      </select></label>
      <Button type="submit" disabled={!save}>Assign</Button>
    </form> : <p>No eligible member is visible for assignment.</p>)}
    {(['resolve', 'dismiss'] as const).map(action => can(action) && <form key={action} className="grid gap-3" onSubmit={e => {
      e.preventDefault()
      const note = String(new FormData(e.currentTarget).get('note')).trim()
      if (note) save?.({ action, note, expected_version })
    }}>
      <Input required disabled={!save} pattern=".*\S.*" name="note" label={action === 'resolve' ? 'Outcome' : 'Dismissal reason'} />
      <Button type="submit" disabled={!save} variant={action === 'resolve' ? 'primary' : 'outline'}>
        {action === 'resolve' ? 'Resolve' : 'Dismiss alert'}
      </Button>
    </form>)}
  </div>
}
