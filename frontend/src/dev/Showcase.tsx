import { useState, type ReactNode } from 'react'
import { createRoot } from 'react-dom/client'
import { ArrowRight, Check, Clock, Eye, Mail, Plus, Search, X } from 'lucide-react'
import '../index.css'
import { Alert } from '../components/common/Alert'
import { Badge } from '../components/common/Badge'
import { Button } from '../components/common/Button'
import { Card } from '../components/common/Card'
import { EmptyState } from '../components/common/EmptyState'
import { Input } from '../components/common/Input'
import { Skeleton } from '../components/common/Skeleton'

const palette = [
  ['Forest green', 'forest'], ['Sage green', 'sage'], ['Warm ivory', 'ivory'],
  ['Golden amber', 'golden-amber'], ['Deep green', 'deep-green'], ['White', 'white'],
]
const variants = ['primary', 'secondary', 'outline', 'ghost', 'destructive'] as const
const sizes = ['sm', 'md', 'lg'] as const
const labels = {
  default: 'BabyCare', success: 'Completed', warning: 'Unconfirmed', error: 'Request failed',
  information: 'Manual entry', neutral: 'Pending', brand: 'Fictional demo',
} as const

function Chapter({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return <section id={id} className="chapter"><h2><span className="number">{id}</span>{title}</h2>{children}</section>
}

function Person({ name, detail }: { name: string; detail: string }) {
  return <div className="row">
    <img className="portrait" src={`/images/avatars/${name.toLowerCase()}.webp`} alt="" />
    <div><strong>{name}</strong><p className="sub">{detail}</p></div>
  </div>
}

export default function Showcase() {
  const [pressed, press] = useState('Try any size to preview its feedback.')
  const [busy, setBusy] = useState(true)
  const [email, setEmail] = useState('')
  const [checked, setChecked] = useState(false)
  const [notice, showNotice] = useState(true)
  const [retry, setRetry] = useState(false)
  const [loading, setLoading] = useState(true)
  const [details, setDetails] = useState(false)
  const [example, setExample] = useState('')
  const valid = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  const action = (name: string) => ({ children: name, onClick: () => setExample(name) })

  return <>
    <header className="mast"><div className="shell">
      <a href="#top"><img src="/images/branding/kushal-logo.png" alt="KUSHAL" /></a>
      <nav aria-label="Showcase sections">
        <a href="#01">Foundations</a><a href="#02">Controls</a>
        <a href="#04">Components</a><a href="#06">Feedback</a><a href="#09">Family preview</a>
      </nav>
      <Badge variant="brand">Fictional demo</Badge>
    </div></header>
    <main id="top" className="shell">
      <div className="intro">
        <div>
          <p className="kicker">Kushal · Component showcase</p>
          <h1>Care without distance.</h1>
          <p>Well-being across generations.</p>
          <p className="sub" style={{ marginBlock: '1.25rem' }}>Explore the colours, controls and everyday moments of family care. This local preview uses fictional examples. Nothing is saved or sent.</p>
          <a href="#01">Explore the collection ↓</a>
        </div>
        <img src="/images/landing/hero-family.webp" alt="" />
      </div>

      <Chapter id="01" title="Brand foundations">
        <div className="swatches">{palette.map(([name, token]) => {
          const property = '--color-' + token
          return <div key={token} className="chip"><div style={{ background: 'var(' + property + ')' }} />
            <strong>{name}</strong><code>{getComputedStyle(document.documentElement).getPropertyValue(property).trim().toUpperCase()}</code>
          </div>
        })}</div>
        <div className="pair">
          <Card><p className="kicker">Type hierarchy</p>
            <h1>Family care</h1>
            <h2>Today’s overview</h2><h3>Daily routines</h3>
            <p>Body text for everyday updates.</p><p className="sub">Supporting text for context and timestamps.</p>
          </Card>
          <Card variant="soft"><img width="72" src="/images/branding/kushal-symbol.png" alt="" />
            <h3>Surfaces and spacing</h3>
            <Card>White surface · Card shadow</Card>
            <Card className="shadow-floating">Raised surface · Floating shadow</Card>
          </Card>
        </div>
      </Chapter>

      <Chapter id="02" title="Buttons">
        <Card>{variants.map(variant => <div key={variant} className="actions">
          <strong>{variant}</strong>{sizes.map((size, i) =>
            <Button key={size} variant={variant} size={size} onClick={() => press(variant + ' · ' + size + ' selected')}>
              {['Small','Medium','Large'][i]}
            </Button>)}
        </div>)}
        <p role="status" className="sub">{pressed}</p>
        <div className="row">
          <Button leadingIcon={Plus} onClick={() => press('Add reminder selected')}>Add reminder</Button>
          <Button variant="outline" trailingIcon={ArrowRight} onClick={() => press('Continue selected')}>Continue</Button>
          <Button disabled>Disabled</Button>
          <Button loading={busy} loadingLabel="Saving…" onClick={() => setBusy(true)}>Save</Button>
          <Button variant="ghost" onClick={() => setBusy(!busy)}>{busy ? 'Stop loading' : 'Show loading'}</Button>
        </div></Card>
      </Chapter>

      <Chapter id="03" title="Inputs and validation">
        <Card><div className="pair">
          <Input label="Display name" defaultValue="Meera" required />
          <Input label="Search" type="search" leadingIcon={Search} placeholder="Find a routine" />
          <Input label="Sample password field" type="password" readOnly defaultValue="Example" trailingIcon={Eye} helperText="Read-only preview. Do not enter credentials." />
          <Input label="Telephone" type="tel" disabled placeholder="Disabled example" />
          <Input label="Duration in minutes" type="number" min={0} defaultValue={30} />
          <Input label="Reminder date" type="date" defaultValue="2026-12-18" />
        </div>
        <form className="stack" noValidate onSubmit={event => { event.preventDefault(); setChecked(true) }}>
          <Input label="Fictional email" type="email" leadingIcon={Mail} required value={email}
            onChange={event => { setEmail(event.target.value); setChecked(false) }}
            helperText="Try meera@example.com or leave blank to see an error."
            error={checked && !valid ? 'Enter a complete example email address.' : undefined} />
          <div className="row"><Button type="submit">Check example</Button>
            <Button variant="ghost" onClick={() => { setEmail(''); setChecked(false) }}>Reset</Button>
            {checked && valid && <span role="status">Example accepted locally.</span>}
          </div>
        </form></Card>
      </Chapter>

      <Chapter id="04" title="Cards">
        <div className="trio">
          <Card as="article" header={<Person name="Aarav" detail="BabyCare" />}><h3>Sleep record</h3><p>60 minutes recorded</p></Card>
          <Card variant="outlined" as="section" header={<h3>Daily check-in</h3>} footer={<p className="sub">5:31 PM IST</p>}>
            <Input label="Routine" readOnly value="Evening check-in" />
          </Card>
          <Card variant="soft"><Badge variant="information">Simulated reading</Badge><h3>Indoor temperature</h3><p>13 °C · 5:37 PM IST</p></Card>
        </div>
      </Chapter>

      <Chapter id="05" title="Badges">
        <Card>{[false,true].map(withIcon => <div className="row" key={String(withIcon)}>
          {(Object.keys(labels) as (keyof typeof labels)[]).map((variant,i) =>
            <Badge key={variant} variant={variant} icon={withIcon ? [Plus,Check,Clock,X,Mail,Clock,Eye][i] : undefined}>{labels[variant]}</Badge>)}
        </div>)}</Card>
      </Chapter>

      <Chapter id="06" title="Alerts">
        <div className="stack">
          <Alert variant="success" title="Example complete">The preview is ready to review.</Alert>
          <Alert variant="warning" title="Confirmation pending">No check-in confirmation has been recorded. This alone does not establish that care was missed.</Alert>
          {retry ? <Alert announcement="status" action={<Button variant="outline" onClick={() => setRetry(false)}>Show error</Button>}>Retry preview complete. No request was sent.</Alert>
            : <Alert variant="error" title="Example request failed" announcement="alert" action={<Button variant="outline" onClick={() => setRetry(true)}>Try again</Button>}>The example could not be loaded.</Alert>}
          {notice ? <Alert onDismiss={() => showNotice(false)}>This notice can be dismissed locally.</Alert>
            : <Button variant="secondary" onClick={() => showNotice(true)}>Restore notice</Button>}
        </div>
      </Chapter>

      <Chapter id="07" title="Loading placeholders">
        <div className="pair">
          <Card><Skeleton shape="text" /><Skeleton shape="rectangle" /><Skeleton shape="card" /></Card>
          <Card><Button variant="outline" onClick={() => setLoading(!loading)}>{loading ? 'Reveal example' : 'Show placeholders'}</Button>
            <div aria-busy={loading} className="stack">
              {['Rahul','Meera'].map((name,i) => loading
                ? <div className="row" key={name}><Skeleton shape="circle" /><Skeleton style={{width:'48%'}} /></div>
                : <Person key={name} name={name} detail={i ? 'Caregiver' : 'Remote member'} />)}
            </div>
          </Card>
        </div>
      </Chapter>

      <Chapter id="08" title="Empty states">
        <div className="gallery">
          <EmptyState headingAs="h3" illustrationSrc="/images/states/empty-family.png" title="No care profiles yet" primaryAction={action('Preview adding a profile')} />
          <EmptyState headingAs="h3" illustrationSrc="/images/states/empty-reminders.png" title="No reminders yet" description="Create a routine to organise daily reminders." primaryAction={action('Preview a routine')} />
          <EmptyState headingAs="h3" illustrationSrc="/images/states/empty-alerts.png" title="No matching alerts" description="No alerts match these filters." />
          <EmptyState headingAs="h3" icon={Search} title="No search results" primaryAction={action('Clear filters')} secondaryAction={action('Change search')} />
        </div>
        <p role="status">{example && example + ' selected · Preview only'}</p>
      </Chapter>

      <Chapter id="09" title="Family care in context">
        <Card header={<div className="line"><Person name="Sunita" detail="ElderCare" /><Badge variant="brand">Fictional profile</Badge></div>}>
          <div className="line"><h3>Daily check-in</h3><Badge variant="warning" icon={Clock}>Unconfirmed</Badge></div>
          <p>No confirmation has been recorded for this check-in.</p>
          {details && <Alert title="18 December 2026">Scheduled for 5:31 PM IST. The confirmation window ended at 5:41 PM IST.</Alert>}
          <div><Button aria-expanded={details} onClick={() => setDetails(!details)}>{details ? 'Hide details' : 'Show details'}</Button></div>
        </Card>
      </Chapter>
    </main>
  </>
}

if (import.meta.env.DEV && !import.meta.env.PROD) {
  createRoot(document.getElementById('root')!).render(<Showcase />)
}
