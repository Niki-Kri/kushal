import { useEffect, useState, useRef, type ComponentType, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useParams } from 'react-router-dom'
import { Alert } from '../components/common/Alert'
import { Button } from '../components/common/Button'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import { ApiError } from '../services/api'
import { allowed, profileScope, readCare, saveCare, type Scope, type CareData, type Entry } from '../services/profileCare'
import type { Me, ProfileType } from '../types/api'
import { RoutinePanel } from '../components/care/RoutineForms'
import { listSchedules } from '../services/routines'
import { queryKeys } from '../utils/queryKeys'

export type DetailsProps = Pick<ViewProps, 'busy' | 'saved' | 'save' | 'schedules'> & { data: CareData; scope: Scope }
type Variant = { type: ProfileType; Details: ComponentType<DetailsProps> }
export type PageProps = { session: Extract<AuthState, { status: 'authenticated' }>; logout: () => void }

export function ProfileCarePage(props: PageProps & Variant) {
  const { profileId = '' } = useParams()
  const { me } = props.session
  const scope = profileScope(me, profileId, props.type)
  const expires = me.active_demo?.expires_at
  const [now, setNow] = useState(Date.now)
  const expired = !!expires && Date.parse(expires) <= now
  useEffect(() => {
    if (!expires || expired) return
    const timer = window.setTimeout(() => setNow(Date.now()), Math.min(Date.parse(expires) - Date.now(), 2_147_483_647))
    return () => window.clearTimeout(timer)
  }, [expires, expired, now])
  if (!scope || expired) return <ProfileView type={props.type} Details={props.Details} me={me} logout={props.logout} error="Access is unavailable. Refresh your session." />
  return <Connected key={props.type + profileId} {...props} scope={scope} />
}

function Connected({ session: { me, api }, logout, scope, type, Details }: PageProps & Variant & { scope: Scope }) {
  const client = useQueryClient()
  const key = queryKeys.scope({
    accountId: me.user.user_id, mode: api.mode, demo: me.active_demo,
    familyId: scope.path.family_id, profileId: scope.path.profile_id,
  })
  const query = useQuery({
    queryKey: [...key, type], queryFn: ({ signal }) => readCare(api, scope, signal),
    staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
  })
  const person = query.data?.person
  const readable = !!person && allowed(scope, person, 'routine.read')
  const routines = useQuery({
    queryKey: [...key, 'listRoutines'], enabled: readable,
    queryFn: ({ signal }) => {
      if (!person || !readable) throw new ApiError('permission')
      return listSchedules(api, person, signal)
    },
    staleTime: 0, gcTime: 0, refetchOnWindowFocus: true,
  })
  const submitting = useRef(false)
  const [revision, setRevision] = useState(0)
  const mutation = useMutation({
    retry: false, gcTime: 0, networkMode: 'always',
    mutationFn: async (entry: Entry) => {
      if (!query.data || query.isFetching || (me.active_demo && Date.parse(me.active_demo.expires_at) <= Date.now())) {
        throw new ApiError('permission')
      }
      if ('item' in entry) {
        const item = entry.item
        if ('task_id' in item) {
          if (!query.data.tasks?.items.includes(item)) throw new ApiError('conflict')
        } else if (!routines.data?.includes(item)) throw new ApiError('conflict')
      }
      await saveCare(api, scope, query.data.person, entry)
    },
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: key })
      setRevision(n => n + 1)
    },
  })
  const busy = mutation.isPending || query.isFetching
  function submit(entry: Entry) {
    if (submitting.current || busy) return
    submitting.current = true
    mutation.mutate(entry, { onSettled: () => { submitting.current = false } })
  }
  const invalid = mutation.error instanceof ApiError && mutation.error.status === 422
  const failure = mutation.error ?? query.error
  const denied = failure instanceof ApiError && (failure.kind === 'permission' || [401, 403, 404].includes(failure.status ?? 0))
  const error = denied ? 'We couldn’t verify access to this profile.'
    : mutation.error instanceof ApiError && mutation.error.status === 409 ? 'This schedule or task changed. Refresh before making a new change.'
    : mutation.error && !invalid ? 'We couldn’t confirm the update. Refresh and check the record before trying again.'
    : query.error || query.isPaused ? 'We couldn’t load the care records. Check your connection and try again.' : undefined
  const schedules = person && readable ? (
    routines.isError ? <Alert announcement="status" variant="warning"
      action={<Button onClick={() => void routines.refetch()}>Retry schedules</Button>}>Routine schedules are unavailable.</Alert>
      : routines.data ? <RoutinePanel key={revision} items={routines.data} scope={scope} person={person}
          save={submit} busy={busy || routines.isFetching} />
      : <div role="status"><span className="sr-only">Loading routines…</span><Skeleton shape="card" /></div>
  ) : null
  return <ProfileView type={type} Details={Details} me={me} logout={logout} data={error ? undefined : query.data}
    loading={query.isPending && !error} error={error} busy={busy} schedules={schedules} invalid={invalid}
    saved={mutation.isSuccess} save={submit} />
}

export type ViewProps = {
  me: Me
  data?: CareData
  logout: () => void
  loading?: boolean
  error?: string
  saved?: boolean
  schedules?: ReactNode
  invalid?: boolean
  busy?: boolean
  save?: (entry: Entry) => void
  reset?: () => void
}

export function ProfileView({ type, Details, me, data, logout, loading, error, reset, invalid, ...actions }: ViewProps & Variant) {
  const scope = data && profileScope(me, data.person.profile_id, type)
  const visible = data && scope && allowed(scope, data.person, 'profile.read') && !loading && !error
  return (
    <AppLayout me={me} title={type === 'baby' ? 'BabyCare' : 'ElderCare'} profiles={visible ? [data.person] : []} onLogout={logout}>
      {invalid && <Alert variant="warning" announcement="status">The update was rejected. Check the values and assignment before submitting again.</Alert>}
      {loading ? <div role="status"><span className="sr-only">Loading care records…</span><Skeleton shape="card" /></div>
        : !visible || !scope || !data ? <Alert variant="warning" announcement="status"
          action={<Button onClick={reset ?? (() => window.location.reload())}>Refresh</Button>}>
          {error ?? 'Profile unavailable.'}
        </Alert> : <Details scope={scope} data={data} {...actions} />}
    </AppLayout>
  )
}
