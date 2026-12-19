import { useState } from 'react'
import { CalendarDays, CalendarCheck, Plus } from 'lucide-react'
import { Button } from '../common/Button'
import { Card } from '../common/Card'
import { Input } from '../common/Input'
import { Alert } from '../common/Alert'
import { canAct, canManage, type Entry, type Scope } from '../../services/profileCare'
import { schedule } from '../../services/routines'
import type { CareProfile, Routine, TaskOccurrence } from '../../types/api'

const days = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
type Controls = { busy?: boolean; save?: (entry: Entry) => void }
type Context = Controls & { scope: Scope; person: CareProfile }

export function RoutineEditor({ item, timezone, subject, busy, save, cancel }: Controls & {
  item?: Routine; timezone: string; subject?: string; cancel?: () => void
}) {
  const [message, setMessage] = useState('')
  const [valid, setValid] = useState(false)
  return (
    <form onChange={() => setMessage('')} onSubmit={event => {
      event.preventDefault()
      if (busy) return
      const form = new FormData(event.currentTarget)
      const field = (key: string) => String(form.get(key) ?? '').trim()
      const grace = field('grace')
      const assigned = field('assignment')
      const result = schedule.safeParse({
        title: field('title'), routine_type: field('type'), local_time: field('time'), timezone,
        weekdays: form.getAll('days').map(Number), grace_minutes: /^\d+$/.test(grace) ? Number(grace) : NaN,
        assigned_user_id: assigned === 'keep' ? item?.assigned_user_id : assigned === 'self' ? subject : null,
      })
      setValid(result.success)
      if (!result.success) {
        const issue = result.error.issues[0]
        const labels: Record<string, string> = {
          title: 'Enter a routine title.', routine_type: 'Enter a routine type.',
          grace_minutes: 'Enter whole minutes, including zero.',
        }
        setMessage(labels[String(issue.path[0])] ?? issue.message)
        return
      }
      if (!save) return setMessage('Valid preview. No changes were sent.')
      if (item) save({ kind: 'updateRoutine', item, body: result.data })
      else save({ kind: 'createRoutine', body: result.data })
    }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-4">
        <legend className="mb-3 text-xl font-semibold text-brand">{item ? 'Edit routine' : 'New routine'}</legend>
        <Input label="Routine title" name="title" required defaultValue={item?.title} />
        <Input label="Routine type" name="type" required defaultValue={item?.routine_type} />
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-1 2xl:grid-cols-2">
          <Input label="Local time" name="time" type="time" required defaultValue={item?.local_time} helperText={timezone} />
          <Input label="Grace period (minutes)" name="grace" type="number" min={0} step={1} required
            defaultValue={item?.grace_minutes} helperText="Time allowed after the reminder." />
        </div>
        <fieldset>
          <legend className="mb-2 font-semibold">Repeat on at least one day</legend>
          <div className="flex flex-wrap gap-2">
            {days.map((day, i) => (
              <label key={day} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-control border border-sage px-3 text-base has-checked:bg-surface-soft">
                <input type="checkbox" name="days" value={i + 1} defaultChecked={item?.weekdays.includes(i + 1)} />{day}
              </label>
            ))}
          </div>
        </fieldset>
        <label className="grid gap-2 font-semibold">Assignment
          <select className="min-h-12 rounded-control border border-muted px-3 font-normal" name="assignment"
            defaultValue={item?.assigned_user_id ? 'keep' : 'none'}>
            {item?.assigned_user_id && <option value="keep">Keep current assignment</option>}
            <option value="none">Unassigned</option>
            {subject && subject !== item?.assigned_user_id && <option value="self">Assign to me</option>}
          </select>
        </label>
        {item && <p className="text-base text-muted">Edits apply to future reminders. Past records stay unchanged.</p>}
        {message && <Alert announcement="status" variant={valid ? 'success' : 'warning'}>{message}</Alert>}
        <div className="flex flex-wrap gap-2">
          <Button type="submit">{save ? 'Save routine' : 'Check preview'}</Button>
          {cancel && <Button variant="ghost" onClick={cancel}>Cancel</Button>}
        </div>
      </fieldset>
    </form>
  )
}

export function RoutinePanel({ items, scope, person, save, busy }: Context & { items: Routine[] }) {
  const [editing, setEditing] = useState<Routine | 'new'>()
  const [stopping, setStopping] = useState<Routine>()
  const manage = canManage(scope, person)
  return (
    <Card as="section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="flex items-center gap-2"><CalendarDays aria-hidden />Routine schedules</h3>
        {manage && !editing && !stopping && <Button size="sm" leadingIcon={Plus} disabled={busy}
          onClick={() => setEditing('new')}>New routine</Button>}
      </div>
      {manage && editing ? <RoutineEditor item={editing === 'new' ? undefined : editing}
        subject={scope.member.user_id} timezone={person.timezone} save={save} busy={busy} cancel={() => setEditing(undefined)} />
        : manage && stopping ? <Alert variant="warning" announcement="status" action={
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" disabled={busy || !save}
              onClick={() => save?.({ kind: 'deactivateRoutine', item: stopping })}>Deactivate routine</Button>
            <Button variant="ghost" disabled={busy} onClick={() => setStopping(undefined)}>Cancel</Button>
          </div>
        }>Stop future reminders for “{stopping.title}”? Existing history will remain.</Alert>
        : <>
          {!items.length && <p>No routines to display.</p>}
          {items.map(item => <div key={item.routine_id} className="grid gap-2 border-t border-sage/40 pt-3">
            <p className="font-semibold">{item.title}{!item.active && ' · Inactive'}</p>
            <p className="text-base text-muted">{item.weekdays.map(n => days[n - 1]).join(', ')} · {item.local_time} ({item.timezone})</p>
            {manage && item.active && <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" disabled={busy} onClick={() => setEditing(item)}>Edit</Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={() => setStopping(item)}>Deactivate</Button>
            </div>}
          </div>)}
        </>}
    </Card>
  )
}

export function SkipForm({ item, save, busy, cancel }: Controls & { item: TaskOccurrence; cancel?: () => void }) {
  const [note, setNote] = useState('')
  const [message, setMessage] = useState('')
  return (
    <form className="grid gap-3" onSubmit={e => {
      e.preventDefault()
      if (busy) return
      if (!note.trim()) return setMessage('Enter a reason for skipping this task.')
      if (!save) return setMessage('Valid preview. No changes were sent.')
      save({ kind: 'skip', item, note: note.trim() })
    }}>
      <Input label="Reason for skipping" required disabled={busy} value={note}
        onChange={e => { setNote(e.target.value); setMessage('') }} />
      {message && <p role="status">{message}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={busy}>{save ? 'Confirm skip' : 'Check preview'}</Button>
        {cancel && <Button variant="ghost" disabled={busy} onClick={cancel}>Cancel</Button>}
      </div>
    </form>
  )
}

export function TaskActions({ item, scope, person, save, busy }: Context & { item: TaskOccurrence }) {
  const [skipping, setSkipping] = useState(false)
  const skip = canAct(scope, person, item, 'skip')
  if (skipping && skip) return <SkipForm item={item} save={save} busy={busy} cancel={() => setSkipping(false)} />
  return <>
    {canAct(scope, person, item, 'complete') &&
      <Button disabled={busy || !save} size="lg" leadingIcon={CalendarCheck}
        onClick={() => save?.({ kind: 'task', item })}>
        {item.routine_summary.routine_type === 'check_in' ? 'Confirm check-in' : 'Confirm completion'}
      </Button>}
    {skip && <Button variant="outline" disabled={busy || !save} onClick={() => setSkipping(true)}>Skip task</Button>}
  </>
}
