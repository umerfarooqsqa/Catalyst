import { redirect } from "next/navigation";
import { requireProfile, getProjects } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import SectionIndex, { mainApps, OPEN_STATUSES } from "@/components/SectionIndex";
import { Badge } from "@/components/ui";
import { CRASH_SOURCES, canSeeSection } from "@/lib/test-sections";
import { crashBugIds, rateHistory, rateLimits } from "@/lib/crash-data";

export const dynamic = "force-dynamic";

const pct = (v: number) => `${(v * 100).toFixed(2)}%`;

/** Crashlytics: every app with its Firebase Crashlytics + Google Play vitals picture. */
export default async function CrashlyticsPage() {
  const { level, profile } = await requireProfile();
  if (!canSeeSection("crashlytics", { level, skills: profile.skills })) redirect("/manual-testing");
  const supabase = await createClient();
  const projects = mainApps(await getProjects());
  const ids = projects.map((p) => p.id);
  const [{ data: cards }, { data: checks }, history, limits, filed] = await Promise.all([
    supabase
      .from("app_warnings")
      .select("project_id, severity, active, source")
      .eq("status", "open")
      .in("source", CRASH_SOURCES)
      .limit(5000),
    supabase.from("app_monitor_checks").select("project_id, check").in("check", ["vitals", "crashlytics"]),
    rateHistory(supabase, ids, 10),
    rateLimits(supabase),
    crashBugIds(supabase),
  ]);
  // open crash bugs: the bugs those cards were filed as, still being worked on
  const bugIds = [...new Set(filed.map((f) => f.bug_id))];
  const openBugs = new Map<string, number>();
  for (let i = 0; i < bugIds.length; i += 200) {
    const { data } = await supabase.from("bugs").select("project_id, status").in("id", bugIds.slice(i, i + 200));
    for (const b of data ?? []) if (OPEN_STATUSES.includes(b.status)) openBugs.set(b.project_id, (openBugs.get(b.project_id) ?? 0) + 1);
  }
  const latest = (id: string, metric: string) => history.find((h) => h.project_id === id && h.metric === metric);
  const watched = (id: string, check: string) => (checks ?? []).some((c) => c.project_id === id && c.check === check);
  const rate = (id: string, metric: string, limit: number) => {
    const h = latest(id, metric);
    if (!h) return <span className="text-slate-400">—</span>;
    const over = Number(h.rate) >= limit;
    return <span className={over ? "font-medium text-red-700" : ""}>{pct(Number(h.rate))}{over ? " ⚠" : ""}</span>;
  };

  const rows = projects
    .map((p) => {
      const mine = (cards ?? []).filter((c) => c.project_id === p.id);
      const critical = mine.filter((c) => c.severity === "critical" && c.active).length;
      return {
        sort: [-critical, p.name] as const,
        row: {
          id: p.id,
          name: p.name,
          platform: p.platform,
          cells: [
            critical ? <Badge tone="red">{critical} critical</Badge> : <span className="text-slate-400">0</span>,
            mine.length,
            openBugs.get(p.id) ?? 0,
            rate(p.id, "crash_rate", limits.crash),
            rate(p.id, "anr_rate", limits.anr),
            <span key="w" className="flex flex-wrap gap-1">
              {watched(p.id, "crashlytics") && <Badge tone="violet">Firebase</Badge>}
              {watched(p.id, "vitals") && <Badge tone="blue">Google Play</Badge>}
              {!watched(p.id, "crashlytics") && !watched(p.id, "vitals") && <span className="text-slate-400">not watched</span>}
            </span>,
          ],
        },
      };
    })
    .sort((a, b) => a.sort[0] - b.sort[0] || a.sort[1].localeCompare(b.sort[1]))
    .map((x) => x.row);

  return (
    <SectionIndex
      section="crashlytics"
      headers={["Critical cards", "Open cards", "Open crash bugs", "Crash rate", "ANR rate", "Watched by"]}
      rows={rows}
      footnote={`Crash and ANR rates are Google Play's user-perceived 28-day rates (Android only); ⚠ = at or over Google's limit (crash ${pct(limits.crash)}, ANR ${pct(limits.anr)}). Firebase Crashlytics covers Android and iOS apps linked on Admin → Google Play.`}
    />
  );
}
