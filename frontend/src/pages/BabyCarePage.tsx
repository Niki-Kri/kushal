import { useState } from 'react'
import { Baby, CalendarCheck, ChartColumn, History, NotebookPen } from 'lucide-react'
import { TaskActions } from '../components/care/RoutineForms'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Input } from '../components/common/Input'
import { localDay } from '../services/dashboard'
import { allowed, canRecord, type Entry } from '../services/profileCare'
import type { Observation } from '../types/api'
import { ProfileCarePage, ProfileView, type DetailsProps, type PageProps, type ViewProps } from './ProfileCarePage'

export default function BabyCarePage(props: PageProps) {
  return <ProfileCarePage {...props} type="baby" Details={Details} />
}

export function BabyView(props: ViewProps) {
  return <ProfileView {...props} type="baby" Details={Details} />
}

const options = [
  ['feeding_event', 'Feeding · volume unknown'],
  ['feeding_ml', 'Feeding · measured volume'],
  ['sleep_minutes', 'Sleep'],
  ['diaper_change', 'Diaper change'],
  ['caregiver_note', 'Caregiver note'],
] as const

function ObservationForm({ save, busy }: Pick<DetailsProps, 'save' | 'busy'>) {
  const [index, setIndex] = useState(0)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState('')
  const kind = options[index][0]
  const note = kind === 'caregiver_note'
  const volume = kind === 'feeding_ml'
  const reset = () => { setDraft(''); setError('') }
  return (
    <Card as="section">
      <h3 className="flex items-center gap-2"><NotebookPen aria-hidden />Add an observation</h3>
      <form className="grid min-w-0 gap-4" onSubmit={e => {
        e.preventDefault()
        if (!save || busy) return
        let entry: Entry
        if (kind === 'feeding_event' || kind === 'diaper_change') {
          entry = { kind }
        } else if (kind === 'caregiver_note') {
          if (!draft.trim()) return setError('Enter a note.')
          entry = { kind, value: draft.trim() }
        } else {
          const value = Number(draft)
          if (volume && (!/^\d*\.?\d+$/.test(draft) || !Number.isFinite(value) || value <= 0)) {
            return setError('Enter a volume above zero or choose volume unknown.')
          }
          if (!volume && (!/^\d+$/.test(draft) || !Number.isSafeInteger(value))) {
            return setError('Enter whole minutes, including zero.')
          }
          entry = { kind, value }
        }
        save(entry)
        reset()
      }}>
        <label className="grid min-w-0 gap-2 font-semibold">Observation
          <select className="min-h-12 w-full min-w-0 rounded-control border border-muted px-3 font-normal"
            value={kind} disabled={busy} onChange={e => { setIndex(e.target.selectedIndex); reset() }}>
            {options.map(([value, title]) => <option key={value} value={value}>{title}</option>)}
          </select>
        </label>
        {(volume || note || kind === 'sleep_minutes') &&
          <Input label={note ? 'Note' : volume ? 'Volume (ml)' : 'Sleep (minutes)'}
            required inputMode={note ? 'text' : volume ? 'decimal' : 'numeric'}
            helperText={note ? 'Up to 500 characters.' : undefined} maxLength={note ? 500 : undefined}
            disabled={!save || busy} value={draft} error={error}
            onChange={e => { setDraft(e.target.value); setError('') }} />}
        {kind === 'feeding_event' && <p className="text-base text-muted">Records one feeding without an amount.</p>}
        <Button type="submit" size="lg" disabled={!save || busy}>Record now</Button>
      </form>
    </Card>
  )
}

function describe(item: Observation) {
  switch (item.observation_type) {
    case 'feeding_ml': return 'Feeding · ' + item.value + ' ml'
    case 'feeding_event': return 'Feeding · volume unknown'
    case 'sleep_minutes': return 'Sleep · ' + item.value + ' min'
    case 'diaper_change': return 'Diaper change'
    case 'caregiver_note': return item.value
  }
}

function Trend({ items, date, timezone }: { items: Observation[]; date: string; timezone: string }) {
  const [metric, setMetric] = useState('Feedings')
  const days = Array.from({ length: 7 }, (_, index) => {
    const day = new Date(date + 'T00:00:00Z')
    day.setUTCDate(day.getUTCDate() - 6 + index)
    const iso = day.toISOString().slice(0, 10)
    const records = items.filter(o => localDay(timezone, new Date(o.occurred_at)) === iso)
    const matching = records.filter(o => metric === 'Feedings' ? o.observation_type.startsWith('feeding_')
      : o.observation_type === (metric === 'Sleep (min)' ? 'sleep_minutes' : 'diaper_change'))
    const value = matching.length ? matching.reduce((sum, o) =>
      sum + (o.observation_type === 'sleep_minutes' ? o.value : 1), 0) : null
    return { iso, value }
  })
  const scale = Math.max(1, ...days.map(day => day.value ?? 0))
  return (
    <Card as="section">
      <h3 className="flex items-center gap-2"><ChartColumn aria-hidden />Seven-day record</h3>
      <select aria-label="Chart metric" className="min-h-11 rounded-control border border-muted px-3"
        value={metric} onChange={e => setMetric(e.target.value)}>
        <option>Feedings</option><option>Sleep (min)</option><option>Diaper changes</option>
      </select>
      <ol className="flex items-end gap-1 text-center text-sm" aria-label={metric}>
        {days.map(({ iso, value }) => (
          <li key={iso} className="flex min-w-0 flex-1 flex-col gap-2">
            <div className="flex h-28 flex-col items-center justify-end gap-1 border-b border-sage">
              {value === null ? <span aria-label="No record">—</span> : <>
                <strong>{value}</strong>
                <span className="rounded-control bg-brand" style={{ width: '65%', maxWidth: 32, height: 80 * value / scale }} />
              </>}
            </div>
            <time dateTime={iso} className="text-muted">{iso.slice(-2)} <span className="sr-only">{iso.slice(0, 7)}</span></time>
          </li>
        ))}
      </ol>
      <p className="text-sm text-muted">Days of the month in {timezone}. A dash means no matching record in this view. Missing records don’t establish missed care.</p>
    </Card>
  )
}

function Details({ data, scope, schedules, save, busy, saved }: DetailsProps) {
  const { person, date } = data
  const tasks = allowed(scope, person, 'task.read') ? data.tasks : undefined
  const log = allowed(scope, person, 'observation.read') ? data.log : undefined
  const stamp = (iso: string) => <time dateTime={iso}>{new Date(iso).toLocaleString('en-IN', {
    timeZone: person.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit',
  })}</time>
  return (
    <div className="grid min-w-0 gap-6">
      <section className="relative isolate overflow-hidden rounded-card shadow-card">
        <img src="/images/dashboard/baby-dashboard.webp" alt="" className="absolute inset-0 -z-10 size-full object-cover object-right" />
        <div className="bg-linear-to-r from-canvas via-canvas/95 via-60% to-transparent p-6 sm:p-9 sm:via-45%">
          <div className="max-w-[66%]">
            <p className="flex items-center gap-2 text-sm font-semibold text-brand"><Baby size={18} aria-hidden />{save ? 'Daily care' : 'Fictional snapshot'}</p>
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
          {canRecord(scope, person) && <ObservationForm save={save} busy={busy} />}
          {tasks && <Card as="section">
            <h3 className="flex items-center gap-2"><CalendarCheck aria-hidden />Scheduled tasks</h3>
            {!tasks.items.length && <p>No tasks listed for this day.</p>}
            {tasks.items.map(t => (
              <div key={t.task_id} className="grid gap-3 border-t border-sage/40 pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div><p className="font-semibold">{t.routine_summary.title}</p>{stamp(t.due_at)}</div>
                  <Badge variant={t.status === 'unconfirmed' ? 'warning' : 'default'} className="capitalize">{t.status}</Badge>
                </div>
                <TaskActions key={t.version} item={t} scope={scope} person={person} busy={busy} save={save} />
              </div>
            ))}
            {tasks.next_cursor && <p>Only the first page of tasks is shown.</p>}
          </Card>}
          {schedules}
        </div>
        {log && <div className="grid min-w-0 gap-5">
          {log.items.length > 0 && <Trend items={log.items} date={date} timezone={person.timezone} />}
          <Card as="section">
            <h3 className="flex items-center gap-2"><History aria-hidden />Recent observations</h3>
            {!log.items.length && <EmptyState headingAs="h4" title="No observations recorded" />}
            {(log.next_cursor || log.items.length > 10) && <p>Showing the ten most recent records.</p>}
            <ol className="grid gap-3">
              {log.items.slice(0, 10).map(o => <li key={o.observation_id} className="border-t border-sage/40 pt-3">
                <p className="font-semibold">{describe(o)}</p>
                <p className="text-base text-muted">{stamp(o.occurred_at)} · {o.source === 'simulated' ? 'Fictional simulation' : o.source}</p>
              </li>)}
            </ol>
            {log.items.length > 0 && !log.items.some(o =>
              o.observation_type === 'diaper_change' && localDay(person.timezone, new Date(o.occurred_at)) === date) &&
              <Alert>No diaper change is logged for this date. If one happened, check whether it needs recording.</Alert>}
          </Card>
        </div>}
      </div>
    </div>
  )
}
