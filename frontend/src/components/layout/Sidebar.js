"use client";

import { santaReleased } from "@/lib/santa-release";

import { Suspense } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { Flame, Flower2, Moon, PanelLeftClose, PanelLeftOpen, PartyPopper, Snowflake, Sparkles, Wind, Palette, Flag } from "lucide-react";
import { useFestiveTheme } from "@/components/theme/FestiveTheme";

const brandIcons = { christmas: Snowflake, newyear: PartyPopper, kite: Wind, republic: Flag, holi: Palette, diwali: Flame, eid: Moon, navratri: Flower2 };
import Button from "@/components/ui/Button";
import { dashboardHome, dashboardLinks, isDashboardRouteActive } from "@/lib/dashboard-navigation";

export function DashboardBrand({ onNavigate }) {
  const Icon = brandIcons[useFestiveTheme()?.id] ?? Sparkles;
  return (
    <Link className="jm-brand" href="/dashboard" aria-label="Jashn-Mate dashboard" onNavigate={onNavigate}>
      <span className="jm-brand-icon"><Icon aria-hidden="true" /></span>
      <span className="jm-brand-name">Jashn<span>-</span>Mate</span>
    </Link>
  );
}

function NavigationLinks({ pathname, onNavigate }) {
  const groups = [
    { label: "Workspace", entries: [dashboardHome, dashboardLinks.events, dashboardLinks.festival, dashboardLinks.planner] },
    { label: "Tools", entries: [dashboardLinks.calendar, dashboardLinks.gifts, dashboardLinks.navigation, dashboardLinks.reminders, dashboardLinks.assistant, dashboardLinks.settings, ...(santaReleased ? [dashboardLinks.santa] : [])] },
  ];

  return (
    <nav aria-label="Dashboard navigation" className="jm-nav">
      {groups.map(({ label, entries }) => (
        <div key={label} className="jm-nav-group">
          <p className="jm-nav-group-label">{label}</p>
          <ul>
            {entries.map(({ href, label, icon: Icon, available }) => {
              const active = isDashboardRouteActive(pathname, href);
              const className = "jm-nav-item" + (active ? " is-active" : "");
              const content = (
                <>
                  <Icon aria-hidden="true" />
                  <span className="jm-nav-label">{label}</span>
                  {!available && <span className="jm-nav-status">Coming later</span>}
                </>
              );

              return (
                <li key={label}>
                  {available ? (
                    <Link href={href} title={label} className={className}
                      aria-current={active ? "page" : undefined} onNavigate={onNavigate}>
                      {content}
                    </Link>
                  ) : (
                    <span role="link" aria-disabled="true" aria-current={active ? "page" : undefined}
                      title={label + " (coming later)"} className={className}>
                      {content}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function ActiveNavigationLinks({ onNavigate }) {
  const pathname = usePathname();
  return <NavigationLinks pathname={pathname} onNavigate={onNavigate} />;
}

export function DashboardNavigation({ onNavigate }) {
  return (
    <Suspense fallback={<NavigationLinks onNavigate={onNavigate} />}>
      <ActiveNavigationLinks onNavigate={onNavigate} />
    </Suspense>
  );
}

export default function Sidebar({ collapsed, onToggle }) {
  const ToggleIcon = collapsed ? PanelLeftOpen : PanelLeftClose;
  return (
    <aside className="jm-sidebar">
      <DashboardBrand />
      <div id="jm-desktop-navigation"><DashboardNavigation /></div>
      <Button variant="sidebar" aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}
        aria-expanded={!collapsed} aria-controls="jm-desktop-navigation" onClick={onToggle}>
        <ToggleIcon aria-hidden="true" />
        <span className="jm-nav-label">Collapse sidebar</span>
      </Button>
    </aside>
  );
}
