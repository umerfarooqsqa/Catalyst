"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cx } from "@/components/ui";
import type { Project, RoleLevel } from "@/lib/types/models";
import { canAdminister, canSeeAutomation, canManageProjects } from "@/lib/permissions";
import { canSeeSection } from "@/lib/test-sections";
import { canSeeFailurePoints } from "@/lib/failure-points";
import AndroidAppButton from "@/components/AndroidAppButton";
import { forgetPushOnThisDevice } from "@/lib/push-client";
import { isSeparateArea, isTradecast, isWebTradecast, seesMain, seesTradecast, seesWebTradecast } from "@/lib/tradecast";

/* --- tiny inline icon set (16px, currentColor) --- */
const I = {
  home: "M2 8.5 8 3l6 5.5M4 7.5V13h3v-3h2v3h3V7.5",
  queue: "M2.5 4h11M2.5 8h11M2.5 12h7",
  library: "M3 2.5h3.2v11H3zM6.8 2.5H10v11H6.8zM11 3.4l2.2.6-2.6 10-2.2-.6z",
  robot: "M4 5.5h8a1.5 1.5 0 0 1 1.5 1.5v4A1.5 1.5 0 0 1 12 12.5H4A1.5 1.5 0 0 1 2.5 11V7A1.5 1.5 0 0 1 4 5.5zM8 5.5V3M6 8.5v.5M10 8.5v.5",
  bell: "M8 2a3 3 0 0 0-3 3v3l-1.2 2.2h8.4L11 8V5a3 3 0 0 0-3-3zM6.5 12.5a1.5 1.5 0 0 0 3 0",
  folder: "M2 4.5A1.5 1.5 0 0 1 3.5 3h2.2l1.2 1.5h5.6A1.5 1.5 0 0 1 16 6v6a1.5 1.5 0 0 1-1.5 1.5h-11A1.5 1.5 0 0 1 1 12V4.5z",
  users: "M6 8a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5zm5 0a2 2 0 1 0 0-4M2 14v-1a3 3 0 0 1 3-3h2a3 3 0 0 1 3 3v1m1-1v-.5a2.5 2.5 0 0 0-2-2.45",
  shield: "M8 1.5 3 3.2V8c0 3 2.2 5.3 5 6.5 2.8-1.2 5-3.5 5-6.5V3.2z",
  clock: "M8 3.5a4.5 4.5 0 1 0 0 9 4.5 4.5 0 0 0 0-9zM8 5.5V8l1.8 1",
  tag: "M2.5 2.5h5L14 9l-4.5 4.5L3 7V2.5zM5 5a.6.6 0 1 0 0-1.2A.6.6 0 0 0 5 5z",
  play: "M5 3.2v9.6L12.5 8z",
  signal: "M2.5 12.5 6 8l2.5 2.5L13.5 4M10.5 4h3v3",
  bolt: "M9 1.5 3.5 9H8l-1 5.5L12.5 7H8z",
  clipboard: "M5.5 2.5h5v2h-5zM4.5 3.5H3v10h10v-10h-1.5M5.5 9l1.8 1.8L10.5 7.5",
} as const;

function Icon({ d }: { d: string }) {
  return (
    <svg
      width="15"
      height="15"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.4"
      strokeLinecap="round"
      strokeLinejoin="round"
      className="shrink-0"
    >
      <path d={d} />
    </svg>
  );
}

export default function Sidebar({
  projects,
  userPlatform,
  level,
  skills = null,
  roleLabel,
  fullName,
  onNavigate,
  onCollapse,
}: {
  projects: Pick<Project, "id" | "name" | "platform">[];
  /** null = every platform; 'tradecast' / 'web_tradecast' = only that area (0064 / 0077) */
  userPlatform: string | null;
  level: RoleLevel;
  /** role categories (profiles.skills): App health members see Crashlytics (0058) */
  skills?: string[] | null;
  roleLabel: string;
  fullName: string;
  onNavigate?: () => void;
  onCollapse?: () => void;
}) {
  const pathname = usePathname();
  const active = (href: string) =>
    // the libraries are their own links, so each area's projects link matches only itself
    pathname === href || (href !== "/tradecast" && href !== "/web-tradecast" && pathname.startsWith(href + "/"));
  // Tradecast (0064) and Web Tradecast (0077) are their own areas: each its own section, never
  // in the main project list
  const mainProjects = projects.filter((p) => !isSeparateArea(p));
  const tradecastProjects = projects.filter(isTradecast);
  const webTradecastProjects = projects.filter(isWebTradecast);
  const main = seesMain(userPlatform);
  const tradecast = seesTradecast(userPlatform);
  const webTradecast = seesWebTradecast(userPlatform);

  const NavLink = ({
    href,
    label,
    icon,
  }: {
    href: string;
    label: string;
    icon?: keyof typeof I;
  }) => (
    <Link
      href={href}
      onClick={onNavigate}
      className={cx(
        "flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-[13px] transition-colors",
        active(href)
          ? "bg-brand-soft font-semibold text-brand-fg shadow-[inset_3px_0_0_0_theme(colors.brand.DEFAULT)]"
          : "text-slate-600 hover:bg-white hover:text-slate-900",
      )}
    >
      {icon ? <Icon d={I[icon]} /> : <span className="w-[15px]" />}
      <span className="truncate">{label}</span>
    </Link>
  );

  const SectionLabel = ({
    children,
    action,
  }: {
    children: React.ReactNode;
    action?: React.ReactNode;
  }) => (
    <div className="flex items-center justify-between px-2.5 pb-1 pt-5">
      <span className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
        {children}
      </span>
      {action}
    </div>
  );

  return (
    <aside className="flex h-full w-64 shrink-0 flex-col border-r border-grid-line bg-grid-head/60">
      <div className="flex items-center gap-2 border-b border-grid-line px-3 py-2.5">
        <img src="/brand/logo-mark.png" alt="Catalyst" className="h-8 w-8 shrink-0 object-contain" />
        <div>
          <div className="text-[13px] font-semibold leading-none text-slate-800">
            Catalyst
          </div>
          <div className="text-[10px] text-slate-400">Task &amp; Bug Tracking</div>
        </div>
        {onCollapse && (
          <button
            onClick={onCollapse}
            title="Collapse sidebar"
            aria-label="Collapse sidebar"
            className="ml-auto rounded-sm p-1 text-slate-400 hover:bg-white hover:text-slate-700"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none">
              <path
                d="M10 3 5 8l5 5"
                stroke="currentColor"
                strokeWidth="1.6"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            </svg>
          </button>
        )}
      </div>

      <nav className="flex-1 space-y-0.5 overflow-y-auto p-2">
        <NavLink href="/dashboard" label="Home" icon="home" />
        <NavLink href="/my-queue" label="My Queue" icon="queue" />
        {main && <NavLink href="/master-library" label="Bug Library" icon="library" />}
        {canSeeAutomation(level) && <NavLink href="/automation" label="Automation" icon="robot" />}
        <NavLink href="/notifications" label="Notifications" icon="bell" />

        {/* one kind of bug each, across every app (lib/test-sections.ts, 2026-11-26) */}
        {main && (
          <>
            <SectionLabel>Testing</SectionLabel>
            {canSeeSection("crashlytics", { level, skills }) && <NavLink href="/crashlytics" label="Crashlytics" icon="bolt" />}
            {canSeeSection("automation", { level }) && <NavLink href="/automation-testing" label="Automation Testing" icon="robot" />}
            <NavLink href="/manual-testing" label="Manual Testing" icon="clipboard" />
            {/* Kinetic MainServer failure-point register (2026-12-02, lib/failure-points.ts) */}
            {canSeeFailurePoints(userPlatform) && <NavLink href="/failure-points" label="Failure points" icon="shield" />}
            {canSeeFailurePoints(userPlatform) && <NavLink href="/house-health" label="House health" icon="signal" />}
          </>
        )}

        {main && (
          <>
            <SectionLabel
              action={
                canManageProjects(level) && (
                  <Link
                    href="/projects?new=1"
                    onClick={onNavigate}
                    title="New project"
                    aria-label="New project"
                    className="-my-1 rounded-md px-1.5 text-base leading-none text-brand-fg hover:bg-white"
                  >
                    +
                  </Link>
                )
              }
            >
              Projects
            </SectionLabel>
            {mainProjects.length === 0 ? (
              <p className="px-2.5 text-xs text-slate-400">No projects yet</p>
            ) : (
              mainProjects.map((p) => (
                <NavLink
                  key={p.id}
                  href={`/projects/${p.id}`}
                  label={p.name}
                  icon="folder"
                />
              ))
            )}
            <NavLink href="/projects" label="All projects" />
          </>
        )}

        {tradecast && (
          <>
            <SectionLabel
              action={
                canManageProjects(level) && (
                  <Link
                    href="/tradecast?new=1"
                    onClick={onNavigate}
                    title="New Tradecast project"
                    aria-label="New Tradecast project"
                    className="-my-1 rounded-md px-1.5 text-base leading-none text-brand-fg hover:bg-white"
                  >
                    +
                  </Link>
                )
              }
            >
              Tradecast
            </SectionLabel>
            <NavLink href="/tradecast/library" label="Tradecast Bug Library" icon="library" />
            {tradecastProjects.map((p) => (
              <NavLink key={p.id} href={`/projects/${p.id}`} label={p.name} icon="signal" />
            ))}
            <NavLink href="/tradecast" label={tradecastProjects.length ? "All Tradecast projects" : "Tradecast projects"} />
          </>
        )}

        {webTradecast && (
          <>
            <SectionLabel
              action={
                canManageProjects(level) && (
                  <Link
                    href="/web-tradecast?new=1"
                    onClick={onNavigate}
                    title="New Web Tradecast project"
                    aria-label="New Web Tradecast project"
                    className="-my-1 rounded-md px-1.5 text-base leading-none text-brand-fg hover:bg-white"
                  >
                    +
                  </Link>
                )
              }
            >
              Web Tradecast
            </SectionLabel>
            <NavLink href="/web-tradecast/library" label="Web Tradecast Bug Library" icon="library" />
            {webTradecastProjects.map((p) => (
              <NavLink key={p.id} href={`/projects/${p.id}`} label={p.name} icon="signal" />
            ))}
            <NavLink
              href="/web-tradecast"
              label={webTradecastProjects.length ? "All Web Tradecast projects" : "Web Tradecast projects"}
            />
          </>
        )}

        {canAdminister(level) && (
          <>
            <SectionLabel>Admin</SectionLabel>
            <NavLink href="/admin/users" label="Users" icon="users" />
            <NavLink href="/admin/roles" label="Roles" icon="shield" />
            <NavLink href="/admin/role-categories" label="Role categories" icon="users" />
            <NavLink href="/admin/categories" label="Bug categories" icon="tag" />
            <NavLink href="/admin/google-play" label="Google Play" icon="play" />
            <NavLink href="/admin/audit-log" label="Audit log" icon="clock" />
          </>
        )}
      </nav>

      <div className="border-t border-grid-line p-2">
        <div className="flex items-center gap-2 px-1">
          <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-soft text-[11px] font-semibold text-brand-fg">
            {fullName
              .split(/\s+/)
              .filter(Boolean)
              .slice(0, 2)
              .map((p) => p[0]?.toUpperCase())
              .join("")}
          </div>
          <div className="min-w-0">
            <div className="truncate text-[13px] font-medium text-slate-700">
              {fullName}
            </div>
            <div className="text-[11px] text-slate-500">{roleLabel}</div>
          </div>
        </div>
        <AndroidAppButton variant="sidebar" />
        <form
          action="/auth/signout"
          method="post"
          onSubmit={(e) => {
            // stop this device getting this person's pushes, then sign out
            e.preventDefault();
            const form = e.currentTarget;
            forgetPushOnThisDevice().finally(() => form.submit());
          }}
        >
          <button
            type="submit"
            className="mt-2 w-full rounded-md border border-slate-300 bg-white px-2 py-1 text-xs font-medium text-slate-600 hover:border-red-300 hover:bg-red-50 hover:text-red-600"
          >
            Sign out
          </button>
        </form>
      </div>
    </aside>
  );
}
