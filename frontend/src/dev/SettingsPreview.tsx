import { QueryClientProvider } from '@tanstack/react-query'
import { createQueryClient } from '../utils/queryClient'
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom'
import '../index.css'
import { Button } from '../components/common/Button'
import { SettingsView } from '../pages/SettingsPage'
import { fictionalFixtures } from '../services/mock'
import type { Me, Consent } from '../types/api'

const cases = ['Guardian', 'Pending', 'Revoked', 'Reader', 'Loading', 'Unavailable']
const { meera, rahul } = fictionalFixtures
const child = meera.profiles.items[1]
const user_id = 'fictional-guardian'
const guardian: Me = {
  user: { ...meera.me.user, user_id, display_name: 'Fictional guardian' },
  memberships: [{ ...meera.me.memberships[0], user_id, role: 'parent',
    profile_grants: [{ profile_id: child.profile_id, permissions: [] }] }],
  active_demo: null,
}

export function SettingsPreview() {
  const [example, change] = useState(cases[0])
  const navigate = useNavigate()
  const { pathname } = useLocation()
  if (pathname !== '/settings') return <main className="p-gutter">
    <Button onClick={() => navigate('/settings')}>Return to fictional preview</Button>
  </main>
  const reader = example === 'Reader'
  const me = reader ? { ...meera.me, memberships: [{ ...meera.me.memberships[0],
    profile_grants: meera.me.memberships[0].profile_grants.slice(1) }] } : guardian
  const status: Consent = example === 'Revoked' ? 'revoked' : example === 'Pending' ? 'pending' : 'granted'
  return <>
    <div className="flex flex-wrap items-center justify-center gap-3 bg-brand p-3 text-sm text-surface">
      <label htmlFor="example">Fictional CareVault preview · Saving disabled</label>
      <select id="example" className="min-h-11 rounded-control bg-surface px-4 text-ink" value={example}
        onChange={e => change(e.target.value)}>
        {cases.map(name => <option key={name}>{name}</option>)}
      </select>
    </div>
    <SettingsView key={example} me={me} logout={() => navigate('/closed')} preview={
      example === 'Loading' ? { loading: true } : example === 'Unavailable' ? { error: 'Consent details are unavailable.' } : {
        view: { family: child.family_id, subject: me.user.user_id, status, name: reader ? child.display_name : undefined,
          management: reader ? undefined : {
            profile_id: child.profile_id, consent_status: status, pending_restorations: [],
            sharing_limits: [{ user_id: meera.me.user.user_id, permissions: ['profile.read', 'task.read'] }],
          } },
        people: reader ? undefined : { members: [...meera.me.memberships, ...rahul.me.memberships], approvals: [] },
      }
    } />
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={createQueryClient()}>
      <MemoryRouter initialEntries={['/settings']}><SettingsPreview /></MemoryRouter>
    </QueryClientProvider>,
  )
}
