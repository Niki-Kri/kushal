import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { WinterView } from '../pages/WinterShieldPage'
import { fictionalFixtures } from '../services/mock'
import type { Conditions } from '../services/environment'

const cases = ['Meera', 'Rahul', 'Outdated', 'Empty', 'Loading', 'Error', 'Access denied']

export function WinterPreview() {
  const [example, setExample] = useState('Meera')
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const reset = () => { setExample('Meera'); navigate('/environment', { replace: true }) }
  if (pathname !== '/environment') return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{pathname === '/closed' ? 'Preview closed' : 'WinterShield preview only'}</h1>
        <p>No real account was changed.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )
  const fixture = example === 'Rahul' ? fictionalFixtures.rahul : fictionalFixtures.meera
  const reading = fixture.sunitaReadings.items[0]
  const person = fixture.profiles.items.find(p => p.profile_id === reading.profile_id)
  const error = example === 'Error' ? 'Environmental data could not be loaded.'
    : example === 'Access denied' ? 'We couldn’t verify access.' : undefined
  const loading = example === 'Loading'
  // Same supplied observation and timestamp in both freshness scenarios.
  const data: Conditions[] = !loading && !error && person ? [{
    person,
    indoor: { items: example === 'Empty' ? [] : [{
      ...reading, freshness: example === 'Outdated' ? 'stale' : reading.freshness,
    }], next_cursor: null },
    outdoor: { availability: 'unavailable', location_scope: 'outdoor', reading: null },
    alerts: fixture.alerts,
  }] : []
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional WinterShield preview</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => setExample(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <WinterView me={fixture.me} data={data} refresh={reset} loading={loading} error={error}
      logout={() => navigate('/closed')} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/environment']}><WinterPreview /></MemoryRouter>,
  )
}
