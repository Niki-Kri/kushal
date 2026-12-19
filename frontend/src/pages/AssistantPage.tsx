import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, BookOpen, ShieldCheck } from 'lucide-react'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Skeleton } from '../components/common/Skeleton'
import { AppLayout } from '../components/layout/AppLayout'
import type { AuthState } from '../contexts/AuthContext'
import type { AssistantResponse, CareProfile, Family, Me } from '../types/api'
import { ApiError } from '../services/api'
import { listFamilies, listProfiles, ownMembership } from '../services/family'
import { askAssistant, canAsk, questions, type Language, type Question } from '../services/assistant'
import { queryKeys } from '../utils/queryKeys'

type Session = Extract<AuthState, { status: 'authenticated' }>
type Ask = (p: CareProfile, q: Question, language: Language, signal: AbortSignal) => Promise<AssistantResponse>
const select = 'mt-2 block min-h-12 w-full rounded-control border border-muted/40 bg-surface px-3 font-normal'
const policy = { gcTime: 0, staleTime: 0, retry: false, refetchOnWindowFocus: true }

export default function AssistantPage({ session, logout }: { session: Session; logout: () => void }) {
  const { me, api } = session
  const [chosen, choose] = useState<string>()
  const [now, tick] = useState(Date.now)
  const expiry = me.active_demo ? Date.parse(me.active_demo.expires_at) : null
  const expired = expiry !== null && now >= expiry
  useEffect(() => {
    if (expiry === null || expired) return
    const timer = setTimeout(() => tick(Date.now()), Math.min(2147483647, expiry - Date.now()))
    return () => clearTimeout(timer)
  }, [expiry, expired, now])
  const scope = { mode: api.mode, accountId: me.user.user_id, familyId: null, profileId: null, demo: me.active_demo }
  const families = useQuery({
    ...policy, queryKey: [...queryKeys.scope(scope), 'listFamilies'], enabled: !expired,
    queryFn: ({ signal }) => listFamilies(api, me, signal),
  })
  const groups = families.data?.filter(f => ownMembership(me, f.family_id)?.profile_grants.some(g =>
    g.permissions.includes('assistant.use') && g.permissions.includes('profile.read'))) ?? []
  const familyId = chosen ?? groups[0]?.family_id ?? null
  const actor = familyId && groups.some(f => f.family_id === familyId) ? ownMembership(me, familyId) : undefined
  const key = queryKeys.scope({ ...scope, familyId })
  const profiles = useQuery({
    ...policy, queryKey: [...key, 'assistantProfiles'], enabled: !!actor && !expired && families.isSuccess,
    queryFn: async ({ signal }) => {
      if (!actor) throw new ApiError('permission')
      return (await listProfiles(api, actor, signal)).filter(p => canAsk(me, p))
    },
  })
  const loading = families.isFetching || profiles.isFetching
  const error = expired || (chosen && !actor && families.isSuccess) ? 'Access could not be verified. Refresh your session.'
    : families.isError || profiles.isError || families.isPaused || profiles.isPaused ? 'Profiles are unavailable. Refresh to try again.'
    : api.mode !== 'real' ? 'The local snapshot does not support assistant requests.' : undefined
  return <AssistantView key={JSON.stringify(key)} me={me} logout={logout} groups={error ? [] : groups}
    familyId={familyId} choose={choose} profiles={error || loading ? [] : profiles.data ?? []}
    loading={loading} error={error} ask={(p, q, lang, signal) => askAssistant(api, me, p, q, lang, signal)} />
}

type Props = {
  me: Me; logout: () => void; groups: Family[]; familyId: string | null; choose: (id: string) => void
  profiles: CareProfile[]; loading?: boolean; error?: string; ask: Ask
}

export function AssistantView({ me, logout, groups, familyId, choose, profiles, loading, error, ask }: Props) {
  const [selected, set] = useState<string>()
  const [language, change] = useState<Language>(me.user.preferred_language === 'hi' ? 'hi' : 'en')
  const people = profiles.filter(p => p.family_id === familyId && canAsk(me, p))
  const person = selected ? people.find(p => p.profile_id === selected) : people[0]
  return <AppLayout title="Care Assistant" me={me} profiles={people} onLogout={logout}>
    <div className="mx-auto grid w-full min-w-0 max-w-4xl gap-5">
      <Card variant="soft">
        <div className="grid grid-cols-1 items-center gap-3 sm:grid-cols-[1fr_9rem]">
          <div className="grid gap-2">
            <Badge icon={ShieldCheck} className="w-fit" variant="brand">Read-only</Badge>
            <h2 className="font-serif text-4xl font-normal">CareVoice</h2>
            <p>Ask about shared records for one person at a time.</p>
          </div>
          <img src="/images/assistant/kushal-assistant.png" alt="" width="144" height="144" className="hidden w-full object-contain sm:block" />
        </div>
      </Card>
      <p className="text-sm text-muted">CareVoice cannot diagnose, advise on medication, change records or contact help.
        For urgent concerns, contact local emergency services immediately. Do not wait for a reply.</p>
      {error ? <Alert variant="warning" announcement="status">{error}</Alert> : loading ?
        <div role="status"><span className="sr-only">Checking access</span><Skeleton className="h-48" /></div> :
        <>
          <div className="grid min-w-0 gap-4 text-sm font-semibold sm:grid-flow-col sm:auto-cols-fr">
            {groups.length > 1 && <label>Family<select className={select} value={familyId ?? ''} onChange={e => choose(e.target.value)}>
              {groups.map(f => <option key={f.family_id} value={f.family_id}>{f.name}</option>)}
            </select></label>}
            {people.length > 0 && <label>Care profile<select className={select} value={person?.profile_id ?? ''} onChange={e => set(e.target.value)}>
              {!person && <option value="">Choose a profile</option>}
              {people.map(p => <option key={p.profile_id} value={p.profile_id}>{p.display_name}</option>)}
            </select></label>}
            <label>Preferred answer language<select className={select} value={language} onChange={e => change(e.target.value === 'hi' ? 'hi' : 'en')}>
              <option value="en">English</option><option value="hi" lang="hi">हिन्दी</option>
            </select></label>
          </div>
          {person ? <Conversation key={person.profile_id + language} me={me} person={person} language={language} ask={ask} />
            : <EmptyState title="No profile selected" description="Choose a profile with shared assistant access." />}
        </>}
    </div>
  </AppLayout>
}

type Turn = { question: string; reply?: AssistantResponse; error?: string }

function Conversation({ me, person, language, ask }: { me: Me; person: CareProfile; language: Language; ask: Ask }) {
  const [turns, set] = useState<Turn[]>([])
  const [denied, block] = useState(false)
  const active = useRef<AbortController | null>(null)
  useEffect(() => () => { active.current?.abort() }, [])
  const current = turns.at(-1)
  const busy = !!current && !current.reply && !current.error
  const choices = questions.filter(q => canAsk(me, person, q.permission))

  async function submit(q: Question) {
    if (active.current || denied) return
    const controller = new AbortController()
    active.current = controller
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)])
    const question = q[language]
    const history = turns.slice(-4)
    set([...history, { question }])
    try {
      const reply = await ask(person, q, language, signal)
      signal.throwIfAborted()
      set([...history, { question, reply }])
    } catch (error) {
      if (controller.signal.aborted) return
      if (error instanceof ApiError && (error.kind === 'permission' || [401, 403, 404].includes(error.status ?? 0))) {
        set([])
        block(true)
      } else {
        set([...history, { question, error: signal.aborted ? 'Request timed out. No answer was received.'
          : 'No verified answer is available. Try again later.' }])
      }
    } finally {
      if (active.current === controller) active.current = null
    }
  }

  if (denied) return <Alert variant="warning" announcement="status">Access could not be verified. Refresh your session.</Alert>
  if (!choices.length) return <EmptyState title="No supported records are shared for questions" />
  return <Card>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="text-xl">Ask about {person.display_name}</h3>
      {!!turns.length && <Button variant="ghost" size="sm" onClick={() => {
        active.current?.abort()
        active.current = null
        set([])
      }}>{busy ? 'Cancel and clear' : 'Clear conversation'}</Button>}
    </div>
    <div className="grid min-w-0 grid-cols-1 gap-2 sm:grid-cols-2" lang={language}>
      {choices.map(q => <Button key={q.en} variant="outline" trailingIcon={ArrowUpRight}
        className="whitespace-normal text-left" disabled={busy} onClick={() => submit(q)}>{q[language]}</Button>)}
    </div>
    <p className="text-sm text-muted">Each question stands alone. Only the last five exchanges appear here.
      Changing profile or language clears them.</p>
    <div role="log" aria-label="Recent exchanges, newest first" className="grid min-w-0 gap-5">
      {turns.slice().reverse().map((turn, i) => <div key={turns.length - i} className="grid min-w-0 gap-3 border-t border-muted/20 pt-5">
        <p className="max-w-full justify-self-end rounded-card bg-brand px-4 py-3 text-surface" lang={language}>{turn.question}</p>
        {turn.error ? <Alert variant="warning">{turn.error}</Alert> : turn.reply ?
          <Reply reply={turn.reply} language={language} /> : <p>Checking shared records…</p>}
      </div>)}
    </div>
  </Card>
}

function Reply({ reply, language }: { reply: AssistantResponse; language: Language }) {
  if (reply.status !== 'answered') {
    const messages = {
      refused: 'This request was declined. For health questions, speak with a qualified clinician.',
      insufficient_information: 'There is not enough shared information to answer. A missing record does not mean care was missed.',
      unavailable: 'The assistant is temporarily unavailable. Please try again later.',
    }
    return <Alert>{messages[reply.status]}</Alert>
  }
  return <div className="grid min-w-0 gap-3 rounded-card bg-surface-soft p-4">
    <Badge className="w-fit">{reply.source === 'bedrock' ? 'Amazon Bedrock · AI answer' : 'Deterministic summary · AI unavailable'}</Badge>
    <p lang={language} className="whitespace-pre-wrap">{reply.answer}</p>
    {reply.limitations.map((line, i) => <p key={i} className="text-sm text-muted">{line}</p>)}
    <details>
      <summary className="cursor-pointer py-3 font-semibold text-brand">
        <BookOpen className="mr-2 inline" size={17} aria-hidden />Supporting records ({reply.references.length})
      </summary>
      <ul className="grid gap-2 text-sm">
        {reply.references.map((r, i) => <li key={i}><strong className="capitalize">{r.type}</strong> · <code className="break-all">{r.id}</code></li>)}
      </ul>
    </details>
  </div>
}
