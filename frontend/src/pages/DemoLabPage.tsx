import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Baby, CalendarCheck, Clock3, FlaskConical, Play, Snowflake } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import type { Me, Scenario } from '../types/api'
import { ApiError } from '../services/api'
import { available, runDemo, type Attempt, type Intent } from '../services/demo'

const scenarios = {
  normal_routine: { icon: CalendarCheck, title: 'Everyday routine', text: 'Explore a typical day of scheduled activities.' },
  unconfirmed_check_in: { icon: Clock3, title: 'Unconfirmed check-in', text: 'See how a missing confirmation differs from missed care.' },
  winter_routine_deviation: { icon: Snowflake, title: 'Winter routine change', text: 'Explore changes in activity alongside indoor conditions.' },
  infant_care_routine: { icon: Baby, title: 'Infant care routine', text: 'Explore a day of fictional BabyCare records.' },
} satisfies Record<Scenario, { icon: typeof Baby; title: string; text: string }>

type Session = Extract<AuthState, { status: 'authenticated' }>
type Result = Awaited<ReturnType<typeof runDemo>>
type Progress = { status: 'busy' } | { status: 'failed'; message: string; retry?: Attempt }
  | { status: 'done'; result: NonNullable<Result> }

export default function DemoLabPage({ session, logout }: { session: Session; logout: () => void }) {
  const { api, me } = session
  const client = useQueryClient()
  const [progress, set] = useState<Progress>()
  const active = useRef<AbortController | null>(null)
  const [expired, expire] = useState(false)
  const expiry = me.active_demo?.expires_at
  useEffect(() => {
    const timer = expiry ? setTimeout(() => {
      active.current?.abort()
      client.removeQueries({ queryKey: ['protected', api.mode, me.user.user_id] })
      expire(true)
    }, Math.max(0, Date.parse(expiry) - Date.now())) : undefined
    return () => { clearTimeout(timer); active.current?.abort() }
  }, [client, api, me, expiry])

  async function submit(intent: Intent, key: string = crypto.randomUUID()) {
    if (active.current || expired) return
    const controller = new AbortController()
    active.current = controller
    set({ status: 'busy' })
    const clear = () => client.removeQueries({ queryKey: ['protected', api.mode, me.user.user_id] })
    try {
      const result = await runDemo(api, me, { intent, key },
        AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]))
      if (controller.signal.aborted) return
      clear()
      // Rebuild the verified account and revision-bound transport after creation or reset.
      if (!result) window.location.reload()
      else set({ status: 'done', result })
    } catch (error) {
      if (controller.signal.aborted) return
      clear()
      const e = error instanceof ApiError ? error : undefined
      if (e?.kind === 'revision' || (e?.status === 409 && e.code === 'CONFLICT')) {
        window.location.reload()
        return
      }
      const retryable = e?.code === 'IDEMPOTENCY_IN_PROGRESS' ||
        (e && ['network', 'cancelled', 'unavailable', 'limited'].includes(e.kind))
      set({ status: 'failed', retry: retryable ? { intent, key } : undefined,
        message: retryable ? 'Result unconfirmed. Wait a moment, then retry the same request.'
          : e?.status === 403 || e?.status === 404 ? 'This demo action is unavailable to your account.'
          : 'The demo change could not be verified. Refresh before continuing.' })
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  return <DemoView me={me} logout={logout} progress={expired ? undefined : progress} expired={expired}
    submit={api.mode === 'real' ? submit : undefined} />
}

export function DemoView({ me, logout, progress, expired, submit, snapshotTime }: {
  me: Me; logout: () => void; progress?: Progress; expired?: boolean; snapshotTime?: number
  submit?: (intent: Intent, key?: string) => void
}) {
  const [scenario, select] = useState<Scenario>('winter_routine_deviation')
  const [confirm, toggle] = useState(false)
  const [opened] = useState(Date.now)
  const d = me.active_demo
  const busy = progress?.status === 'busy'
  const failure = progress?.status === 'failed' ? progress : undefined
  const locked = busy || !!failure || !submit
  const now = snapshotTime ?? opened
  const simulate = available(me, 'simulate', now)
  const reset = available(me, 'reset', now)
  return <AppLayout title="Demo Lab" me={me} onLogout={logout}>
    <div className="grid min-w-0 grid-cols-1 gap-5">
      <Card variant="soft">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="grid gap-2">
            <Badge className="w-fit" variant="brand" icon={FlaskConical}>Fictional data only</Badge>
            <h2 className="font-serif text-4xl font-normal">Explore a day of care</h2>
            <p>Run a scenario through Kushal’s usual checks. Outcomes depend on the records in this session.</p>
          </div>
          {d && !expired && <div className="rounded-control bg-surface p-4">
            <strong>Session revision {d.revision}</strong>
            <p className="text-sm text-muted">Expires {new Date(d.expires_at).toUTCString()}</p>
          </div>}
        </div>
      </Card>
      {!submit && <Alert>Read-only fictional snapshot. No requests or changes are made.</Alert>}
      {busy && <p role="status">Waiting for the demo service…</p>}
      {failure && <Alert variant="warning" announcement="status" action={submit && (failure.retry ?
        <Button onClick={() => { if (failure.retry) submit(failure.retry.intent, failure.retry.key) }}>Retry same request</Button> :
        <Button onClick={() => window.location.reload()}>Refresh session</Button>)}>{failure.message}</Alert>}
      {expired ? <Alert variant="warning" action={submit && <Button onClick={() => window.location.reload()}>Refresh session</Button>}>
        This session has expired. Refresh to check current access.</Alert> :
        !d ? <Card><h3>Start a fictional household</h3>
          <p>Only a preauthorized creator can start a 24-hour session. The service sets up both participants.
            If someone has already started a session, refresh to check your access.</p>
          <div className="flex flex-wrap gap-3">
            <Button disabled={locked} onClick={() => submit?.({ action: 'create' })}>Request demo session</Button>
            <Button disabled={!submit || busy} variant="outline" onClick={() => window.location.reload()}>Refresh session</Button>
          </div>
        </Card> : <>
          <Card>
            <fieldset disabled={!simulate || busy || !!failure || confirm} className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
              <legend className="mb-4 text-xl font-semibold text-brand">Choose a scenario</legend>
              {(Object.keys(scenarios) as Scenario[]).map(id => {
                const { icon: Icon, title, text } = scenarios[id]
                return <label key={id} className={`grid gap-2 rounded-control border p-4 has-[:focus-visible]:outline-2
                  ${scenario === id ? 'border-brand bg-surface-soft' : 'border-muted/30'}`}>
                  <span className="flex items-center gap-3 font-semibold text-brand">
                    <Icon aria-hidden className="shrink-0" size={20} />{title}
                    <input type="radio" name="scenario" value={id} checked={scenario === id}
                      onChange={() => select(id)} className="ml-auto size-5 shrink-0 accent-brand" />
                  </span>
                  <span className="text-sm text-muted">{text}</span>
                </label>
              })}
            </fieldset>
            {simulate ? <Button leadingIcon={Play} disabled={locked || confirm}
              onClick={() => submit?.({ action: 'simulate', scenario })}>Run scenario</Button>
              : <p>Simulation is unavailable for this account.</p>}
          </Card>
          {progress?.status === 'done' && <Alert variant="success" announcement="status"
            title={scenarios[progress.result.scenario].title} action={<Link className="underline" to="/dashboard">Review dashboard</Link>}>
            {progress.result.hasEvidence ? 'Scenario processed. Review shared records on your dashboard.'
              : 'Scenario processed. No supporting records were returned.'}
          </Alert>}
          {reset && <Card variant="outlined">
            <h3>Reset this session</h3>
            <p>Reset replaces this session’s fictional records for both participants. The original expiry stays the same.</p>
            {confirm ? <div className="flex flex-wrap gap-3">
              <Button variant="outline" onClick={() => toggle(false)}>Cancel</Button>
              <Button variant="destructive" disabled={locked} onClick={() => { toggle(false); submit?.({ action: 'reset' }) }}>
                Confirm reset
              </Button>
            </div> : <Button variant="outline" disabled={locked} onClick={() => toggle(true)}>Reset demo…</Button>}
          </Card>}
        </>}
    </div>
  </AppLayout>
}
