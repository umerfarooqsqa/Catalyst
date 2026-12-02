"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import LocalTime from "@/components/LocalTime";
import { Badge, cx } from "@/components/ui";
import { WarningCloseAction } from "@/components/QueueActions";
import { crashlyticsPosted, LEVELS, warningFacts, type WarningLevel } from "@/lib/monitor/levels";
import { androidName } from "@/lib/monitor/rules";
import { createClient } from "@/lib/supabase/client";

/** One build of the app as Play has it, with the target SDK read from it (play_builds, 0059). */
export type AppBuild = { version: string | null; code: number | null; target: number | null; min: number | null };

/** The app's versions, shown on every expanded card of that app. */
export type AppVersions = {
  name: string;
  package: string | null;
  /** projects.current_version: the version QA is testing */
  tested: string | null;
  live: AppBuild | null;
  upcoming: (AppBuild & { status: string | null; track: string | null; fraction: number | null }) | null;
  checkedAt: string | null;
};

export type AppWarningItem = {
  id: string;
  project_id: string;
  level: WarningLevel;
  severity: string;
  source: string;
  kind: string;
  title: string;
  detail: string | null;
  action_url: string | null;
  active: boolean;
  data: unknown;
  first_seen_at: string;
  last_seen_at: string;
  cleared_at: string | null;
  reopened_count: number;
  /** The bug a Critical card was filed as (0065), when this person can see it. */
  bug_id: string | null;
  bug?: { id: string; status: string; assignee: string | null };
  /** "Critical bugs on live" cards: the bugs themselves (open, in progress or reopened). */
  bugs?: { id: string; title: string; status: string; assignee: string | null }[];
};

// Where an app warning came from (migration 0056, lib/monitor).
const WARNING_SOURCE: Record<string, string> = {
  releases: "Play release",
  vitals: "Android vitals",
  crashlytics: "Crashlytics",
  target_api: "Target API",
  portal: "Portal",
  play_email: "Play email",
  monitor_play: "Monitor",
  monitor_vitals: "Monitor",
};
const sourceLabel = (s: string) =>
  WARNING_SOURCE[s] ??
  (s.startsWith("monitor_stale") ? "Checks stopped" : s.startsWith("network_") ? "Network test"
    : s.startsWith("house:") ? (s.endsWith(":silent") ? "House not reporting" : s.endsWith(":deploy") ? "House deploy" : "House Monitor")
    : "Monitor");

const TONE: Record<WarningLevel, { card: string; tab: string; count: string }> = {
  critical: { card: "border-red-300 bg-red-50", tab: "border-red-500 text-red-700", count: "bg-red-600 text-white" },
  new_crashes: { card: "border-fuchsia-300 bg-fuchsia-50", tab: "border-fuchsia-500 text-fuchsia-700", count: "bg-fuchsia-600 text-white" },
  crashlytics: { card: "border-violet-300 bg-violet-50", tab: "border-violet-500 text-violet-700", count: "bg-violet-600 text-white" },
  rates: { card: "border-orange-300 bg-orange-50", tab: "border-orange-500 text-orange-700", count: "bg-orange-600 text-white" },
  live_bugs: { card: "border-rose-300 bg-rose-50", tab: "border-rose-500 text-rose-700", count: "bg-rose-600 text-white" },
  houses: { card: "border-sky-300 bg-sky-50", tab: "border-sky-500 text-sky-700", count: "bg-sky-600 text-white" },
  houses_other: { card: "border-cyan-200 bg-cyan-50", tab: "border-cyan-500 text-cyan-800", count: "bg-cyan-500 text-white" },
  not_critical: { card: "border-amber-300 bg-amber-50", tab: "border-amber-500 text-amber-800", count: "bg-amber-500 text-white" },
  negligible: { card: "border-grid-line bg-white", tab: "border-slate-500 text-slate-700", count: "bg-slate-400 text-white" },
};

function buildText(b: AppBuild | null): string {
  if (!b || (b.version === null && b.code === null)) return "none";
  const name = b.version ?? `build ${b.code}`;
  return b.version && b.code !== null ? `${name} (build ${b.code})` : name;
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <>
      <dt className="text-slate-500">{label}</dt>
      <dd className="min-w-0 break-words text-slate-800">{children}</dd>
    </>
  );
}

function WarningCard({ w, app, open, onToggle }: { w: AppWarningItem; app: AppVersions | undefined; open: boolean; onToggle: () => void }) {
  const facts = warningFacts(w.data);
  // House Monitor cards (0083): a Kinetic house, not an Android app
  const house = w.source.startsWith("house:");
  const fpSeverity = house ? String((w.data as Record<string, unknown> | null)?.fp_severity ?? "") : "";
  const posted = crashlyticsPosted(w.data);
  // a Critical card opens the bug it was filed as (0065); its fix link (Play Console, Gmail) stays
  const href = w.bug ? `/bugs/${w.bug.id}` : (w.action_url ?? `/projects/${w.project_id}`);
  const external = /^https?:/.test(href);
  const fixUrl = w.bug && w.action_url && /^https?:/.test(w.action_url) ? w.action_url : null;
  return (
    <li id={`w-${w.id}`} className={cx("flex scroll-mt-20 flex-col rounded-md border p-3 shadow-card", TONE[w.level].card)}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge tone="slate">{sourceLabel(w.source)}</Badge>
        {house && fpSeverity ? <Badge tone={fpSeverity === "S1" ? "red" : fpSeverity === "S2" ? "amber" : "slate"}>{fpSeverity}</Badge> : null}
        {!house && (app?.live?.version || app?.tested) ? (
          <Badge tone="blue">{app.live?.version ? `Live ${app.live.version}` : `Testing ${app.tested}`}</Badge>
        ) : null}
        {!w.active ? <Badge tone="green">Condition cleared</Badge> : null}
        {w.reopened_count > 0 ? <Badge tone="violet">Back again</Badge> : null}
        {w.bug ? (
          <Badge tone={w.bug.status === "closed" ? "green" : w.bug.status === "fixed" || w.bug.status === "ready_for_retest" ? "amber" : "red"}>
            Bug: {w.bug.status.replace(/_/g, " ")}
            {w.bug.assignee ? ` · ${w.bug.assignee}` : " · unassigned"}
          </Badge>
        ) : null}
      </div>
      <button type="button" onClick={onToggle} aria-expanded={open} className="mt-2 text-left">
        <span className={cx("font-medium leading-snug text-slate-800 hover:text-brand-fg", !open && "line-clamp-3")}>{w.title}</span>
      </button>
      <p className="mt-1 truncate text-xs text-slate-500">{app?.name}</p>
      {posted ? (
        <p className="mt-0.5 text-xs text-slate-600">
          Posted on Crashlytics <LocalTime value={posted} className="font-medium text-slate-800" />
        </p>
      ) : null}
      {w.detail ? <p className={cx("mt-1 whitespace-pre-line text-xs text-slate-600", !open && "line-clamp-2")}>{w.detail}</p> : null}
      {w.bugs?.length ? (
        <ul className="mt-2 space-y-1 text-xs">
          {(open ? w.bugs : w.bugs.slice(0, 3)).map((b) => (
            <li key={b.id} className="flex items-baseline gap-1.5">
              <span className="text-rose-600">●</span>
              <Link href={`/bugs/${b.id}`} className="min-w-0 flex-1 truncate text-slate-800 hover:text-brand-fg hover:underline">
                {b.title}
              </Link>
              <span className="shrink-0 text-slate-500">
                {b.status.replace(/_/g, " ")}
                {b.assignee ? ` · ${b.assignee}` : " · unassigned"}
              </span>
            </li>
          ))}
          {!open && w.bugs.length > 3 ? <li className="text-slate-500">+{w.bugs.length - 3} more</li> : null}
        </ul>
      ) : null}

      {open ? (
        <div className="mt-3 space-y-3 rounded-md border border-grid-line bg-white/70 p-2.5 text-xs">
          {house ? null : <section>
            <h4 className="mb-1 font-semibold text-slate-700">App versions</h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <Row label="App">{app?.name ?? "?"}{app?.package ? <span className="text-slate-500"> · {app.package}</span> : null}</Row>
              <Row label="QA is testing">{app?.tested ?? "no version set"}</Row>
              <Row label="Live on Play">
                {buildText(app?.live ?? null)}
                {app?.live?.target ? ` · targets ${androidName(app.live.target)}` : null}
                {app?.live?.min ? ` · min API ${app.live.min}` : null}
              </Row>
              {app?.upcoming ? (
                <Row label="Upcoming">
                  {buildText(app.upcoming)}
                  {app.upcoming.status ? ` · ${app.upcoming.status.replace(/_/g, " ").toLowerCase()}` : null}
                  {app.upcoming.fraction ? ` · ${Math.round(app.upcoming.fraction * 100)}% rollout` : null}
                  {app.upcoming.target ? ` · targets ${androidName(app.upcoming.target)}` : null}
                </Row>
              ) : null}
              {app?.checkedAt ? (
                <Row label="Play checked">
                  <LocalTime value={app.checkedAt} />
                </Row>
              ) : null}
            </dl>
          </section>}
          {facts.length > 0 ? (
            <section>
              <h4 className="mb-1 font-semibold text-slate-700">This warning</h4>
              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
                {facts.map((f) => (
                  <Row key={f.label} label={f.label}>{f.time ? <LocalTime value={f.value} /> : f.value}</Row>
                ))}
              </dl>
            </section>
          ) : null}
          <section>
            <h4 className="mb-1 font-semibold text-slate-700">History</h4>
            <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
              <Row label="Level">
                {LEVELS.find((l) => l.key === w.level)?.label}
                {w.level === "live_bugs" ? "" : house ? ` (${fpSeverity || "?"} on the failure-point scale)` : ` (${w.severity === "critical" ? "red" : "amber"} on Google's scale)`}
              </Row>
              <Row label="First seen"><LocalTime value={w.first_seen_at} /></Row>
              <Row label="Last seen"><LocalTime value={w.last_seen_at} /></Row>
              {w.cleared_at ? <Row label="Cleared"><LocalTime value={w.cleared_at} /></Row> : null}
              {w.reopened_count > 0 ? <Row label="Came back">{w.reopened_count}×</Row> : null}
              <Row label="Check">{w.kind.replace(/_/g, " ")}</Row>
            </dl>
          </section>
        </div>
      ) : null}

      <div className="flex-1" />
      <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-grid-line pt-2.5">
        <WarningCloseAction warningId={w.id} />
        <button type="button" onClick={onToggle} className="text-xs font-medium text-slate-600 hover:underline">
          {open ? "Less ▴" : "Details ▾"}
        </button>
        {fixUrl ? (
          <a href={fixUrl} target="_blank" rel="noreferrer" className="ml-auto text-xs font-medium text-slate-600 hover:underline">
            Where to fix ↗
          </a>
        ) : null}
        {external ? (
          <a href={href} target="_blank" rel="noreferrer" className={cx(!fixUrl && "ml-auto", "text-xs font-medium text-brand-fg hover:underline")}>
            Open ↗
          </a>
        ) : (
          <Link href={href} className={cx(!fixUrl && "ml-auto", "text-xs font-medium text-brand-fg hover:underline")}>
            {w.bug ? "Open bug ↗" : "Open ↗"}
          </Link>
        )}
      </div>
    </li>
  );
}

/** The House Monitor's tabs (0083); every other level is an Android app's. */
const HOUSE_LEVELS = new Set<WarningLevel>(["houses", "houses_other"]);

/** Tabs whose cards are grouped by house (app). */
const BY_HOUSE = new Set<WarningLevel>(["crashlytics", "rates"]);

/** The cards per app, apps by name A-Z; each group keeps the cards' order. */
function byHouse(cards: AppWarningItem[], apps: Record<string, AppVersions>) {
  const groups = new Map<string, { projectId: string; name: string; cards: AppWarningItem[] }>();
  for (const w of cards) {
    const g = groups.get(w.project_id) ?? { projectId: w.project_id, name: apps[w.project_id]?.name ?? "?", cards: [] };
    g.cards.push(w);
    groups.set(w.project_id, g);
  }
  return [...groups.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * My Queue's App warnings for App health: one tab per level (lib/monitor/levels.ts), each card
 * opening in place to the full text, the app's versions on Play and the warning's own facts.
 * A link to /my-queue#w-<id> (bell, push, email) picks that card's tab and opens it.
 */
/**
 * "Email me" for one tab (0063): this person's switch in app_warning_email_prefs; the bell follows
 * it, so cards, bells and emails stay equal. Saved at once; a failed save puts the switch back.
 */
function EmailSwitch({ level, userId, on, onChange }: { level: WarningLevel; userId: string; on: boolean; onChange: (v: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function flip() {
    const next = !on;
    setBusy(true);
    setErr(null);
    onChange(next);
    const { error } = await createClient()
      .from("app_warning_email_prefs")
      .upsert({ user_id: userId, category: level, enabled: next, updated_at: new Date().toISOString() });
    setBusy(false);
    if (error) {
      onChange(!next);
      setErr(error.message);
    }
  }
  return (
    <span className="inline-flex items-center gap-2">
      <button
        type="button"
        role="switch"
        aria-checked={on}
        disabled={busy}
        onClick={flip}
        className={cx("relative h-4 w-7 shrink-0 rounded-full transition-colors disabled:opacity-60", on ? "bg-brand" : "bg-slate-300")}
      >
        <span className={cx("absolute top-0.5 h-3 w-3 rounded-full bg-white shadow transition-all", on ? "left-3.5" : "left-0.5")} />
      </button>
      <span className="text-xs text-slate-600">
        {on ? "Emails on: new warnings here email you and ring the bell" : "Emails off: these stay in My Queue only"}
      </span>
      {err ? <span className="text-xs text-red-600">{err}</span> : null}
    </span>
  );
}

export default function AppWarningsSection({
  items,
  apps,
  userId,
  emailPrefs,
  scope = "apps",
}: {
  items: AppWarningItem[];
  /** which tabs: the Android apps' (App health), the Kinetic houses' (House Monitor, 0083), or both */
  scope?: "apps" | "houses" | "all";
  apps: Record<string, AppVersions>;
  userId: string;
  /** this person's switches; a tab without a row keeps its default (LEVELS emailDefault) */
  emailPrefs: Partial<Record<WarningLevel, boolean>>;
}) {
  const [emailOn, setEmailOn] = useState<Record<WarningLevel, boolean>>(
    () => Object.fromEntries(LEVELS.map((l) => [l.key, emailPrefs[l.key] ?? l.emailDefault])) as Record<WarningLevel, boolean>,
  );
  const tabs = LEVELS.filter((l) => scope === "all" || (scope === "houses") === HOUSE_LEVELS.has(l.key));
  const counts = Object.fromEntries(LEVELS.map((l) => [l.key, items.filter((w) => w.level === l.key).length])) as Record<WarningLevel, number>;
  const [level, setLevel] = useState<WarningLevel>(() => tabs.find((l) => counts[l.key] > 0)?.key ?? tabs[0]?.key ?? "critical");
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    function follow() {
      const id = /^#w-(.+)$/.exec(window.location.hash)?.[1];
      const w = id ? items.find((x) => x.id === id) : undefined;
      if (!w) return;
      setLevel(w.level);
      setOpen((s) => new Set(s).add(w.id));
      requestAnimationFrame(() => document.getElementById(`w-${w.id}`)?.scrollIntoView({ block: "start" }));
    }
    follow();
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [items]);

  const toggle = (id: string) =>
    setOpen((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  // Crashlytics cards in the order Crashlytics recorded them, newest first (cards without a time
  // yet last); the other tabs keep the page's order (by app)
  const postedAt = (w: AppWarningItem) => {
    const p = crashlyticsPosted(w.data);
    return p ? new Date(p).getTime() : 0;
  };
  const shown = items.filter((w) => w.level === level);
  if (level === "crashlytics") shown.sort((a, b) => postedAt(b) - postedAt(a));
  const hint = LEVELS.find((l) => l.key === level)?.hint;
  // Firebase Crashlytics and Crash & ANR rates are listed house by house (2026-11-24, asked by
  // the user): one group per app, apps A-Z; inside a group the tab's own order is kept
  const groups = BY_HOUSE.has(level) ? byHouse(shown, apps) : null;

  return (
    <section className="mb-8">
      <h2 className="mb-2 text-sm font-semibold text-slate-700">
        {scope === "houses" ? "House warnings" : "App warnings"} ({items.length})
        <span className="ml-1 font-normal text-slate-500">
          {scope === "houses" ? "· found by the House Monitor on Kinetic houses" : scope === "all" ? "· Google Play apps and Kinetic houses" : "· found on Google Play, for App health"}
        </span>
      </h2>
      <div role="tablist" className="mb-2 flex flex-wrap gap-1 border-b border-grid-line">
        {tabs.map((l) => (
          <button
            key={l.key}
            role="tab"
            type="button"
            aria-selected={level === l.key}
            onClick={() => setLevel(l.key)}
            className={cx(
              "-mb-px flex items-center gap-1.5 border-b-2 px-3 py-1.5 text-xs font-medium",
              level === l.key ? TONE[l.key].tab : "border-transparent text-slate-500 hover:text-slate-700",
            )}
          >
            {l.label}
            {emailOn[l.key] ? (
              <span title="Emails on" aria-label="emails on">
                ✉
              </span>
            ) : null}
            <span className={cx("rounded-full px-1.5 text-[10px] leading-4", counts[l.key] ? TONE[l.key].count : "bg-slate-100 text-slate-500")}>
              {counts[l.key]}
            </span>
          </button>
        ))}
        {shown.length > 1 ? (
          <button
            type="button"
            onClick={() => setOpen((s) => (shown.every((w) => s.has(w.id)) ? new Set() : new Set(shown.map((w) => w.id))))}
            className="ml-auto self-center text-xs font-medium text-slate-600 hover:underline"
          >
            {shown.every((w) => open.has(w.id)) ? "Collapse all" : "Expand all"}
          </button>
        ) : null}
      </div>
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-slate-500">{hint}</p>
        <EmailSwitch level={level} userId={userId} on={emailOn[level]} onChange={(v) => setEmailOn((s) => ({ ...s, [level]: v }))} />
      </div>
      {groups && groups.length > 0 ? (
        <>
          {groups.length > 1 ? (
            <nav aria-label="Houses" className="mb-3 flex flex-wrap gap-1.5">
              {groups.map((g) => (
                <a
                  key={g.projectId}
                  href={`#h-${level}-${g.projectId}`}
                  className="inline-flex items-center gap-1 rounded-full border border-grid-line bg-white px-2 py-0.5 text-xs text-slate-700 hover:border-slate-400"
                >
                  {g.name}
                  <span className={cx("rounded-full px-1.5 text-[10px] leading-4", TONE[level].count)}>{g.cards.length}</span>
                </a>
              ))}
            </nav>
          ) : null}
          <div className="space-y-4">
            {groups.map((g) => (
              <section key={g.projectId} id={`h-${level}-${g.projectId}`} className="scroll-mt-20">
                <h3 className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-slate-700">
                  <Link href={`/projects/${g.projectId}`} className="hover:text-brand-fg hover:underline">
                    {g.name}
                  </Link>
                  <span className={cx("rounded-full px-1.5 text-[10px] font-medium leading-4", TONE[level].count)}>{g.cards.length}</span>
                </h3>
                <ul className="grid items-start gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {g.cards.map((w) => (
                    <WarningCard key={w.id} w={w} app={apps[w.project_id]} open={open.has(w.id)} onToggle={() => toggle(w.id)} />
                  ))}
                </ul>
              </section>
            ))}
          </div>
        </>
      ) : shown.length > 0 ? (
        <ul className="grid items-start gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((w) => (
            <WarningCard key={w.id} w={w} app={apps[w.project_id]} open={open.has(w.id)} onToggle={() => toggle(w.id)} />
          ))}
        </ul>
      ) : (
        <p className="rounded-md border border-dashed border-grid-line p-4 text-center text-xs text-slate-500">
          Nothing at this level.
        </p>
      )}
    </section>
  );
}
