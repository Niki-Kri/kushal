import { lazy, Suspense } from 'react'
import { Link, Route, Routes } from 'react-router-dom'
import { Alert } from './components/common/Alert'
import { Card } from './components/common/Card'
import { AppLayout } from './components/layout/AppLayout'
import { useAuth } from './hooks/useAuth'
import LandingPage from './pages/LandingPage'
import { ProtectedRoute } from './routes/ProtectedRoute'
import { canVisit, pages } from './routes/navigation'

const LoginPage = lazy(() => import('./pages/LoginPage'))
const SettingsPage = lazy(() => import('./pages/SettingsPage'))
const DemoLabPage = lazy(() => import('./pages/DemoLabPage'))
const AssistantPage = lazy(() => import('./pages/AssistantPage'))
const CareAlertPage = lazy(() => import('./pages/CareAlertPage'))
const FamilyPage = lazy(() => import('./pages/FamilyPage'))
const CareInsightsPage = lazy(() => import('./pages/CareInsightsPage'))
const WinterShieldPage = lazy(() => import('./pages/WinterShieldPage'))
const BabyCarePage = lazy(() => import('./pages/BabyCarePage'))
const ElderCarePage = lazy(() => import('./pages/ElderCarePage'))
const DashboardPage = lazy(async () => ({ default: (await import('./pages/DashboardPage')).DashboardPage }))

function ProtectedPage({ page }: { page: (typeof pages)[number] }) {
  const { state, logout } = useAuth()
  if (state.status !== 'authenticated') return null
  if (page.profile === 'baby') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading BabyCare…</p>}>
      <BabyCarePage session={state} logout={logout} />
    </Suspense>
  )
  if (page.profile === 'elderly') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading ElderCare…</p>}>
      <ElderCarePage session={state} logout={logout} />
    </Suspense>
  )
  if (page.path === '/dashboard') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading dashboard…</p>}>
      <DashboardPage session={state} logout={logout} />
    </Suspense>
  )
  const allowed = canVisit(page, state.me)
  if (allowed && page.path === '/settings') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading CareVault…</p>}>
      <SettingsPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/demo') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading Demo Lab…</p>}>
      <DemoLabPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/assistant') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading CareVoice…</p>}>
      <AssistantPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/alerts') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading CareAlert…</p>}>
      <CareAlertPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/family') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading CareBridge…</p>}>
      <FamilyPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/insights') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading CareInsights…</p>}>
      <CareInsightsPage session={state} logout={logout} />
    </Suspense>
  )
  if (allowed && page.path === '/environment') return (
    <Suspense fallback={<p role="status" className="p-gutter">Loading WinterShield…</p>}>
      <WinterShieldPage session={state} logout={logout} />
    </Suspense>
  )
  return (
    <AppLayout me={state.me} title={allowed ? page.title : 'Access denied'} onLogout={logout}>
      {allowed
        ? <Card>This page is under development.</Card>
        : <Alert variant="warning" announcement="status">Your account doesn’t have access to this page.</Alert>}
    </AppLayout>
  )
}

export default function App() {
  return (
    <Routes>
      <Route path="/" element={<LandingPage />} />
      <Route path="/login" element={
        <Suspense fallback={<p role="status" className="p-gutter">Loading sign-in…</p>}>
          <LoginPage />
        </Suspense>
      } />
      <Route element={<ProtectedRoute />}>
        {pages.map(page => (
          <Route key={page.path} path={page.path} element={<ProtectedPage page={page} />} />
        ))}
      </Route>
      <Route path="*" element={
        <main className="mx-auto max-w-reading px-gutter py-section">
          <Card><h1>Page not found</h1><Link to="/">Return home</Link></Card>
        </main>
      } />
    </Routes>
  )
}
