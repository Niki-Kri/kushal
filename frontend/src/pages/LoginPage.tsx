import { ArrowLeft, ArrowRight, LockKeyhole } from 'lucide-react'
import { Link, Navigate } from 'react-router-dom'
import { Alert } from '../components/common/Alert'
import { Button } from '../components/common/Button'
import { useAuth } from '../hooks/useAuth'

const messages = {
  configuration: 'Sign-in is not configured for this site yet. Please try again later.',
  signInFailed: 'Sign-in didn’t finish. Please try again.',
  forbidden: 'This account doesn’t have access to KUSHAL. Sign out to use a different account.',
  invalidAccount: 'We couldn’t verify your account. Sign out and try signing in again.',
  unavailable: 'We couldn’t reach the service to verify your session. Please try again.',
}

export default function LoginPage() {
  const { state, signIn, logout } = useAuth()

  // Only a verified account continues. Never use a return URL from the browser.
  if (state.status === 'authenticated') return <Navigate to="/dashboard" replace />

  const error = state.status === 'error' ? state.reason : undefined
  const busy = state.status === 'loading' || state.status === 'signingOut'
  const canSignIn = state.status === 'signedOut' || state.status === 'expired' || error === 'signInFailed'

  return (
    <>
      <title>Sign in · KUSHAL</title>
      <main className="mx-auto flex min-h-svh max-w-6xl flex-col justify-center gap-5 px-gutter py-6 sm:py-10">
        <Link to="/" className="inline-flex min-h-11 items-center gap-2 self-start font-medium text-brand no-underline hover:underline">
          <ArrowLeft size={18} aria-hidden />Back to home
        </Link>
        <div className="grid overflow-hidden rounded-card bg-surface shadow-floating md:grid-cols-[46%_54%]">
          <div className="relative h-44 sm:h-60 md:h-auto md:min-h-[34rem]">
            <img
              src="/images/auth/auth-family.webp"
              alt=""
              width="1122"
              height="1402"
              className="absolute inset-0 size-full object-cover object-[50%_62%]"
            />
          </div>
          <section aria-labelledby="login-title" className="flex flex-col justify-center gap-6 p-6 sm:p-10 lg:p-14">
            <img src="/images/branding/kushal-logo.png" width="1200" height="400" alt="KUSHAL" className="w-36" />
            <div>
              <h1 id="login-title" className="font-serif text-4xl font-normal tracking-tight lg:text-5xl">Welcome back</h1>
              <p className="mt-3 text-muted">Sign in to catch up on your family’s routines and shared care updates.</p>
            </div>
            {error && (
              <Alert variant={error === 'configuration' ? 'information' : 'warning'} announcement="status">
                {messages[error]}
              </Alert>
            )}
            {state.status === 'expired' && (
              <Alert announcement="status">Your session expired. Please sign in again.</Alert>
            )}
            {busy && (
              <div role="status">
                <Button className="w-full" loading loadingLabel={state.status === 'signingOut' ? 'Signing out…' : 'Checking your session…'}>
                  Sign in
                </Button>
              </div>
            )}
            {canSignIn && <Button size="lg" trailingIcon={ArrowRight} onClick={signIn}>Continue to sign in</Button>}
            {error === 'unavailable' && <Button onClick={() => window.location.replace('/login')}>Try again</Button>}
            {(error === 'forbidden' || error === 'invalidAccount' || error === 'unavailable') && (
              <Button variant="outline" onClick={logout}>Sign out</Button>
            )}
            <p className="flex items-start gap-2 border-t border-sage/40 pt-5 text-sm leading-relaxed text-muted">
              <LockKeyhole size={16} className="mt-1 shrink-0" aria-hidden />
              Use your existing account. You’ll enter your credentials on the secure sign-in page.
            </p>
          </section>
        </div>
      </main>
    </>
  )
}
