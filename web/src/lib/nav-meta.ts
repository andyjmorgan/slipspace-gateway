import {
  LayoutDashboard,
  Settings as SettingsIcon,
  ListTree,
  Server,
  SlidersHorizontal,
  Waypoints,
  Activity,
  Shield,
  KeyRound,
  Database,
} from "lucide-react"

// NavMeta is the single source of truth for a top-level section's nav entry:
// its route, label, icon, and accent colour. Both the sidebar rail and the
// page header read from it, so a section's icon + colour match by construction
// — change it here and both surfaces update together.
export type NavMeta = {
  to: string
  label: string
  icon: React.ComponentType<{ size?: number; className?: string; style?: React.CSSProperties }>
  // color is the icon accent — a distinct hue per section, chosen to read on
  // the dark theme.
  color: string
  section?: string
  // match lists the path prefixes this section owns, so detail/editor routes
  // (e.g. /providers/foo/edit) resolve to the parent section's icon. Defaults
  // to [to] when omitted.
  match?: string[]
}

export const NAV: NavMeta[] = [
  { to: "/dashboard", label: "Dashboard", icon: LayoutDashboard, color: "var(--info)" },
  { to: "/messages", label: "Live messages", icon: Activity, color: "var(--ok)" },
  { to: "/configurations", label: "Configurations", icon: SlidersHorizontal, color: "var(--violet)", section: "Configuration" },
  { to: "/rules", label: "Rules", icon: ListTree, color: "var(--warn)" },
  { to: "/providers", label: "Providers", icon: Server, color: "var(--info)" },
  { to: "/policies", label: "Groups", icon: Shield, color: "var(--err)", match: ["/policies", "/groups"] },
  { to: "/connectors", label: "Connectors", icon: Database, color: "var(--accent)" },
  { to: "/api-keys", label: "API keys", icon: KeyRound, color: "var(--warn)" },
  { to: "/bindings", label: "Bindings", icon: Waypoints, color: "var(--accent)" },
  { to: "/settings", label: "Settings", icon: SettingsIcon, color: "var(--text-3)", section: "System" },
]

// navMetaForPath resolves a pathname to its owning section by longest matching
// prefix (so /providers/foo → Providers). Returns undefined for paths no section
// claims (e.g. /login).
export function navMetaForPath(pathname: string): NavMeta | undefined {
  let best: NavMeta | undefined
  let bestLen = -1
  for (const item of NAV) {
    for (const prefix of item.match ?? [item.to]) {
      if ((pathname === prefix || pathname.startsWith(prefix + "/")) && prefix.length > bestLen) {
        best = item
        bestLen = prefix.length
      }
    }
  }
  return best
}
