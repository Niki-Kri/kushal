import { ArrowRight, CirclePlay, HeartHandshake, LockKeyhole, ShieldCheck } from 'lucide-react'
import { Link } from 'react-router-dom'
import { Card } from '../components/common/Card'
import { useAuth } from '../hooks/useAuth'

const tools = [
  ['ElderCare', 'elderly-care', 'Share daily check-ins and keep track of routines, reminders and notes for an older family member.'],
  ['BabyCare', 'baby-care', 'Record feeds, naps and diaper changes so the next caregiver can pick up where you left off.'],
  ['WinterShield', 'winter-shield', 'See local weather alongside indoor readings your family records and plan for colder days.'],
]

const shell = 'mx-auto max-w-page px-gutter'
const primary = 'inline-flex min-h-12 items-center justify-center gap-3 rounded-control bg-brand px-5 py-3 font-semibold text-surface no-underline shadow-card transition-colors hover:bg-ink'
const eyebrow = 'flex items-center gap-2 text-xs font-bold uppercase tracking-[0.15em] text-brand'

export default function LandingPage() {
  const { state } = useAuth()
  const signedIn = state.status === 'authenticated'
  const destination = signedIn ? '/dashboard' : '/login'
  const label = signedIn ? 'Dashboard' : 'Sign in'

  return (
    <>
      <a href="#main" className="sr-only focus:not-sr-only focus:absolute focus:z-10 focus:bg-surface focus:p-3">Skip to content</a>
      <header className="border-b border-brand/10 bg-canvas">
        <div className={shell + ' flex items-center justify-between gap-3 py-4'}>
          <img src="/images/branding/kushal-logo.png" width="1200" height="400" className="w-32 sm:w-40" alt="KUSHAL" />
          <nav aria-label="Main" className="hidden gap-9 text-base font-medium text-brand md:flex">
            <a className="no-underline hover:underline" href="#tools">Care tools</a>
            <a className="no-underline hover:underline" href="#how">How it works</a>
            <a className="no-underline hover:underline" href="#privacy">Privacy</a>
          </nav>
          <Link className={primary + ' text-sm'} to={destination}>{label}<ArrowRight size={17} aria-hidden /></Link>
        </div>
      </header>
      <main id="main">
        <section className="relative isolate overflow-hidden">
          <div className="absolute inset-y-0 right-0 -z-10 hidden w-[77%] lg:block">
            <img src="/images/landing/hero-family.webp" alt="" fetchPriority="high" className="size-full object-cover object-right" />
            <div className="absolute inset-0 bg-linear-to-r from-canvas via-canvas/90 via-27% to-transparent to-48%" />
          </div>
          <div className={shell + ' py-10 lg:py-section'}>
            <div className="max-w-xl lg:max-w-[46%]">
              <p className={eyebrow}><HeartHandshake size={20} aria-hidden />Family care coordination</p>
              <h1 className="mt-5 font-serif text-[clamp(2.65rem,5.45vw,5rem)] leading-[1.04] font-normal tracking-[-0.045em]">
                Bringing care closer to the <em>hearts that matter most.</em>
              </h1>
              <p className="mt-6 max-w-md text-ink lg:text-xl lg:leading-relaxed">
                From your baby’s first routines to a parent’s daily check-ins, keep your family connected with shared reminders and updates.
              </p>
              <div className="mt-8 flex flex-wrap items-center gap-x-6 gap-y-3">
                <Link className={primary} to={destination}>{label}<ArrowRight size={19} aria-hidden /></Link>
                <Link to="/demo" className="inline-flex min-h-12 items-center gap-2 font-semibold text-brand no-underline hover:underline">
                  <CirclePlay aria-hidden />Explore fictional demo
                </Link>
              </div>
            </div>
          </div>
          <img src="/images/landing/hero-family.webp" alt="" width="1672" height="941" className="w-full lg:hidden" />
        </section>
        <section id="tools" className={shell + ' py-section'}>
          <h2 className="text-center font-serif text-4xl font-normal tracking-tight sm:text-5xl">Care across generations</h2>
          <div className="mt-9 grid gap-6 md:grid-cols-3">
            {tools.map(([name, image, description]) => (
              <Card key={name} as="article">
                <img src={`/images/landing/${image}.webp`} width="1200" height="900" loading="lazy" alt="" className="w-full rounded-control" />
                <h3 className="text-2xl">{name}</h3>
                <p className="text-muted">{description}</p>
              </Card>
            ))}
          </div>
        </section>
        <section id="how" className="bg-surface-soft">
          <div className={shell + ' grid items-center gap-8 py-section md:grid-cols-2 md:gap-16'}>
            <img src="/images/landing/remote-care.webp" width="1200" height="900" loading="lazy" className="rounded-card" alt="" />
            <div>
              <h2>How it works</h2>
              <ol className="mt-5 list-decimal space-y-4 pl-5 marker:font-semibold marker:text-brand">
                <li>Sign in and choose a profile you have permission to view.</li>
                <li>Review the day’s reminders and record what you observed.</li>
                <li>Check the shared timeline with your family to decide who will follow up.</li>
              </ol>
              <p className="mt-6 text-muted">The demo uses fictional family records and requires an authorized account.</p>
            </div>
          </div>
        </section>
      </main>
      <footer id="privacy" className={shell + ' grid gap-8 py-section md:grid-cols-2'}>
        <div>
          <h2 className={eyebrow}><LockKeyhole aria-hidden size={18} />Privacy</h2>
          <p className="mt-3">Access depends on your family membership, profile permissions and sharing settings. Only record information you have permission to share.</p>
        </div>
        <div>
          <h2 className={eyebrow}><ShieldCheck aria-hidden size={18} />Care limits</h2>
          <p className="mt-3">KUSHAL helps coordinate everyday care. It cannot diagnose conditions or dispatch emergency help. A missing update doesn’t mean care was missed.</p>
        </div>
      </footer>
    </>
  )
}
