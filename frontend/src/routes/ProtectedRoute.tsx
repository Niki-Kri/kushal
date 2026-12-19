import { Link, Navigate, Outlet, useMatch, useParams } from 'react-router-dom'
import { Alert } from '../components/common/Alert'
import { Button } from '../components/common/Button'
import { useAuth } from '../hooks/useAuth'

function AccessDenied() {
  return (
    <Alert variant="warning" announcement="status" title="Access denied" action={<Link to="/">Return home</Link>}>
      Your account doesn’t have permission to view this page.
    </Alert>
  )
}

export function ProtectedRoute() {
  const { state } = useAuth()
  const onLogin = useMatch('/login')
  const { profileId } = useParams<'profileId'>()

  switch (state.status) {
    case 'loading':
    case 'signingOut':
      return (
        <Alert announcement="status">
          {state.status === 'loading' ? 'Checking your session…' : 'Signing out…'}
        </Alert>
      )
    case 'signedOut':
    case 'expired':
      // Login belongs outside this guard. Never forward private URLs or return targets.
      if (onLogin) return <Alert announcement="status">Sign-in is unavailable here.</Alert>
      return <Navigate to="/login" replace />
    case 'error':
      if (state.reason === 'forbidden') return <AccessDenied />
      return (
        <Alert
          variant="error"
          announcement="status"
          title="We couldn’t verify your session"
          action={<Button onClick={() => window.location.reload()}>Try again</Button>}
        >
          Your information will stay hidden until we can confirm access.
        </Alert>
      )
    case 'authenticated':
      // Profile routes require an explicit grant. The backend checks each request.
      if (profileId !== undefined && !state.me.memberships.some(member =>
        member.active && member.profile_grants.some(grant =>
          grant.profile_id.toLowerCase() === profileId.toLowerCase() &&
          grant.permissions.includes('profile.read')
        )
      )) return <AccessDenied />
      return <Outlet key={state.me.user.user_id} />
  }
}
