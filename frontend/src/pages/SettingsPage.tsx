import { useEffect, useRef, useState } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { Accessibility, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import type { Consent, Me, PendingRestoration, Permission } from '../types/api'
import { options, setDisplay, type Option } from '../utils/display'
import { denied, permissions } from '../utils/validateMe'
import { changeConsent, directory, readConsent, transitions, type Change, type Directory, type Review } from '../services/consent'
import { ownMembership } from '../services/family'
import type { ApiAdapter } from '../services/api'

type Session = Extract<AuthState, { status: 'authenticated' }>
type Props = { me: Me; logout: () => void; api?: ApiAdapter; preview?: Snapshot }
type Snapshot = { view?: Review; people?: Directory; error?: string; loading?: boolean }
const select = 'mt-2 block w-full min-w-0 min-h-12 rounded-control border border-muted/40 bg-surface px-3 font-normal'
const actions: Record<Consent, string> = { pending: 'Return consent to pending', granted: 'Grant consent', revoked: 'Revoke consent' }

export default function SettingsPage({ session, logout }: { session: Session; logout: () => void }) {
  const { me, api } = session
  return <SettingsView key={JSON.stringify([me.user.user_id, me.active_demo?.session_id, me.active_demo?.revision])}
    me={me} api={api} logout={logout} />
}

export function SettingsView({ me, logout, api, preview }: Props) {
  const groups = me.memberships.filter(m => m.active && m.user_id === me.user.user_id)
  const [saving, hold] = useState(false)
  const [chosen, choose] = useState<string>()
  const family = chosen ?? groups[0]?.family_id
  const actor = family ? ownMembership(me, family) : undefined
  return <AppLayout me={me} title="Settings" onLogout={logout}>
    <div className="mx-auto grid w-full max-w-5xl min-w-0 grid-cols-1 gap-5">
      <div><h2 className="font-serif text-4xl font-normal">CareVault</h2>
        <p className="mt-2 text-muted">Manage how you read Kushal and who can access shared care records.</p></div>
      <div className="grid min-w-0 grid-cols-1 gap-5 lg:grid-cols-2">
        <Card variant="soft">
          <Badge icon={LockKeyhole} variant="brand" className="w-fit">Account</Badge>
          <h3>{me.user.display_name}</h3>
          <p>Preferred language · {me.user.preferred_language}</p>
          <p className="text-sm text-muted">Account details are read-only. Data export and deletion requests are currently unavailable.</p>
          <div className="mt-auto"><Button variant="outline" onClick={logout}>{preview ? 'Leave preview' : 'Sign out'}</Button></div>
        </Card>
        <Card>
          <h3 className="flex items-center gap-2"><Accessibility aria-hidden />Accessibility</h3>
          <p className="text-sm text-muted">Applies to this tab. Your device’s reduced-motion preference always takes priority.</p>
          {(Object.keys(options) as Option[]).map(key => <label key={key}
            className="flex min-h-11 cursor-pointer items-center justify-between gap-3 border-t border-muted/20 py-2 font-semibold">
            {options[key]}<input type="checkbox" className="size-6 shrink-0" defaultChecked={document.documentElement.classList.contains(key)}
              onChange={e => setDisplay(key, e.target.checked, !preview)} />
          </label>)}
        </Card>
      </div>
      <Card as="section">
        <h3 className="flex items-center gap-2"><ShieldCheck aria-hidden />Consent and sharing</h3>
        <p className="text-sm text-muted">Consent and individual permissions are separate. Renewing consent does not restore withdrawn access.</p>
        {groups.length > 1 && <label>Family reference<select disabled={saving} className={select} value={family} onChange={e => choose(e.target.value)}>
          {groups.map(m => <option key={m.family_id}>{m.family_id}</option>)}
        </select></label>}
        {actor ? <FamilySettings saving={saving} hold={hold} key={actor.family_id} me={me} family={actor.family_id} api={api} preview={preview} />
          : <p>No family membership is available.</p>}
        {actor?.role === 'admin' && <Link to="/family">Manage family memberships in CareBridge</Link>}
      </Card>
    </div>
  </AppLayout>
}

type Saving = { saving: boolean; hold: (value: boolean) => void }

function FamilySettings({ me, family, api, preview, saving, hold }: Saving & Omit<Props, 'logout'> & { family: string }) {
  const actor = ownMembership(me, family)!
  const [selected, choose] = useState<string>()
  const id = selected ?? actor.profile_grants[0]?.profile_id
  const [expired, expire] = useState(false)
  const client = useQueryClient()
  const expiry = me.active_demo?.expires_at
  useEffect(() => {
    if (!expiry || preview) return
    const timer = setTimeout(() => {
      client.removeQueries({ queryKey: ['protected', api?.mode, me.user.user_id] })
      expire(true)
    }, Math.max(0, Date.parse(expiry) - Date.now()))
    return () => clearTimeout(timer)
  }, [expiry, preview, client, api, me])
  if (expired) return <Alert variant="warning">The demo has expired. Refresh your session.</Alert>
  return <>
    {actor.profile_grants.length > 1 && <label>Profile reference<select disabled={saving} className={select} value={id} onChange={e => choose(e.target.value)}>
      {actor.profile_grants.map(g => <option key={g.profile_id}>{g.profile_id}</option>)}
    </select></label>}
    <Panel hold={hold} key={id} me={me} family={family} id={id} api={api} preview={preview} />
  </>
}

type Pending = { change: Change; text: string; profile: string }
type Request = (pending: Pending) => void

function Panel({ me, family, id, api, preview, hold }: Pick<Saving, 'hold'> & Omit<Props, 'logout'> & { family: string; id?: string }) {
  const client = useQueryClient()
  const [data, show] = useState<Snapshot>(preview ?? { loading: true })
  const [pending, review] = useState<Pending>()
  const [busy, setBusy] = useState(false)
  const lock = useRef(false)
  const controller = useRef<AbortController | null>(null)
  const admin = ownMembership(me, family)?.role === 'admin'
  useEffect(() => {
    if (!api) return
    const c = new AbortController()
    controller.current = c
    async function load(adapter: ApiAdapter) {
      const view = id ? await readConsent(adapter, me, { family_id: family, profile_id: id }, c.signal)
        .catch(() => undefined) : undefined
      const people = admin || view?.management ? await directory(adapter, me, family, c.signal)
        .catch(() => undefined) : undefined
      if (!c.signal.aborted) show({ view, people, error: id && !view ? 'Consent details are unavailable for this profile.' : undefined })
    }
    void load(api)
    return () => c.abort()
  }, [api, me, family, id, admin])

  async function save() {
    const signal = controller.current?.signal
    if (!pending || !api || !signal || signal.aborted || lock.current) return
    lock.current = true
    hold(true)
    setBusy(true)
    client.removeQueries({ queryKey: ['protected', api.mode, me.user.user_id] })
    try {
      await changeConsent(api, me, { family_id: family, profile_id: pending.profile },
        data.view, data.people, pending.change, signal)
      if (!signal.aborted) window.location.reload()
    } catch {
      if (!signal.aborted) {
        show({ error: 'Change unconfirmed. Refresh to review current access before trying again.' })
        review(undefined)
        hold(false)
        setBusy(false)
      }
    }
  }

  if (data.loading || busy) return <div role="status"><p>{busy ? 'Updating access…' : 'Checking access…'}</p><Skeleton className="h-16" /></div>
  const writable = api?.mode === 'real'
  const manager = data.view?.management
  if (pending) return <Alert variant="warning" title="Confirm this change" announcement="status"
    action={<div className="flex flex-wrap gap-2">
      <Button variant="outline" onClick={() => review(undefined)}>Cancel</Button>
      <Button variant="destructive" disabled={!writable} onClick={save}>Confirm change</Button>
    </div>}>
    <p>{pending.text}</p><p>Profile · {pending.profile}</p>
  </Alert>
  return <>
    {data.error && <Alert variant="warning" announcement="status"
      action={!preview && <Button onClick={() => window.location.reload()}>Refresh session</Button>}>{data.error}</Alert>}
    {data.view && <>
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-control bg-surface-soft p-4">
        <strong>{data.view.name ?? 'Management only'} · {id}</strong>
        <Badge variant="information">{'Consent · ' + data.view.status}</Badge>
      </div>
      {!manager && <p>Only a verified linked person or guardian can manage consent.</p>}
    </>}
    {!id && !data.error && <p>No profile references are available.</p>}
    {manager && <Management manager={manager} people={data.people} request={review} />}
    {admin && data.people?.approvals.map(a => a.user_id !== me.user.user_id &&
      !manager?.pending_restorations.some(p => p.authorization_id === a.authorization_id) &&
      <Approval key={a.authorization_id} item={a} request={review} apply />)}
    {(admin || manager) && !data.people && !data.error && <p>Member information is unavailable.</p>}
  </>
}

function Approval({ item, request, apply }: { item: PendingRestoration; request: Request; apply?: boolean }) {
  const [now, tick] = useState(Date.now)
  const expiry = Date.parse(item.expires_at)
  useEffect(() => {
    if (now >= expiry) return
    const timer = setTimeout(() => tick(Date.now()), expiry - Date.now())
    return () => clearTimeout(timer)
  }, [now, expiry])
  if (now >= expiry) return null
  const label = apply ? 'Apply approved permissions' : 'Withdraw approval'
  const detail = item.user_id + ' · ' + item.permissions.join(', ')
  return <Card variant="outlined">
    <h4>Pending approval · {item.profile_id}</h4><p>{detail}</p>
    <p>Expires {new Date(item.expires_at).toLocaleString()}</p>
    <Button variant="outline" onClick={() => request({ profile: item.profile_id, text: label + ' for ' + detail,
      change: { kind: apply ? 'apply' : 'withdraw', id: item.authorization_id } })}>{label}</Button>
  </Card>
}

function Management({ manager, people, request }: {
  manager: NonNullable<Review['management']>; people?: Directory; request: Request
}) {
  const profile = manager.profile_id
  const [target, choose] = useState('')
  const member = people?.members.find(m => m.user_id === target)
  const limit = manager.sharing_limits.find(l => l.user_id === target)
  const [rights, set] = useState<Permission[]>([])
  return <>
    <div className="flex flex-wrap gap-3">
      {transitions[manager.consent_status].map(value =>
        <Button key={value} variant={value === 'revoked' ? 'destructive' : 'outline'}
          onClick={() => request({ profile, change: { kind: 'status', value },
            text: value === 'revoked' ? 'Revoke consent immediately for this profile? Ordinary care access will stop.'
              : actions[value] + '? Previously withdrawn permissions will stay withheld.' })}>{actions[value]}</Button>)}
    </div>
    <h4>Individual sharing limits</h4>
    {!manager.sharing_limits.length && <p>No explicit limits. Access still requires permission.</p>}
    {manager.sharing_limits.map(l => <div key={l.user_id}>
      <p><strong>{l.user_id}</strong> · {l.permissions.join(', ') || 'No care access'}</p>
    </div>)}
    {manager.pending_restorations.map(a =>
      <Approval key={a.authorization_id} item={a} request={request} />)}
    {!!people?.members.length && <label>Active family member<select className={select} value={target}
      onChange={e => { choose(e.target.value); set([]) }}>
      <option value="">Choose a member</option>
      {people.members.map(m => <option key={m.user_id} value={m.user_id}>{m.user_id}</option>)}
    </select></label>}
    {member && <>
      {(!limit || limit.permissions.length > 0) && <Button variant="outline" onClick={() => request({
        profile, text: 'Remove all ordinary care access for ' + target + ' on this profile?', change: { kind: 'restrict', user: target },
      })}>Remove profile access</Button>}
      {manager.consent_status === 'granted' && <details>
        <summary className="cursor-pointer py-3 font-semibold text-brand">Approve withheld permissions</summary>
        <p>Choose the exact permissions to approve. This replaces any pending approval. A different authorized administrator must apply it.</p>
        <fieldset className="my-3 grid grid-cols-1 gap-1 sm:grid-cols-2">
          <legend className="sr-only">Permissions to approve</legend>
          {permissions.options.filter(p => !denied[member.role].has(p)).map(p => <label key={p} className="flex min-h-11 items-center gap-3">
            <input className="size-5" type="checkbox" checked={rights.includes(p)}
              onChange={e => set(e.target.checked ? [...rights, p] : rights.filter(r => r !== p))} />{p}
          </label>)}
        </fieldset>
        <Button disabled={!rights.length} onClick={() => request({ profile, text: 'Approve for ' + target + ' · ' + rights.join(', '),
          change: { kind: 'approve', user: target, rights } })}>Review approval</Button>
      </details>}
    </>}
  </>
}
