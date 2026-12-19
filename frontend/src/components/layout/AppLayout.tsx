import { useEffect, useRef, type ReactNode } from 'react'
import { LogOut, Menu, X } from 'lucide-react'
import { NavLink, useLocation } from 'react-router-dom'
import { Button } from '../common/Button'
import { Badge } from '../common/Badge'
import type { CareProfile, Me } from '../../types/api'
import { navigation } from '../../routes/navigation'

type Props = {
  me: Me
  profiles?: readonly CareProfile[]
  title: string
  children: ReactNode
  onLogout: () => void
}

export function AppLayout({ me, profiles, title, children, onLogout }: Props) {
  const drawer = useRef<HTMLDialogElement>(null)
  const main = useRef<HTMLElement>(null)
  const { key } = useLocation()
  const links = navigation(me, profiles)
  const name = me.user.display_name.trim()

  useEffect(() => {
    const wide = window.matchMedia('(min-width: 64rem)')
    const close = () => { if (wide.matches) drawer.current?.close() }
    wide.addEventListener('change', close)
    return () => wide.removeEventListener('change', close)
  }, [])

  useEffect(() => {
    drawer.current?.close()
    main.current?.focus({ preventScroll: true })
    window.scrollTo(0, 0)
  }, [key])

  function sidebar(mobile: boolean) {
    return (
      <div className="flex min-h-full flex-col gap-6 p-5">
        <div className="flex items-center justify-between px-2">
          <img src="/images/branding/kushal-logo.png" width="1200" height="400" className="w-36" alt="KUSHAL" />
          {mobile && <Button variant="ghost" size="sm" leadingIcon={X} onClick={() => drawer.current?.close()}>Close</Button>}
        </div>
        <nav aria-label="Family care" className="flex flex-1 flex-col gap-1">
          {links.map(({ title, icon: Icon, path }) => (
            <NavLink key={path} to={path} end onClick={() => drawer.current?.close()}
              className={({ isActive }) =>
                'flex min-h-12 items-center gap-3 rounded-control px-4 py-2 text-base no-underline transition-colors ' +
                (isActive ? 'bg-brand font-semibold text-surface shadow-card' : 'text-ink hover:bg-surface-soft')
              }>
              {({ isActive }) => <>
                <Icon size={20} className="shrink-0" aria-hidden />
                <span>{title}</span>
                {isActive && <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-accent" />}
              </>}
            </NavLink>
          ))}
        </nav>
        <div className="border-t border-sage/40 pt-4">
          <div className="flex items-center gap-3 px-2">
            <span aria-hidden className="grid size-11 shrink-0 place-items-center rounded-full bg-surface-soft font-semibold text-brand">
              {Array.from(name)[0]?.toUpperCase()}
            </span>
            <div className="min-w-0"><p className="font-semibold">{name}</p><p className="text-sm text-muted">My account</p></div>
          </div>
          <Button className="mt-3 w-full" variant="ghost" leadingIcon={LogOut}
            onClick={() => { drawer.current?.close(); onLogout() }}>Sign out</Button>
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-svh lg:grid lg:grid-cols-[18rem_minmax(0,1fr)]">
      <a href="#workspace" className="sr-only focus:not-sr-only focus:fixed focus:z-10 focus:bg-surface focus:p-3">Skip to content</a>
      <aside className="sticky top-0 hidden h-dvh overflow-y-auto border-r border-sage/30 bg-surface lg:block">{sidebar(false)}</aside>
      <dialog ref={drawer} aria-label="Navigation" className="m-0 h-dvh max-h-none w-80 max-w-full overflow-y-auto bg-surface text-ink shadow-floating backdrop:bg-ink/50">
        {sidebar(true)}
      </dialog>
      <div className="min-w-0">
        <header className="flex min-h-20 flex-wrap items-center justify-between gap-3 border-b border-sage/30 bg-surface px-gutter py-3">
          <Button className="lg:hidden" variant="outline" leadingIcon={Menu} aria-haspopup="dialog"
            onClick={() => drawer.current?.showModal()}>Menu</Button>
          <h1 className="text-2xl">{title}</h1>
          {me.active_demo && <Badge variant="warning">Fictional demo</Badge>}
        </header>
        <main id="workspace" ref={main} tabIndex={-1} className="mx-auto max-w-page p-gutter focus:outline-none">
          {children}
        </main>
      </div>
    </div>
  )
}
