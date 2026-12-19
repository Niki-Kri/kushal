import { useEffect, useRef, useState } from 'react'
import { useMutation, useQueries, useQueryClient } from '@tanstack/react-query'
import { CloudSun, Droplets, House, RefreshCw, Snowflake, Thermometer } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { Input } from '../components/common/Input'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import { ApiError } from '../services/api'
import {
  environmentAccess, readConditions, recordIndoor, relatedReasons, type Conditions, type Measurement,
} from '../services/environment'
import type { CareProfile, EnvironmentReading, Me } from '../types/api'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>
type Save = (person: CareProfile, values: Measurement) => void

export default function WinterShieldPage({ session, logout }: { session: Session; logout: () => void }) {
  const { api, me } = session
  const client = useQueryClient()
  const [now, setNow] = useState(Date.now)
  const expires = me.active_demo ? Date.parse(me.active_demo.expires_at) : null
  const expired = expires !== null && now >= expires
  useEffect(() => {
    if (expires === null || expired) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expires - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expires, expired, now])

  const key = (familyId: string, profileId: string) => queryKeys.scope({
    mode: api.mode, accountId: me.user.user_id, familyId, profileId, demo: me.active_demo,
  })
  const results = useQueries({ queries: me.memberships.flatMap(member => {
    if (expired || !member.active || member.user_id !== me.user.user_id) return []
    return member.profile_grants.filter(g =>
      g.permissions.includes('profile.read') && g.permissions.includes('environment.read')
    ).map(g => ({
      queryKey: [...key(member.family_id, g.profile_id), 'winterShield'],
      queryFn: ({ signal }: { signal: AbortSignal }) => readConditions(api, me, {
        family_id: member.family_id, profile_id: g.profile_id,
      }, signal),
      gcTime: 0, staleTime: 0, refetchOnWindowFocus: true,
    }))
  }) })
  const lock = useRef(false)
  const mutation = useMutation({
    retry: false, networkMode: 'always', gcTime: 0,
    mutationFn: ({ person, values }: { person: CareProfile; values: Measurement }) =>
      recordIndoor(api, me, person, values),
    onSuccess: (_, { person }) => client.invalidateQueries({ queryKey: key(person.family_id, person.profile_id) }),
    onSettled: () => { lock.current = false },
  })
  const busy = mutation.isPending || results.some(r => r.isFetching)
  const save: Save = (person, values) => {
    if (busy || expired || lock.current || !results.some(r => r.isSuccess && r.data.person === person)) return
    lock.current = true
    mutation.mutate({ person, values })
  }
  const denied = expired || results.length === 0 || [mutation.error, ...results.map(r => r.error)].some(
    e => e instanceof ApiError && (e.kind === 'permission' || [401, 403, 404, 409].includes(e.status ?? 0)))
  const error = denied ? 'We couldn’t verify access. Refresh your session.'
    : mutation.error ? 'We couldn’t confirm this entry. Refresh and check the history before recording again.'
    : results.some(r => r.isError || r.isPaused) ? 'Some environmental data could not be loaded.' : undefined
  return <WinterView me={me} logout={logout} save={save} busy={busy} loading={results.some(r => r.isLoading)}
    data={denied ? [] : results.flatMap(r => r.isSuccess ? [r.data] : [])} error={error}
    saved={mutation.isSuccess ? mutation.variables.person.profile_id : undefined}
    refresh={() => {
      if (denied) return window.location.reload()
      mutation.reset()
      results.forEach(r => void r.refetch())
    }} />
}

function timestamp(reading: EnvironmentReading, timeZone: string) {
  return <time dateTime={reading.observed_at}>{new Date(reading.observed_at).toLocaleString('en-IN', {
    timeZone, day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })}</time>
}

const sources = { manual: 'Manual entry', simulated: 'Fictional simulation', provider: 'Weather provider' }

function Reading({ value, conditions }: { value: EnvironmentReading; conditions: Conditions }) {
  const stale = value.freshness === 'stale'
  return <>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <p className="font-serif text-5xl text-brand">{value.temp_c} °C</p>
      <Badge variant={stale ? 'warning' : 'neutral'}>{stale ? 'Outdated' : 'Available'}</Badge>
    </div>
    {value.humidity_pct !== undefined && <p className="flex items-center gap-2">
      <Droplets size={18} aria-hidden />Humidity · {value.humidity_pct}%
    </p>}
    <p className="text-base text-muted">{sources[value.source]} · {timestamp(value, conditions.person.timezone)}</p>
    {stale && <Alert variant="warning">This reading is outdated. It may no longer reflect current conditions.</Alert>}
    {relatedReasons(conditions.alerts, value).map(({ priority, message }, i) =>
      <Alert key={i} variant="warning" title={priority === 'review' ? 'CareAlert · Review' : 'CareAlert · Follow-up'}>
        {message}
      </Alert>)}
  </>
}

function ManualEntry({ person, save, busy }: { person: CareProfile; save?: Save; busy?: boolean }) {
  const [error, setError] = useState('')
  return (
    <Card as="section">
      <h3 className="flex items-center gap-2"><Thermometer aria-hidden />Record an indoor measurement</h3>
      <form className="grid gap-4" onChange={() => setError('')} onSubmit={e => {
        e.preventDefault()
        if (!save || busy) return
        const form = new FormData(e.currentTarget)
        const temp = String(form.get('temp') ?? '').trim()
        const humidity = String(form.get('humidity') ?? '').trim()
        if (!temp || !Number.isFinite(Number(temp))) return setError('Enter a temperature in degrees Celsius.')
        if (humidity && (!Number.isFinite(Number(humidity)) || Number(humidity) < 0 || Number(humidity) > 100)) {
          return setError('Humidity must be between 0 and 100%.')
        }
        save(person, { temp_c: Number(temp), humidity_pct: humidity ? Number(humidity) : undefined })
      }}>
        <div className="grid gap-4 md:grid-cols-2">
          <Input name="temp" type="number" step="any" label="Temperature (°C)" required disabled={!save || busy} />
          <Input name="humidity" type="number" step="any" min={0} max={100} label="Humidity (%) · Optional" disabled={!save || busy} />
        </div>
        {error && <Alert variant="warning" announcement="status">{error}</Alert>}
        <p className="text-base text-muted">Enter a reading taken indoors now. Leave unknown humidity blank.</p>
        <Button className="justify-self-start" type="submit" disabled={!save || busy}>Record measurement</Button>
      </form>
    </Card>
  )
}

type Props = {
  me: Me
  data: Conditions[]
  logout: () => void
  refresh: () => void
  save?: Save
  loading?: boolean
  busy?: boolean
  saved?: string
  error?: string
}

export function WinterView({ me, data, logout, refresh, save, loading, busy, saved, error }: Props) {
  const permitted = data.filter(d => environmentAccess(me, d.person)).map(d =>
    environmentAccess(me, d.person, 'alert.read') ? d : { ...d, alerts: undefined })
  return (
    <AppLayout title="WinterShield" me={me} profiles={permitted.map(d => d.person)} onLogout={logout}>
      <div className="grid min-w-0 gap-6">
        <section className="relative isolate overflow-hidden rounded-card shadow-card">
          <img src="/images/dashboard/winter-dashboard.webp" alt="" className="absolute inset-0 -z-10 size-full object-cover object-right" />
          <div className="bg-linear-to-r from-canvas via-canvas/95 via-60% to-transparent p-6 sm:p-9 sm:via-45%">
            <div className="grid max-w-[66%] justify-items-start gap-3">
              <p className="flex items-center gap-2 text-sm font-semibold text-brand"><Snowflake aria-hidden size={18} />
                {save ? 'WinterShield' : 'Fictional snapshot'}</p>
              <h2 className="font-serif text-4xl font-normal sm:text-5xl">Home &amp; weather</h2>
              <Button variant="outline" size="sm" leadingIcon={RefreshCw} loading={busy} loadingLabel="Refreshing…" onClick={refresh}>
                {save ? 'Refresh' : 'Reset preview'}
              </Button>
            </div>
          </div>
        </section>
        {!save && <p className="text-muted">Preview only. Measurements are fictional and recording is disabled.</p>}
        {loading && <div role="status"><span className="sr-only">Loading readings…</span><Skeleton shape="card" /></div>}
        {error && <Alert variant="warning" announcement="status">{error}</Alert>}
        {permitted.map(conditions => {
          const { person, indoor, outdoor, alerts } = conditions
          const inside = indoor?.items[0]
          return (
            <section key={person.profile_id} className="grid min-w-0 gap-4">
              <h2>{person.display_name}</h2>
              <div className="grid gap-5 xl:grid-cols-2">
                <Card as="section">
                  <h3 className="flex items-center gap-2"><House aria-hidden />Indoors</h3>
                  {inside ? <Reading value={inside} conditions={conditions} /> :
                    <p>{indoor ? 'No indoor readings recorded.' : 'Indoor readings could not be loaded.'}</p>}
                </Card>
                <Card as="section">
                  <h3 className="flex items-center gap-2"><CloudSun aria-hidden />Outdoor weather</h3>
                  {outdoor?.reading ? <Reading value={outdoor.reading} conditions={conditions} /> :
                    <p>{outdoor ? 'Weather unavailable.' : 'Weather could not be loaded.'}</p>}
                  <p className="text-base text-muted">Weather is for a fictional location. It cannot tell you the temperature indoors.</p>
                </Card>
              </div>
              {alerts === null && <Alert variant="warning">Alert information could not be loaded.</Alert>}
              {indoor && indoor.items.length > 1 && <Card as="section">
                <h3>Earlier indoor readings</h3>
                {indoor.items.slice(1).map(r => <p key={r.reading_id}>
                  {r.temp_c} °C {r.humidity_pct !== undefined && '· ' + r.humidity_pct + '% humidity'} · {sources[r.source]} · {timestamp(r, person.timezone)}
                  {r.freshness === 'stale' && ' · Outdated'}
                </p>)}
              </Card>}
              {saved === person.profile_id && <Alert variant="success" announcement="status">Indoor measurement recorded.</Alert>}
              {environmentAccess(me, person, 'environment.create') && <ManualEntry key={String(saved === person.profile_id)}
                person={person} save={save} busy={busy || !!error} />}
            </section>
          )
        })}
      </div>
    </AppLayout>
  )
}
