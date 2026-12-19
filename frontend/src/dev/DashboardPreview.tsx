import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { Dashboard } from '../pages/DashboardPage'
import { fictionalFixtures } from '../services/mock'
import type { Summary } from '../services/dashboard'

const cases = ['Rahul', 'Meera', 'Loading', 'Empty', 'Error', 'Access denied'] as const
type Example = typeof cases[number]

// Fixed presentation snapshots only. Never mount AuthProvider or a protected page route here.
export function DashboardPreview() {
  const [example, setExample] = useState<Example>('Rahul')
  const [closed, setClosed] = useState(false)
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const view = example === 'Meera' ? fictionalFixtures.meera : fictionalFixtures.rahul
  const reset = () => {
    setExample('Rahul')
    setClosed(false)
    navigate('/dashboard', { replace: true })
  }
  if (closed || pathname !== '/dashboard') return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{closed ? 'Preview closed' : 'Dashboard preview only'}</h1>
        <p>This fictional preview is separate from your account.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )

  const summaries: Summary[] = example === 'Rahul' || example === 'Meera'
    ? view.profiles.items.map(profile => {
        const matches = (item: { profile_id: string }) => item.profile_id === profile.profile_id
        return {
          profile, date: '2026-12-18',
          tasks: { ...view.tasks, items: view.tasks.items.filter(matches) },
          timeline: { ...view.timeline, items: view.timeline.items.filter(matches) },
          // The supplied actionable count is family-wide. Only the single alert's profile can use it.
          alerts: view.alerts.items.every(matches) ? view.alerts : undefined,
          weather: { availability: 'unavailable', location_scope: 'outdoor', reading: null },
        }
      }) : []
  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
        <label htmlFor="example">Fictional dashboard preview</label>
        <select id="example" value={example} className="min-h-11 rounded-control bg-surface px-4 text-ink"
          onChange={e => setExample(cases[e.target.selectedIndex])}>
          {cases.map(name => <option key={name}>{name}</option>)}
        </select>
      </div>
      <Dashboard me={view.me} summaries={summaries} preview loading={example === 'Loading'}
        error={example === 'Error' ? 'request' : example === 'Access denied' ? 'access' : undefined}
        refresh={reset} logout={() => setClosed(true)} />
    </>
  )
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/dashboard']}><DashboardPreview /></MemoryRouter>,
  )
}
