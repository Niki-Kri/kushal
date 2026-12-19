import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { InsightsView } from '../pages/CareInsightsPage'
import { evidenceSeries } from '../services/insights'
import { fictionalFixtures } from '../services/mock'
import type { Insight } from '../types/api'

// The getInsights 200 learning example from docs/openapi.yaml.
const learning: Insight = {
  metric: 'sleep_minutes', observed_value: 60, baseline: null, unit: 'minutes',
  comparison_period: { start: '2026-12-18T09:00:00Z', end: '2026-12-18T10:00:00Z' },
  valid_prior_records: 3, evidence: [], missing_data: false, status: 'insufficient_history', flags: [],
}
const cases = ['Meera', 'Rahul', 'Empty', 'Loading', 'Error', 'Access denied']

export function InsightsPreview() {
  const [example, setExample] = useState('Meera')
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const reset = () => { setExample('Meera'); navigate('/insights', { replace: true }) }
  if (pathname !== '/insights') return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{pathname === '/closed' ? 'Preview closed' : 'CareInsights preview only'}</h1>
        <p>No real account was changed.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )
  const fixture = example === 'Rahul' ? fictionalFixtures.rahul : fictionalFixtures.meera
  const error = example === 'Error' ? 'Insights could not be loaded.'
    : example === 'Access denied' ? 'Access could not be verified.' : undefined
  const loading = example === 'Loading'
  const data = error || loading || example === 'Empty' ? [] : fixture.profiles.items.map(person => {
    const items = person.profile_type === 'baby' ? [learning] : fixture.sunitaInsights.items
    const records = fixture.observations[person.profile_id].items
    return { person, series: items.map(item => evidenceSeries(person, item, records)) }
  })
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional CareInsights preview</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => setExample(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <InsightsView preview me={fixture.me} data={data} refresh={reset} loading={loading} error={error}
      logout={() => navigate('/closed')} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/insights']}><InsightsPreview /></MemoryRouter>,
  )
}
