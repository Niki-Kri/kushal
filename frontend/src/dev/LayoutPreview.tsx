import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { MemoryRouter, useLocation } from 'react-router-dom'
import '../index.css'
import { AppLayout } from '../components/layout/AppLayout'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { navigation } from '../routes/navigation'
import { fictionalFixtures } from '../services/mock'

// Standalone visual fixture. No auth provider, application routes or API requests.
export function Preview() {
  const [account, setAccount] = useState<keyof typeof fictionalFixtures | null>('rahul')
  const { pathname } = useLocation()
  if (!account) return (
    <main className="mx-auto max-w-reading p-gutter">
      <Card>
        <h1>Preview closed</h1>
        <p>No real session was changed.</p>
        <Button onClick={() => setAccount('rahul')}>Restart fictional preview</Button>
      </Card>
    </main>
  )

  const { me, profiles } = fictionalFixtures[account]
  const current = navigation(me, profiles.items).find(page => page.path === pathname)
  const other = account === 'rahul' ? 'meera' : 'rahul'
  return (
    <AppLayout me={me} profiles={profiles.items} title={current?.title ?? 'Preview'} onLogout={() => setAccount(null)}>
      <section className="relative isolate overflow-hidden rounded-card bg-surface shadow-card">
        <img src="/images/dashboard/dashboard-welcome.webp" alt="" className="w-full lg:absolute lg:inset-0 lg:-z-10 lg:size-full lg:object-cover lg:object-right" />
        <div className="space-y-4 p-6 lg:w-1/2 lg:bg-canvas/85 lg:p-10">
          <p className="text-xs font-bold uppercase tracking-widest text-brand">Fictional layout preview</p>
          <h2 className="font-serif text-4xl font-normal">Welcome, {me.user.display_name}</h2>
          <p>Explore the navigation with sample profiles. Sign out closes this preview only.</p>
          <Button variant="outline" onClick={() => setAccount(other)}>
            {'Preview as ' + fictionalFixtures[other].me.user.display_name}
          </Button>
        </div>
      </section>
    </AppLayout>
  )
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(
    <MemoryRouter initialEntries={['/dashboard']}><Preview /></MemoryRouter>,
  )
}
