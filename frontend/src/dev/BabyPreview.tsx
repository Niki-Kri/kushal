import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { BabyView } from '../pages/BabyCarePage'
import { fictionalFixtures } from '../services/mock'

const cases = ['Meera', 'Rahul', 'Empty', 'Loading', 'Error', 'Access denied'] as const
const person = fictionalFixtures.meera.profiles.items.find(p => p.profile_type === 'baby')
const route = '/baby/' + person?.profile_id

// No session, transport or write callback is supplied to this standalone view.
export function BabyPreview() {
  const [index, setIndex] = useState(0)
  const example = cases[index]
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const reset = () => { setIndex(0); navigate(route, { replace: true }) }
  if (!person || pathname !== route) return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{pathname === '/closed' ? 'Preview closed' : 'BabyCare preview only'}</h1>
        <p>No real account was changed.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )

  const view = example === 'Rahul' ? fictionalFixtures.rahul : fictionalFixtures.meera
  const profile = view.profiles.items.find(p => p.profile_id === person.profile_id)
  const empty = { items: [], next_cursor: null }
  const error = example === 'Error' ? 'We couldn’t load BabyCare. Check your connection and try again.'
    : example === 'Access denied' ? 'We couldn’t verify access to this profile.' : undefined
  return (
    <>
      <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
        <label htmlFor="example">Fictional BabyCare preview</label>
        <select id="example" value={example} className="min-h-11 rounded-control bg-surface px-4 text-ink"
          onChange={e => setIndex(e.target.selectedIndex)}>
          {cases.map(name => <option key={name}>{name}</option>)}
        </select>
      </div>
      <BabyView key={index} me={view.me} reset={reset} logout={() => navigate('/closed')}
        error={error} loading={example === 'Loading'}
        data={profile && !error && example !== 'Loading' ? {
          person: profile, date: '2026-12-18',
          tasks: { ...empty, items: view.tasks.items.filter(t => t.profile_id === profile.profile_id) },
          log: example === 'Empty' ? empty : view.observations[profile.profile_id],
        } : undefined} />
    </>
  )
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={[route]}><BabyPreview /></MemoryRouter>,
  )
}
