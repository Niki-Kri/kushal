import { useEffect, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { ArrowUpRight, Baby, Bell, CalendarDays, CloudSun, HeartHandshake, History, RefreshCw } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import { ApiError } from '../services/api'
import { loadSummary, type Summary } from '../services/dashboard'
import type { Me } from '../types/api'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>

export function DashboardPage({ session, logout }: { session: Session; logout: () => void }) {
  const { me, api } = session
  const demo = me.active_demo
  const [now, setNow] = useState(Date.now)
  const expires = demo ? Date.parse(demo.expires_at) : null
  const expired = expires !== null && expires <= now
  useEffect(() => {
    if (expires === null || expired) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expires - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expired, expires, now])
  const reads = me.memberships.flatMap(member => {
    if (expired || !member.active || member.user_id !== me.user.user_id) return []
    return member.profile_grants.filter(g => g.permissions.includes('profile.read')).map(grant => {
      const path = { family_id: member.family_id, profile_id: grant.profile_id }
      const scope = queryKeys.scope({
        accountId: me.user.user_id, familyId: path.family_id, profileId: path.profile_id,
        mode: api.mode, demo,
      })
      return {
        queryKey: [...scope, 'dashboard'],
        queryFn: ({ signal }: { signal: AbortSignal }) => loadSummary(api, path, grant.permissions, signal),
        staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
      }
    })
  })
  const results = useQueries({ queries: reads })
  const failed = results.some(r => r.isError)
  const denied = results.some(({ error }) => error instanceof ApiError &&
    (error.kind === 'permission' || error.kind === 'authentication' || error.status === 404))
  const summaries = results.flatMap(r => r.isSuccess ? [r.data] : [])
  return (
    <Dashboard me={me} logout={logout} summaries={expired || denied ? [] : summaries}
      loading={results.some(r => r.isPending)} refreshing={results.some(r => r.isFetching)}
      error={expired || denied ? 'access' : failed ? 'request' : undefined}
      refresh={() => {
        if (expired || denied) window.location.reload()
        else results.forEach(r => void r.refetch())
      }} />
  )
}

type Props = {
  me: Me
  summaries: Summary[]
  loading?: boolean
  refreshing?: boolean
  error?: 'request' | 'access'
  refresh: () => void
  logout: () => void
  preview?: boolean
}

function stamp(value: string, timeZone: string) {
  return <time dateTime={value}>{new Date(value).toLocaleString('en-IN', {
    timeZone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })}</time>
}

function ProfileCard({ summary }: { summary: Summary }) {
  const { profile: p, weather, tasks, alerts, date } = summary
  const baby = p.profile_type === 'baby'
  const Icon = baby ? Baby : HeartHandshake
  const reading = weather?.reading
  return (
    <Card as="article">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <span className="grid size-12 shrink-0 place-items-center rounded-full bg-surface-soft text-brand"><Icon aria-hidden /></span>
          <div>
            <p className="text-sm text-muted">{baby ? 'BabyCare' : 'ElderCare'}</p>
            <h3><Link to={`/${baby ? 'baby' : 'elder'}/${p.profile_id}`} className="no-underline hover:underline">
              {p.display_name} <ArrowUpRight className="inline" size={17} aria-hidden />
            </Link></h3>
          </div>
        </div>
        {alerts && <Badge variant={alerts.actionable_count ? 'warning' : 'neutral'} icon={Bell}>
          {alerts.actionable_count + (alerts.actionable_count === 1 ? ' actionable alert' : ' actionable alerts')}
        </Badge>}
      </div>
      {p.consent_status !== 'granted' && <p>Care details unavailable.</p>}
      {tasks === null && <p>Tasks could not be loaded.</p>}
      {alerts === null && <p>Alerts could not be loaded.</p>}
      {summary.timeline === null && <p>Timeline could not be loaded.</p>}
      {tasks && (
        <div className="grid gap-3 border-t border-sage/30 pt-4">
          <h4 className="flex items-center gap-2 text-base"><CalendarDays size={18} aria-hidden />Tasks · <time dateTime={date}>{new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', {
            day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
          })}</time></h4>
          {!tasks.items.length && <p className="text-muted">No tasks listed for this day.</p>}
          {tasks.items.slice(0, 3).map(t => (
            <div key={t.task_id} className="flex flex-wrap items-center justify-between gap-2">
              <div><p className="font-medium">{t.routine_summary.title}</p>
                <p className="text-sm text-muted">{stamp(t.due_at, p.timezone)}</p></div>
              <Badge variant={t.status === 'completed' ? 'success' : t.status === 'unconfirmed' ? 'warning' : 'default'}>
                {{ completed: 'Completed', pending: 'Pending', skipped: 'Skipped', unconfirmed: 'Unconfirmed' }[t.status]}
              </Badge>
            </div>
          ))}
          {(tasks.next_cursor || tasks.items.length > 3) && <p className="text-sm">Showing a selection of tasks.</p>}
        </div>
      )}
      {weather !== undefined && (
        <div className="mt-auto flex items-start gap-2 border-t border-sage/30 pt-4 text-base text-muted">
          <CloudSun size={20} className="shrink-0" aria-hidden />
          {reading ? <div>
            <p>Outdoor (fictional location) · {reading.temp_c} °C · {reading.source === 'simulated' ? 'Fictional simulation' : reading.source}</p>
            <p>{weather?.availability === 'stale' && 'Stale · '}{stamp(reading.observed_at, p.timezone)}</p>
          </div> : weather ? 'Weather unavailable' : 'Weather could not be loaded.'}
        </div>
      )}
    </Card>
  )
}

export function Dashboard({ me, summaries, loading, refreshing, error, refresh, logout, preview }: Props) {
  const alerts = summaries.flatMap(s => s.alerts?.items.map(item => ({ item, p: s.profile })) ?? [])
    .sort((a, b) => Date.parse(b.item.created_at) - Date.parse(a.item.created_at))
  const events = summaries.flatMap(s => s.timeline?.items.map(item => ({ item, p: s.profile })) ?? [])
    .sort((a, b) => Date.parse(b.item.created_at) - Date.parse(a.item.created_at))
  const hasAlerts = summaries.some(s => s.alerts)
  const hasTimeline = summaries.some(s => s.timeline)
  return (
    <AppLayout title="Dashboard" me={me} profiles={summaries.map(s => s.profile)} onLogout={logout}>
      <div className="grid min-w-0 gap-6">
        <section className="relative isolate overflow-hidden rounded-card bg-canvas shadow-card">
          <img className="absolute inset-0 -z-10 size-full object-cover object-right" src="/images/dashboard/dashboard-welcome.webp" alt="" />
          <div className="bg-linear-to-r from-canvas via-canvas/95 via-65% to-transparent sm:via-50% p-6 sm:p-9">
            <div className="max-w-[75%] sm:max-w-[55%]">
              <p className="text-xs font-semibold uppercase tracking-widest text-muted">{preview ? 'Fictional snapshot · 18 Dec 2026' : 'Family overview'}</p>
              <h2 className="my-3 font-serif text-4xl font-normal tracking-tight sm:text-5xl">Hello, {me.user.display_name}</h2>
              <Button size="sm" variant="outline" leadingIcon={RefreshCw} loading={refreshing} loadingLabel="Refreshing…" onClick={refresh}>
                {preview ? 'Reset preview' : 'Refresh'}
              </Button>
            </div>
          </div>
        </section>
        {error && <Alert announcement="status" variant="warning" action={<Button onClick={refresh}>Try again</Button>}>
          {error === 'access' ? 'Access has changed. Check your session again.' : 'Some care information could not be loaded.'}
        </Alert>}
        {loading && <div role="status"><span className="sr-only">Loading care summaries…</span><Skeleton shape="card" /></div>}
        {!loading && !error && !summaries.length && <EmptyState title="No profiles to display" illustrationSrc="/images/states/empty-family.png"
          description="There are no care profiles available to this account." />}
        {summaries.length > 0 && <>
          <section aria-label="Care profiles" className="grid gap-5 xl:grid-cols-2">
            {summaries.map(s => <ProfileCard key={s.profile.profile_id} summary={s} />)}
          </section>
          <div className="grid items-start gap-5 xl:grid-cols-2">
            {hasAlerts && <Card as="section">
              <h2 className="flex items-center gap-2 text-xl"><Bell size={20} aria-hidden />Recent alerts</h2>
              {!alerts.length && <p>No alerts to display.</p>}
              {alerts.slice(0, 3).map(({ item, p }) => (
                <div key={item.alert_id} className="grid gap-2 rounded-control bg-canvas p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-base">{p.display_name} · {item.priority === 'review' ? 'Review' : 'Follow-up'}</h3>
                    <Badge className="capitalize">{item.status}</Badge>
                  </div>
                  <p className="text-sm text-muted">{stamp(item.created_at, p.timezone)}</p>
                  <p>{item.reasons[0].message}</p>
                  {['new', 'assigned', 'acknowledged'].includes(item.status) && <p className="font-medium">{item.suggested_action}</p>}
                </div>
              ))}
              <Link to="/alerts">View CareAlert</Link>
            </Card>}
            {hasTimeline && <Card as="section">
              <h2 className="flex items-center gap-2 text-xl"><History size={20} aria-hidden />Shared timeline</h2>
              {!events.length && <p>No recent updates to display.</p>}
              <ol className="grid gap-4">
                {events.slice(0, 5).map(({ item, p }) => (
                  <li key={item.event_id} className="border-l-2 border-sage pl-4">
                    <p className="text-sm text-muted">{p.display_name} · {stamp(item.created_at, p.timezone)}</p>
                    <p>{item.summary}</p>
                  </li>
                ))}
              </ol>
            </Card>}
          </div>
        </>}
      </div>
    </AppLayout>
  )
}
