import { redirect } from "next/navigation";
import BugBoard from "@/components/BugBoard";
import LocalTime from "@/components/LocalTime";
import SectionAppNav from "@/components/SectionAppNav";
import { Card } from "@/components/ui";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadBugBoard } from "@/lib/project-bugs";
import { BUG_SOURCES, canSeeSection } from "@/lib/test-sections";

export const dynamic = "force-dynamic";

/** One app's automation: the runner's latest runs, then the bugs it filed. */
export default async function AutomationTestingAppPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { level, profile } = await requireProfile();
  const viewer = { level, skills: profile.skills };
  if (!canSeeSection("automation", viewer)) redirect(`/manual-testing/${projectId}`);
  const supabase = await createClient();
  const [{ project, board }, { data: runs }] = await Promise.all([
    loadBugBoard(projectId, { sources: BUG_SOURCES.automation }),
    supabase
      .from("automation_runs")
      .select("id, suite, passed, failed, broken, skipped, created_at, release:releases!inner(project_id, version)")
      .eq("release.project_id", projectId)
      .order("created_at", { ascending: false })
      .limit(15),
  ]);
  return (
    <div>
      <SectionAppNav section="automation" projectId={projectId} projectName={project.name} viewer={viewer} />
      <Card className="mb-4 overflow-x-auto p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Latest runs</h2>
        {(runs ?? []).length === 0 ? (
          <p className="text-sm text-slate-500">The runner hasn&apos;t filed a run for this app yet.</p>
        ) : (
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="text-xs text-slate-500">
                <th className="py-1 pr-3 font-medium">When</th>
                <th className="py-1 pr-3 font-medium">Version</th>
                <th className="py-1 pr-3 font-medium">Suite</th>
                <th className="py-1 pr-3 font-medium">Passed</th>
                <th className="py-1 pr-3 font-medium">Failed</th>
                <th className="py-1 pr-3 font-medium">Skipped</th>
              </tr>
            </thead>
            <tbody>
              {(runs ?? []).map((r) => (
                <tr key={r.id} className="border-t border-slate-100">
                  <td className="py-1 pr-3">
                    <LocalTime value={r.created_at} />
                  </td>
                  <td className="py-1 pr-3">v{r.release?.version}</td>
                  <td className="max-w-[18rem] truncate py-1 pr-3" title={r.suite}>
                    {r.suite}
                  </td>
                  <td className="py-1 pr-3 text-green-700">{r.passed}</td>
                  <td className={r.failed + r.broken > 0 ? "py-1 pr-3 font-medium text-red-700" : "py-1 pr-3"}>{r.failed + r.broken}</td>
                  <td className="py-1 pr-3 text-slate-500">{r.skipped}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
      <BugBoard
        {...board}
        scope={{
          title: "Automation bugs",
          note: "Filed by the aktrade test runner. Bugs logged by hand are under Manual Testing.",
          allowNew: false,
        }}
      />
    </div>
  );
}
