import { redirect } from "next/navigation";
import LocalTime from "@/components/LocalTime";
import { requireProfile, getProjects } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import SectionIndex, { countBugs, mainApps, OPEN_STATUSES } from "@/components/SectionIndex";
import { BUG_SOURCES, canSeeSection } from "@/lib/test-sections";

export const dynamic = "force-dynamic";

/** Automation Testing: every app with its automation bugs and the runner's latest run. */
export default async function AutomationTestingPage() {
  const { level } = await requireProfile();
  if (!canSeeSection("automation", { level })) redirect("/manual-testing");
  const supabase = await createClient();
  const [projects, { data: counts }, { data: runs }] = await Promise.all([
    getProjects(),
    supabase.rpc("bug_section_counts", { p_sources: BUG_SOURCES.automation }),
    supabase
      .from("automation_runs")
      .select("passed, failed, broken, skipped, created_at, release:releases!inner(project_id, version)")
      .order("created_at", { ascending: false })
      .limit(500),
  ]);
  const n = countBugs(counts);
  const lastRun = new Map<string, NonNullable<typeof runs>[number]>();
  for (const r of runs ?? []) if (r.release && !lastRun.has(r.release.project_id)) lastRun.set(r.release.project_id, r);

  const rows = mainApps(projects).map((p) => {
    const r = lastRun.get(p.id);
    const bad = r ? r.failed + r.broken : 0;
    return {
      id: p.id,
      name: p.name,
      platform: p.platform,
      cells: [
        n(p.id, OPEN_STATUSES),
        n(p.id),
        r ? (
          <span>
            <LocalTime value={r.created_at} /> · v{r.release?.version} ·{" "}
            <span className="text-green-700">{r.passed} passed</span>
            {bad > 0 && <span className="text-red-700"> · {bad} failed</span>}
            {r.skipped > 0 && <span className="text-slate-500"> · {r.skipped} skipped</span>}
          </span>
        ) : (
          <span className="text-slate-400">no runs yet</span>
        ),
      ],
    };
  });
  return (
    <SectionIndex
      section="automation"
      headers={["Open automation bugs", "All automation bugs", "Latest run"]}
      rows={rows}
      footnote="Runs are the ones the aktrade runner filed in catalyst (Development Portal runs are not counted towards a release)."
    />
  );
}
