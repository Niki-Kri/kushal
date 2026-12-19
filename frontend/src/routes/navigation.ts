import {
  Baby, Bell, ChartNoAxesCombined, FlaskConical, HeartHandshake, LayoutDashboard,
  MessagesSquare, Settings, Snowflake, Users, type LucideIcon,
} from 'lucide-react'
import type { CareProfile, Me, Permission } from '../types/api'

type Page = {
  path: string
  title: string
  icon: LucideIcon
  permission?: Permission
  profile?: CareProfile['profile_type']
}

export const pages: Page[] = [
  { path: '/dashboard', title: 'Dashboard', icon: LayoutDashboard },
  { path: '/family', title: 'CareBridge', icon: Users },
  { path: '/alerts', title: 'CareAlert', icon: Bell, permission: 'alert.read' },
  { path: '/insights', title: 'CareInsights', icon: ChartNoAxesCombined, permission: 'insight.read' },
  { path: '/elder/:profileId', title: 'ElderCare', icon: HeartHandshake, profile: 'elderly' },
  { path: '/baby/:profileId', title: 'BabyCare', icon: Baby, profile: 'baby' },
  { path: '/environment', title: 'WinterShield', icon: Snowflake, permission: 'environment.read' },
  { path: '/assistant', title: 'Assistant', icon: MessagesSquare, permission: 'assistant.use' },
  { path: '/demo', title: 'Demo Lab', icon: FlaskConical },
  { path: '/settings', title: 'Settings', icon: Settings },
]

// The same visibility rules apply to direct navigation. The API authorizes every operation.
export function canVisit(page: Page, me: Me) {
  const members = me.memberships.filter(m => m.active && m.user_id === me.user.user_id)
  if (page.path === '/family') return members.length > 0
  if (page.path === '/demo') {
    const demo = me.active_demo
    // Without a session only a creation request is available. The server checks entitlement.
    if (!demo) return true
    return Date.parse(demo.expires_at) > Date.now() &&
      members.some(m => m.family_id === demo.family_id)
  }
  const permission = page.permission
  return !permission || members.some(m => m.profile_grants.some(g => g.permissions.includes(permission)))
}

export function navigation(me: Me, profiles: readonly CareProfile[] = []): Page[] {
  return pages.filter(page => canVisit(page, me)).flatMap(page => {
    if (!page.profile) return [page]
    // Never infer profile type, display name or family from a URL or a role.
    return profiles.filter(p => p.profile_type === page.profile &&
      p.permitted_context.includes('profile.read') &&
      me.memberships.some(m => m.active && m.user_id === me.user.user_id &&
        m.family_id === p.family_id && m.profile_grants.some(g =>
          g.profile_id === p.profile_id && g.permissions.includes('profile.read'))))
      .map(p => ({
        ...page, title: page.title + ' · ' + p.display_name,
        path: page.path.replace(':profileId', encodeURIComponent(p.profile_id)),
      }))
  })
}
