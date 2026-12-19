import { useState } from 'react'
import { CalendarCheck, Footprints, HeartHandshake, NotebookPen, Phone } from 'lucide-react'
import { TaskActions } from '../components/care/RoutineForms'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Input } from '../components/common/Input'
import { allowed, canRecord } from '../services/profileCare'
import type { Observation, TaskOccurrence } from '../types/api'
import { ProfileCarePage, ProfileView, type DetailsProps, type PageProps, type ViewProps } from './ProfileCarePage'

export default function ElderCarePage(props: PageProps) {
  return <ProfileCarePage {...props} type="elderly" Details={Details} />
}

export function ElderView(props: ViewProps) {
  return <ProfileView {...props} type="elderly" Details={Details} />
}

function describe(o: Observation) {
  switch (o.observation_type) {
    case 'activity_steps': return o.value.toLocaleString('en-IN') + ' steps'
    case 'sleep_minutes': return o.value + ' minutes of sleep'
    case 'check_in': return 'Check-in recorded'
    case 'caregiver_note': return o.value
  }
}

function Details({ data, scope, schedules, busy, saved, save }: DetailsProps) {
  const { person, date } = data
  const tasks = allowed(scope, person, 'task.read') ? data.tasks : undefined
  const log = allowed(scope, person, 'observation.read') ? data.log : undefined
  const [kind, setKind] = useState<'activity_steps' | 'caregiver_note'>('activity_steps')
  const [draft, setDraft] = useState('')
  const [issue, setIssue] = useState('')
  const record = canRecord(scope, person)
  const steps = kind === 'activity_steps'
  const stamp = (value: string) => <time dateTime={value}>{new Date(value).toLocaleString('en-IN', {
    timeZone: person.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })}</time>
  const checkIns = tasks?.items.filter(t => t.routine_summary.routine_type === 'check_in') ?? []
  const reminders = tasks?.items.filter(t => t.routine_summary.routine_type !== 'check_in') ?? []
  function reminder(t: TaskOccurrence) {
    return (
      <div key={t.task_id} className="grid gap-3 border-t border-sage/40 pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><p className="text-lg font-semibold">{t.routine_summary.title}</p>
            <p className="text-muted">{stamp(t.due_at)}</p></div>
          <Badge variant={t.status === 'completed' ? 'success' : t.status === 'unconfirmed' ? 'warning' : 'default'}>
            {{ pending: 'Pending', skipped: 'Skipped', completed: 'Completed', unconfirmed: 'Unconfirmed' }[t.status]}
          </Badge>
        </div>
        <TaskActions key={t.version} item={t} scope={scope} person={person} busy={busy} save={save} />
      </div>
    )
  }
  return (
    <div className="grid min-w-0 gap-6">
      <section className="relative isolate overflow-hidden rounded-card shadow-card">
        <img src="/images/dashboard/elder-dashboard.webp" alt="" className="absolute inset-0 -z-10 size-full object-cover object-right" />
        <div className="bg-linear-to-r from-canvas via-canvas/95 via-60% to-transparent p-6 sm:p-9 sm:via-45%">
          <div className="max-w-[66%]">
            <p className="text-sm font-semibold text-brand">{save ? 'Daily care' : 'Fictional snapshot'}</p>
            <h2 className="my-2 font-serif text-5xl font-normal">{person.display_name}</h2>
            <p className="text-muted">{new Date(date + 'T00:00:00Z').toLocaleDateString('en-IN', {
              timeZone: 'UTC', day: 'numeric', month: 'long', year: 'numeric',
            })} · {person.timezone}</p>
          </div>
        </div>
      </section>
      {!save && <p className="text-muted">Preview only. Recording and confirmation are disabled.</p>}
      {busy && <p role="status">Updating care records…</p>}
      {saved && <Alert variant="success" announcement="status">Update recorded.</Alert>}
      <div className="grid items-start gap-6 xl:grid-cols-2">
        <div className="grid min-w-0 gap-5">
          {(tasks || record) && <Card as="section">
            <h3 className="flex items-center gap-2"><HeartHandshake aria-hidden />Daily check-in</h3>
            {checkIns.map(reminder)}
            {!checkIns.length && !tasks?.next_cursor && record && <Button size="lg" disabled={busy || !save}
              onClick={() => save?.({ kind: 'check_in' })}>Record a check-in now</Button>}
            {!checkIns.length && (!record || tasks?.next_cursor) && <p>No check-in in the displayed schedule.</p>}
            <p className="text-base text-muted">An unconfirmed check-in means confirmation hasn’t been recorded. It doesn’t mean care was missed.</p>
          </Card>}
          {tasks && <Card as="section">
            <h3 className="flex items-center gap-2"><CalendarCheck aria-hidden />Routine reminders</h3>
            {reminders.map(reminder)}
            {!reminders.length && <p>No other reminders in this view.</p>}
            {tasks.next_cursor && <p>Only the first page of today’s tasks is shown.</p>}
            <p className="text-base text-muted">Confirm only what happened. Medication reminders record self-reports only.</p>
          </Card>}
          {schedules}
          <Card as="section" variant="soft">
            <h3 className="flex items-center gap-2"><Phone aria-hidden size={20} />Contact</h3>
            <p>{person.contact ?? 'No contact details are available to you.'}</p>
          </Card>
        </div>
        <div className="grid min-w-0 gap-5">
          {record && <Card as="section">
            <h3 className="flex items-center gap-2"><NotebookPen aria-hidden size={20} />Add an observation</h3>
            <form className="grid gap-4" onSubmit={e => {
              e.preventDefault()
              if (!save || busy) return
              if (steps && (!/^\d+$/.test(draft) || !Number.isSafeInteger(Number(draft)))) {
                setIssue('Enter a whole number of steps, including zero.')
                return
              }
              if (!draft.trim()) { setIssue('Enter a note.'); return }
              save(steps ? { kind, value: Number(draft) } : { kind, value: draft.trim() })
              setDraft('')
            }}>
              <label className="grid gap-2 font-semibold">Observation
                <select value={kind} className="min-h-12 rounded-control border border-muted px-3 font-normal"
                  onChange={e => {
                    setKind(e.target.value === 'activity_steps' ? 'activity_steps' : 'caregiver_note')
                    setDraft('')
                    setIssue('')
                  }}>
                  <option value="activity_steps">Activity</option><option value="caregiver_note">Caregiver note</option>
                </select>
              </label>
              <Input label={steps ? 'Steps' : 'Note'} inputMode={steps ? 'numeric' : 'text'} required
                value={draft} maxLength={steps ? undefined : 500} error={issue} disabled={!save || busy}
                helperText={steps ? 'Record an observed count now. Leave unknown counts unrecorded.' : 'Up to 500 characters.'}
                onChange={e => { setDraft(e.target.value); setIssue('') }} />
              <Button type="submit" disabled={!save || busy}>Record now</Button>
            </form>
          </Card>}
          {log && <Card as="section">
            <h3 className="flex items-center gap-2"><Footprints aria-hidden size={20} />Recent activity</h3>
            {!log.items.length && <EmptyState headingAs="h4" title="No observations recorded" />}
            <ol className="grid gap-3">
              {log.items.map(o => <li key={o.observation_id} className="border-t border-sage/40 pt-3">
                <p className="font-semibold">{describe(o)}</p>
                <p className="text-base text-muted">{stamp(o.occurred_at)} · {o.source === 'simulated' ? 'Fictional simulation' : o.source}</p>
              </li>)}
            </ol>
            {log.next_cursor && <p>Showing recent observations only.</p>}
          </Card>}
        </div>
      </div>
    </div>
  )
}
