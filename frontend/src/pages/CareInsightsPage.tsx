import { useEffect, useState } from 'react'
import { useQueries } from '@tanstack/react-query'
import { ChartNoAxesCombined, Footprints, Moon, RefreshCw } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import { ApiError } from '../services/api'
import { canReadInsights, readInsights, type ProfileInsights, type Series } from '../services/insights'
import type { Me } from '../types/api'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>

export default function CareInsightsPage({ session, logout }: { session: Session; logout: () => void }) {
  const { api, me } = session
  const [now, setNow] = useState(Date.now)
  const expires = me.active_demo ? Date.parse(me.active_demo.expires_at) : null
  const expired = expires !== null && now >= expires
  useEffect(() => {
    if (expires === null || expired) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expires - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expires, expired, now])

  const results = useQueries({ queries: me.memberships.flatMap(member => {
    if (expired || !member.active || member.user_id !== me.user.user_id) return []
    return member.profile_grants.filter(g => g.permissions.includes('profile.read') &&
      g.permissions.includes('insight.read') && g.permissions.includes('observation.read')).map(g => {
      const path = { family_id: member.family_id, profile_id: g.profile_id }
      const scope = queryKeys.scope({
        accountId: me.user.user_id, mode: api.mode, demo: me.active_demo,
        familyId: path.family_id, profileId: path.profile_id,
      })
      return {
        queryKey: [...scope, 'getInsights'],
        queryFn: ({ signal }: { signal: AbortSignal }) => readInsights(api, me, path, signal),
        staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
      }
    })
  }) })
  const denied = expired || !results.length || results.some(({ error }) => error instanceof ApiError &&
    (error.kind === 'permission' || [401, 403, 404].includes(error.status ?? 0)))
  const error = denied ? 'Access could not be verified. Refresh your session.'
    : results.some(r => r.isError || r.isPaused) ? 'Some insights could not be loaded. Try refreshing.' : undefined
  return <InsightsView me={me} logout={logout} error={error} loading={!denied && results.some(r => r.isLoading)}
    busy={!denied && results.some(r => r.isFetching)} data={denied ? [] : results.flatMap(r => r.isSuccess ? [r.data] : [])}
    refresh={() => {
      if (denied) return window.location.reload()
      results.forEach(r => void r.refetch())
    }} />
}

const labels = { comparable: 'Comparable', insufficient_history: 'Learning baseline', unconfirmed: 'Unconfirmed' }
const sources = { manual: 'Manual', sensor: 'Sensor', simulated: 'Fictional simulation' }

function Comparison({ series, timezone }: { series: Series; timezone: string }) {
  const { item, points } = series
  const { observed_value: observed, baseline, unit, comparison_period: period } = item
  const activity = item.metric === 'activity_steps'
  const Icon = activity ? Footprints : Moon
  const format = new Intl.DateTimeFormat('en-IN', {
    timeZone: timezone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  })
  const stamp = (iso: string) => <time dateTime={iso}>{format.format(new Date(iso))}</time>
  const scale = Math.max(1, ...points.map(p => Number(p.value)))
  const resolved = new Set(points.map(p => p.observation_id))
  return (
    <Card as="article">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2"><Icon aria-hidden />{activity ? 'Recorded activity' : 'Recorded sleep'}</h3>
        <Badge variant={item.status === 'comparable' ? 'default' : 'neutral'}>{labels[item.status]}</Badge>
      </div>
      <p className="text-sm text-muted">{stamp(period.start)} – {stamp(period.end)} · {timezone}</p>
      <dl className="grid gap-4 rounded-control bg-surface-soft p-4 sm:grid-cols-2">
        {([['Recorded', observed], ['Personal baseline', baseline]] as const).map(([label, value]) => (
          <div key={label}>
            <dt className="text-sm font-medium text-muted">{label}</dt>
            <dd className="text-xl font-semibold text-brand">
              {value === null ? (label === 'Recorded' ? 'No record' : 'Unavailable') :
                <><span className="text-3xl tabular-nums">{value.toLocaleString('en-IN', { maximumSignificantDigits: 17 })}</span> {unit}</>}
            </dd>
          </div>
        ))}
      </dl>
      <p>{item.valid_prior_records} comparable prior records
        {item.status === 'insufficient_history' && ' · At least seven are needed for a baseline.'}</p>
      {item.missing_data && <Alert>No observation is available for this period. This doesn’t mean the activity didn’t happen.</Alert>}
      {item.status === 'comparable' && item.flags.length > 0 &&
        <Alert title="Recorded pattern">{item.flags.map(flag => flag === 'LOW_RECORDED_ACTIVITY' && activity && observed !== null && baseline !== null && observed < baseline
          ? 'Recorded activity was below the personal baseline.' : flag.replaceAll('_', ' ')).join(' · ')}</Alert>}
      {points.length > 0 && <figure className="grid gap-3">
        <figcaption className="font-semibold">Supporting observations · {unit}</figcaption>
        <ol className="grid gap-3">
          {points.map(point => (
            <li key={point.observation_id} className="grid gap-1">
              <div className="flex flex-wrap items-baseline justify-between gap-2 text-sm text-muted">
                <span>{stamp(point.occurred_at)} · {sources[point.source]}</span>
                <strong className="text-base text-brand">{point.value.toLocaleString('en-IN')}</strong>
              </div>
              <div aria-hidden className="overflow-hidden rounded-full bg-surface-soft">
                <div className="rounded-full bg-brand" style={{ height: 'calc(var(--spacing) * 2)', width: Number(point.value) / scale * 100 + '%' }} />
              </div>
            </li>
          ))}
        </ol>
      </figure>}
      {item.evidence.length ? <details className="border-t border-sage/40 pt-3 text-base">
        <summary className="cursor-pointer py-2 font-semibold text-brand">Evidence references ({item.evidence.length})</summary>
        <ul className="grid gap-2 text-sm text-muted">
          {item.evidence.map((ref, i) => <li key={i} className="break-all">
            {ref.type} · {ref.id}{ref.type === 'observation' && !resolved.has(ref.id) && ' · Details not loaded'}
          </li>)}
        </ul>
      </details> : <p className="text-sm text-muted">No evidence references supplied.</p>}
    </Card>
  )
}

type Props = {
  me: Me
  data: ProfileInsights[]
  loading?: boolean
  busy?: boolean
  error?: string
  logout: () => void
  refresh: () => void
  preview?: boolean
}

export function InsightsView({ me, data, loading, busy, error, logout, refresh, preview }: Props) {
  const visible = data.filter(d => canReadInsights(me, d.person) &&
    d.series.every(s => canReadInsights(me, d.person, s.item)))
  return (
    <AppLayout title="CareInsights" me={me} profiles={visible.map(d => d.person)} onLogout={logout}>
      <div className="grid min-w-0 gap-6">
        <section className="flex flex-wrap items-center justify-between gap-5 rounded-card bg-surface-soft p-6 sm:p-8">
          <div className="max-w-reading">
            <p className="flex items-center gap-2 text-sm font-semibold text-brand"><ChartNoAxesCombined aria-hidden />
              {preview ? 'Fictional snapshot' : 'CareInsights'}</p>
            <h2 className="my-3 font-serif text-4xl font-normal">Patterns in daily care</h2>
            <p className="text-muted">Compare recorded values with each person’s own history. These patterns don’t assess health.</p>
          </div>
          <Button variant="outline" size="sm" leadingIcon={RefreshCw} loading={busy} loadingLabel="Refreshing…" onClick={refresh}>
            {preview ? 'Reset preview' : 'Refresh'}
          </Button>
        </section>
        {loading && <div role="status"><span className="sr-only">Loading insights…</span><Skeleton shape="card" /></div>}
        {error && <Alert variant="warning" announcement="status">{error}</Alert>}
        {!loading && !error && !visible.length && <EmptyState title="No insights to display" icon={ChartNoAxesCombined} />}
        <div className={visible.length > 1 ? 'grid items-start gap-6 xl:grid-cols-2' : 'grid'}>
          {visible.map(({ person, series }) => (
            <section key={person.profile_id} className="grid min-w-0 gap-4">
              <h2>{person.display_name}</h2>
              {!series.length && <EmptyState headingAs="h3" title="No insights available for this profile" />}
              <div className={visible.length === 1 && series.length > 1 ? 'grid items-start gap-5 xl:grid-cols-2' : 'grid gap-5'}>
                {series.map(s => <Comparison key={s.item.metric + s.item.comparison_period.start} series={s} timezone={person.timezone} />)}
              </div>
            </section>
          ))}
        </div>
      </div>
    </AppLayout>
  )
}
