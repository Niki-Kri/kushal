import { useState, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { AlertsView } from '../pages/CareAlertPage'
import { matches } from '../services/alerts'
import type { AlertDetail } from '../types/api'
import { fictionalFixtures } from '../services/mock'

const cases = ['Meera', 'Rahul', 'Empty', 'Loading', 'Error', 'Access denied', 'Acknowledged', 'Assigned', 'Resolved']

const { rahul, meera } = fictionalFixtures
const actor = { actor_id: rahul.me.user.user_id, actor_redacted: false, assignee_redacted: false } as const
const target = meera.me.user.user_id
const acknowledged = {
  ...rahul.alertDetail, status: 'acknowledged', version: 2, updated_at: '2026-12-18T12:13:00Z',
  history: [{ ...actor, action: 'acknowledge', resulting_status: 'acknowledged', performed_at: '2026-12-18T12:13:00Z' }],
} satisfies AlertDetail
const assigned = {
  ...acknowledged, status: 'assigned', version: 3, assigned_user_id: target, updated_at: '2026-12-18T12:14:00Z',
  history: [...acknowledged.history, { ...actor, action: 'assign', resulting_status: 'assigned',
    assigned_user_id: target, performed_at: '2026-12-18T12:14:00Z' }],
} satisfies AlertDetail
const resolved = {
  ...assigned, status: 'resolved', version: 4, updated_at: '2026-12-18T12:19:00Z',
  history: [...assigned.history, { ...actor, actor_id: target, action: 'resolve', resulting_status: 'resolved',
    note: 'Follow-up completed.', performed_at: '2026-12-18T12:19:00Z' }],
} satisfies AlertDetail

export function AlertsPreview() {
  const [example, setExample] = useState('Rahul')
  const [selection, change] = useState<ComponentProps<typeof AlertsView>['selection']>({ filters: {} })
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const reset = () => { setExample('Rahul'); change({ filters: {} }); navigate('/alerts', { replace: true }) }
  if (pathname !== '/alerts') return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>{pathname === '/closed' ? 'Preview closed' : 'CareAlert preview only'}</h1>
        <p>No real account was changed.</p>
        <Button onClick={reset}>Return to preview</Button>
      </Card>
    </main>
  )
  const fixture = example === 'Rahul' || example === 'Acknowledged' ? rahul : meera
  const item = example === 'Acknowledged' ? acknowledged : example === 'Assigned' ? assigned
    : example === 'Resolved' ? resolved : fixture.alertDetail
  const error = example === 'Error' ? 'Alerts could not be loaded.'
    : example === 'Access denied' ? 'Access could not be verified.' : undefined
  const loading = example === 'Loading'
  const empty = example === 'Empty'
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional CareAlert preview</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => { change({ filters: {} }); setExample(e.target.value) }}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <AlertsView me={fixture.me} groups={fixture.families.items} profiles={error || loading ? [] : fixture.profiles.items}
      selection={selection} change={change} page={loading || error ? undefined : {
        ...fixture.alerts, items: empty ? [] : [item].filter(a => matches(a, selection.filters)),
        actionable_count: empty || (selection.filters.profile_id && selection.filters.profile_id !== item.profile_id)
          ? 0 : item.status === 'assigned' ? 1 : fixture.alerts.actionable_count,
      }} detail={selection.expanded ? item : undefined} targets={[target]}
      refresh={reset} loading={loading} error={error} logout={() => navigate('/closed')} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/alerts']}><AlertsPreview /></MemoryRouter>,
  )
}
