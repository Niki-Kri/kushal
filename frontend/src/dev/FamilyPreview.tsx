import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { FamilyView } from '../pages/FamilyPage'
import { fictionalFixtures } from '../services/mock'

const cases = ['Meera', 'Rahul', 'Empty', 'Loading', 'Error', 'Access denied']

export function FamilyPreview() {
  const [example, setExample] = useState('Meera')
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const reset = () => { setExample('Meera'); navigate('/family', { replace: true }) }
  if (pathname !== '/family') return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{pathname === '/closed' ? 'Preview closed' : 'CareBridge preview only'}</h1>
        <p>No real account was changed.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )
  const fixture = example === 'Rahul' ? fictionalFixtures.rahul : fictionalFixtures.meera
  const error = example === 'Error' ? 'Family information could not be loaded.'
    : example === 'Access denied' ? 'Access could not be verified.' : undefined
  const loading = example === 'Loading'
  const empty = example === 'Empty'
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional CareBridge preview</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => setExample(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <FamilyView key={example} me={fixture.me} group={fixture.families.items[0]}
      data={loading || error ? undefined : {
        members: fixture.me.memberships, profiles: empty ? [] : fixture.profiles.items,
        assignments: empty ? [] : fixture.tasks.items, timeline: empty ? [] : fixture.timeline.items,
      }} refresh={reset} loading={loading} error={error} logout={() => navigate('/closed')} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/family']}><FamilyPreview /></MemoryRouter>,
  )
}
