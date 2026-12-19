import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { CalendarCheck } from 'lucide-react'
import '../index.css'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { RoutineEditor, SkipForm } from '../components/care/RoutineForms'
import { fictionalFixtures } from '../services/mock'

// Component samples only. No auth context, delegated grants or write callbacks.
export function RoutinePreview() {
  const [edit, setEdit] = useState(true)
  const fixture = fictionalFixtures.meera
  const item = fixture.sunitaRoutines.items[0]
  const task = fixture.tasks.items[0]
  return (
    <main className="mx-auto grid max-w-6xl gap-6 px-gutter py-8">
      <header className="flex flex-wrap items-center justify-between gap-4">
        <img src="/images/branding/kushal-logo.png" alt="KUSHAL" width="156" height="52" />
        <Badge variant="warning">Fictional preview · No writes</Badge>
      </header>
      <section className="relative isolate overflow-hidden rounded-card shadow-card">
        <img src="/images/dashboard/dashboard-welcome.webp" alt="" className="absolute inset-0 -z-10 size-full object-cover object-right" />
        <div className="bg-linear-to-r from-canvas via-canvas/95 via-60% to-transparent p-6 sm:p-9">
          <h1 className="max-w-[70%] font-serif text-4xl font-normal sm:text-5xl">Routines &amp; tasks</h1>
          <p className="mt-3 max-w-[66%] text-muted">Try the forms with fictional details. Checks run locally and nothing is saved.</p>
        </div>
      </section>
      <div className="grid items-start gap-6" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 26rem), 1fr))' }}>
        <Card as="section">
          <div className="flex flex-wrap gap-2">
            <Button variant={edit ? 'secondary' : 'primary'} aria-pressed={!edit} onClick={() => setEdit(false)}>Create</Button>
            <Button variant={edit ? 'primary' : 'secondary'} aria-pressed={edit} onClick={() => setEdit(true)}>Edit</Button>
          </div>
          <RoutineEditor key={String(edit)} timezone={item.timezone} item={edit ? item : undefined}
            subject={fixture.me.user.user_id} />
        </Card>
        <Card as="section">
          <h2 className="flex items-center gap-2 text-xl"><CalendarCheck aria-hidden />{task.routine_summary.title}</h2>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <time dateTime={task.due_at}>{new Date(task.due_at).toLocaleString('en-IN', {
              timeZone: item.timezone, day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
            })}</time>
            <Badge variant="warning">Unconfirmed</Badge>
          </div>
          <Button disabled>Confirm check-in</Button>
          <p className="border-t border-sage/40 pt-4 text-muted">Skipping a task requires a reason. It won’t change future reminders.</p>
          <SkipForm item={task} />
        </Card>
      </div>
    </main>
  )
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(<RoutinePreview />)
}
