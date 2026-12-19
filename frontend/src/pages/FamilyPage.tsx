import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from 'react-router-dom'
import { ArrowUpRight, Baby, CalendarCheck, HeartHandshake, History, RefreshCw, Users } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Input } from '../components/common/Input'
import { AppLayout } from '../components/layout/AppLayout'
import { Skeleton } from '../components/common/Skeleton'
import type { AuthState } from '../contexts/AuthContext'
import { ApiError } from '../services/api'
import { changeFamily, editable, hasAccess, listFamilies, manageable, ownMembership, readHousehold,
  type Household, type FamilyChange } from '../services/family'
import type { CareProfile, Family, Me, Membership, Role } from '../types/api'
import { denied, permissions, roles } from '../utils/validateMe'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>
type Save = (change: FamilyChange) => void
const roleName: Record<Role, string> = {
  admin: 'Administrator', caregiver: 'Caregiver', parent: 'Parent', self: 'Self', remote_member: 'Remote member',
}

export default function FamilyPage({ session, logout }: { session: Session; logout: () => void }) {
  const { me, api } = session
  const client = useQueryClient()
  const [selected, select] = useState<string>()
  const [now, setNow] = useState(Date.now)
  const expires = me.active_demo ? Date.parse(me.active_demo.expires_at) : null
  const expired = expires !== null && now >= expires
  useEffect(() => {
    if (expires === null || expired) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(expires - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expires, expired, now])
  const scope = { mode: api.mode, accountId: me.user.user_id, familyId: null, profileId: null, demo: me.active_demo }
  const families = useQuery({
    queryKey: [...queryKeys.scope(scope), 'listFamilies'], enabled: !expired,
    queryFn: ({ signal }) => listFamilies(api, me, signal), gcTime: 0, staleTime: 0, refetchOnWindowFocus: true,
  })
  const group = selected ? families.data?.find(f => f.family_id === selected) : families.data?.[0]
  const household = useQuery({
    queryKey: [...queryKeys.scope({ ...scope, familyId: group?.family_id ?? null }), 'careBridge'],
    enabled: !!group && !expired && !families.isError,
    queryFn: ({ signal }) => {
      if (!group) throw new ApiError('permission')
      return readHousehold(api, me, group.family_id, signal)
    },
    gcTime: 0, staleTime: 0, refetchOnWindowFocus: true,
  })
  const lock = useRef(false)
  const mutation = useMutation({
    gcTime: 0, retry: false, networkMode: 'always',
    mutationFn: async (change: FamilyChange) => {
      if (!group || !household.data || expired) throw new ApiError('permission')
      await changeFamily(api, me, group, household.data, change)
    },
    onSettled: () => {
      lock.current = false
      // Even an interrupted write may have changed access. Discard old family data.
      if (group) client.removeQueries({ queryKey: ['protected', api.mode, me.user.user_id, group.family_id] })
    },
  })
  const busy = families.isFetching || household.isFetching || mutation.isPending
  const failure = families.error ?? household.error ?? mutation.error
  const lost = expired || (selected && families.isSuccess && !group) ||
    (failure instanceof ApiError && [401, 403, 404].includes(failure.status ?? 0))
  const error = lost ? 'Access could not be verified. Refresh your session.'
    : mutation.isError ? 'The change could not be confirmed. Refresh before trying again.'
    : failure || families.isPaused || household.isPaused ? 'Family information could not be loaded.' : undefined
  function refresh() {
    // Re-establish /me and the entire authorization scope, including any changed grants.
    client.clear()
    window.location.reload()
  }
  return <FamilyView key={group?.family_id} me={me} logout={logout} families={families.data}
    group={group} data={!error && !mutation.isSuccess ? household.data : undefined}
    error={error} loading={!error && (families.isLoading || household.isLoading)}
    busy={busy} saved={mutation.isSuccess} refresh={refresh}
    choose={id => {
      if (busy || lock.current) return
      client.removeQueries({ queryKey: ['protected', api.mode, me.user.user_id, group?.family_id] })
      select(id)
    }}
    save={change => {
      if (busy || lock.current || error || mutation.isSuccess) return
      lock.current = true
      mutation.mutate(change)
    }} />
}

type ViewProps = {
  me: Me
  families?: Family[]
  group?: Family
  data?: Household
  loading?: boolean
  busy?: boolean
  error?: string
  saved?: boolean
  save?: Save
  logout: () => void
  refresh: () => void
  choose?: (id: string) => void
}

export function FamilyView({ me, group, families, data, loading, busy, error, saved, save, logout, refresh, choose }: ViewProps) {
  const actor = group && ownMembership(me, group.family_id)
  const visible = actor && !loading && !error && !saved && data
  const profiles = visible ? visible.profiles.filter(p => hasAccess(actor, p, 'profile.read')) : []
  return (
    <AppLayout title="CareBridge" profiles={profiles} me={me} onLogout={logout}>
      <div className="grid min-w-0 gap-6">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="font-serif text-4xl font-normal">Family circle</h2>
          <Button variant="outline" size="sm" leadingIcon={RefreshCw} disabled={busy} onClick={refresh}>
            {save ? 'Refresh session' : 'Reset preview'}
          </Button>
        </div>
        {loading && <div role="status"><span className="sr-only">Loading family…</span><Skeleton shape="card" /></div>}
        {error && <Alert variant="warning" announcement="status">{error}</Alert>}
        {saved && <Alert variant="success" announcement="status" action={<Button onClick={refresh}>Refresh session</Button>}>
          Changes saved. Refresh to load current access.
        </Alert>}
        {!error && !loading && !saved && !actor && <EmptyState title="No family available" illustrationSrc="/images/states/empty-family.png" />}
        {visible && actor && group && <>
          {choose && families && families.length > 1 && <label className="grid gap-2 font-semibold">Family
            <select value={group.family_id} disabled={busy} onChange={e => choose(e.target.value)}
              className="min-h-12 min-w-0 rounded-control border border-muted bg-surface px-3">
              {families.map(f => <option key={f.family_id} value={f.family_id}>{f.name}</option>)}
            </select>
          </label>}
          <section className="grid overflow-hidden rounded-card bg-surface-soft shadow-card md:grid-cols-2">
            <div className="grid content-center justify-items-start gap-3 p-6 sm:p-8">
              <Badge variant="brand" icon={Users}>{roleName[actor.role]}</Badge>
              <h3 className="text-2xl">{group.name}</h3>
              <p className="text-muted">{group.timezone}</p>
              <p>Each profile has its own permissions. You can see only what is shared with your account.</p>
            </div>
            <img src="/images/landing/family-connection.webp" alt="" className="h-48 w-full object-cover sm:h-60" />
          </section>
          <HouseholdDetails group={group} actor={actor} data={{ ...visible, profiles }} save={save} busy={busy} />
        </>}
      </div>
    </AppLayout>
  )
}

function HouseholdDetails({ group, actor, data, save, busy }: {
  group: Family; actor: Membership; data: Household; save?: Save; busy?: boolean
}) {
  const { profiles } = data
  const admin = actor.role === 'admin'
  const members = data.members.filter(m => m.family_id === group.family_id)
  const person = (id: string) => profiles.find(p => p.profile_id === id)
  const identify = (id: string) => {
    if (id === actor.user_id) return 'You'
    const member = members.find(m => m.user_id === id)
    if (!member) return 'Assigned'
    return admin ? member.user_id : roleName[member.role]
  }
  const tasks = data.assignments.filter(t => t.family_id === actor.family_id && profiles.some(p =>
    p.profile_id === t.profile_id && hasAccess(actor, p, 'task.read')))
  const events = data.timeline.filter(t => t.family_id === actor.family_id && profiles.some(p =>
    p.profile_id === t.profile_id && hasAccess(actor, p, 'timeline.read')))
  const stamp = (value: string, id: string) => <time dateTime={value}>{new Date(value).toLocaleString('en-IN', {
    timeZone: person(id)?.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
  })}</time>
  return <>
    <section className="grid gap-4">
      <h3>Care profiles</h3>
      {!profiles.length && <EmptyState headingAs="h4" title="No profiles available to your account" />}
      <div className="grid gap-4 xl:grid-cols-2">
        {profiles.map(p => {
          const baby = p.profile_type === 'baby'
          const Icon = baby ? Baby : HeartHandshake
          const canChange = save && editable(actor, p)
          return <Card key={p.profile_id} as="article">
            <div className="flex items-center gap-3">
              <Icon className="shrink-0 text-brand" aria-hidden />
              <div><p className="text-sm text-muted">{baby ? 'BabyCare' : 'ElderCare'} · {p.timezone}</p>
                <h4><Link to={`/${baby ? 'baby' : 'elder'}/${p.profile_id}`}>{p.display_name}<ArrowUpRight className="inline" aria-hidden size={17} /></Link></h4>
              </div>
            </div>
            <details><summary className="cursor-pointer py-2 font-semibold text-brand">Your access</summary>
              <ul className="grid gap-1 text-base">{p.permitted_context.filter(right => hasAccess(actor, p, right))
                .map(right => <li key={right}>{right.replace('.', ' · ')}</li>)}</ul>
            </details>
            {canChange && <ProfileEditor person={p} group={group} save={save} busy={busy} />}
          </Card>
        })}
      </div>
      {save && (actor.role === 'parent' || actor.role === 'self') && <ProfileEditor group={group} save={save} busy={busy} />}
    </section>
    <Card as="section">
      <h3>Family members</h3>
      {!members.length && <p>No members to display.</p>}
      {members.map(m => <div className="grid gap-3 border-t border-sage/40 pt-3" key={m.user_id}>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <span>{m.user_id === actor.user_id ? 'You' : admin ? m.user_id : 'Family member'}{!m.active && ' · Inactive'}</span>
          <Badge>{roleName[m.role]}</Badge>
        </div>
        {save && manageable(actor, group, m) && <MemberEditor profiles={profiles} target={m} save={save} busy={busy} />}
      </div>)}
      {admin && save && <MemberEditor profiles={profiles} save={save} busy={busy} />}
      {admin && save && <details><summary className="cursor-pointer py-2 font-semibold">Rename family</summary>
        <form className="grid gap-3" onSubmit={e => {
          e.preventDefault()
          save({ kind: 'rename', name: String(new FormData(e.currentTarget).get('name')) })
        }}>
          <Input required pattern=".*\S.*" label="Family name" name="name" defaultValue={group.name} />
          <Button type="submit" disabled={busy}>Save family name</Button>
        </form>
      </details>}
    </Card>
    <div className="grid items-start gap-5 xl:grid-cols-2">
      {profiles.some(p => hasAccess(actor, p, 'task.read')) && <Card as="section">
        <h3 className="flex items-center gap-2"><CalendarCheck aria-hidden />{save ? 'Today’s assignments' : 'Snapshot assignments'}</h3>
        {!tasks.length && <p>No tasks to display.</p>}
        {tasks.map(t => <div key={t.task_id} className="grid gap-1">
          <p className="font-semibold">{person(t.profile_id)?.display_name} · {t.routine_summary.title}</p>
          <p>{t.assignee_redacted ? 'Assignment private' : t.assigned_user_id ? identify(t.assigned_user_id) : 'Unassigned'} · {t.status}</p>
          <p className="text-sm text-muted">{stamp(t.due_at, t.profile_id)}</p>
        </div>)}
      </Card>}
      {profiles.some(p => hasAccess(actor, p, 'timeline.read')) && <Card as="section">
        <h3 className="flex items-center gap-2"><History aria-hidden />Shared timeline</h3>
        {!events.length && <p>No recent updates to display.</p>}
        {events.slice(0, 6).map(e => <div className="border-l-2 border-sage pl-3" key={e.event_id}>
          <p className="text-sm text-muted">{person(e.profile_id)?.display_name} · {stamp(e.created_at, e.profile_id)}</p>
          <p>{e.summary}</p>
        </div>)}
      </Card>}
    </div>
  </>
}

type FormProps = { save: Save; busy?: boolean }

function ProfileEditor({ person, group, save, busy }: FormProps & { person?: CareProfile; group: Family }) {
  const [error, setError] = useState('')
  return (
    <details className="rounded-control bg-surface p-3">
      <summary className="cursor-pointer py-2 font-semibold text-brand">{person ? 'Edit profile' : 'Add care profile'}</summary>
      <form className="grid gap-4" onSubmit={e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const display_name = String(form.get('name')).trim()
        const timezone = String(form.get('timezone')).trim()
        if (!display_name) return setError('Enter a display name.')
        try { new Intl.DateTimeFormat('en', { timeZone: timezone }) } catch { return setError('Enter a valid timezone.') }
        if (person) save({ kind: 'profile', profile_id: person.profile_id, display_name, timezone })
        else save({ kind: 'createProfile', body: {
          display_name, timezone, profile_type: form.get('type') === 'baby' ? 'baby' : 'elderly',
        } })
      }}>
        <Input label="Display name" name="name" required defaultValue={person?.display_name} />
        {!person && <label className="grid gap-2">Profile type
          <select name="type" className="min-h-12 rounded-control border border-muted px-3">
            <option value="elderly">ElderCare</option><option value="baby">BabyCare</option>
          </select>
        </label>}
        <Input label="Timezone" name="timezone" required defaultValue={person?.timezone ?? group.timezone} />
        {error && <Alert variant="warning" announcement="status">{error}</Alert>}
        <Button type="submit" disabled={busy}>Save profile</Button>
      </form>
    </details>
  )
}

function MemberEditor({ profiles, target, save, busy }: FormProps & { profiles: CareProfile[]; target?: Membership }) {
  const [role, setRole] = useState<Role>(target?.role ?? 'remote_member')
  const [confirm, setConfirm] = useState(false)
  const complete = !target || target.profile_grants.every(g => profiles.some(p => p.profile_id === g.profile_id))
  return (
    <details>
      <summary className="cursor-pointer py-2 font-semibold text-brand">{target ? 'Manage membership' : 'Add existing demo account'}</summary>
      {complete ? <form className="grid gap-4" onSubmit={e => {
        e.preventDefault()
        const form = new FormData(e.currentTarget)
        const user_id = target?.user_id ?? String(form.get('account')).trim()
        const profile_grants = profiles.map(p => ({
          profile_id: p.profile_id,
          permissions: permissions.options.filter(right => !denied[role].has(right) && form.has(p.profile_id + right)),
        })).filter(g => g.permissions.length || target?.profile_grants.some(old => old.profile_id === g.profile_id))
        save({ kind: target ? 'edit' : 'add', body: { user_id, role, profile_grants } })
      }}>
        {!target && <Input label="Existing demo account ID" name="account" required pattern=".*\S.*"
          helperText="Only eligible existing accounts can be added. No invitation will be sent." />}
        <label className="grid gap-2">Role
          <select className="min-h-12 rounded-control border border-muted px-3" value={role}
            onChange={e => setRole(roles.parse(e.target.value))}>
            {roles.options.map(r => <option key={r} value={r}>{roleName[r]}</option>)}
          </select>
        </label>
        {profiles.map(p => <fieldset key={p.profile_id}>
          <legend className="font-semibold">{p.display_name} · Permissions</legend>
          <div className="grid sm:grid-cols-2">
            {permissions.options.filter(right => !denied[role].has(right)).map(right => (
              <label key={right} className="flex min-h-11 items-center gap-2 text-base">
                <input type="checkbox" name={p.profile_id + right}
                  defaultChecked={target?.profile_grants.find(g => g.profile_id === p.profile_id)?.permissions.includes(right)} />
                {right.replace('.', ' · ')}
              </label>
            ))}
          </div>
        </fieldset>)}
        <p className="text-base text-muted">Saving replaces the listed grants. Unchecked permissions are removed. Consent and delegation limits still apply.</p>
        <Button type="submit" disabled={busy}>Save membership</Button>
      </form> : <p>Full grant details are unavailable. Editing is disabled.</p>}
      {target && <div className="mt-4">
        {confirm ? <Alert variant="warning" announcement="status" action={<div className="flex flex-wrap gap-2">
          <Button variant="destructive" disabled={busy} onClick={() => save({ kind: 'revoke', user_id: target.user_id })}>Confirm revocation</Button>
          <Button variant="ghost" disabled={busy} onClick={() => setConfirm(false)}>Cancel</Button>
        </div>}>Revoke this member’s access to this family immediately?</Alert> :
          <Button variant="outline" disabled={busy} onClick={() => setConfirm(true)}>Revoke access</Button>}
      </div>}
    </details>
  )
}
