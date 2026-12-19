import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { DemoView } from '../pages/DemoLabPage'
import { fictionalFixtures } from '../services/mock'

const cases = ['Owner', 'Participant', 'No session', 'Expired', 'Processing', 'Unavailable']

export function DemoPreview() {
  const [example, change] = useState(cases[0])
  const navigate = useNavigate()
  const { pathname } = useLocation()
  if (pathname !== '/demo') return <main className="p-gutter">
    <Button onClick={() => navigate('/demo')}>Return to fictional preview</Button>
  </main>
  const { me } = example === 'Participant' ? fictionalFixtures.meera : fictionalFixtures.rahul
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional Demo Lab preview</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => change(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <DemoView key={example} me={example === 'No session' ? { ...me, active_demo: null } : me}
      logout={() => navigate('/closed')} snapshotTime={Date.parse('2026-12-18T12:13:00Z')}
      expired={example === 'Expired'} progress={example === 'Processing' ? { status: 'busy' }
        : example === 'Unavailable' ? { status: 'failed', message: 'The demo service is unavailable.' } : undefined} />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/demo']}><DemoPreview /></MemoryRouter>,
  )
}
