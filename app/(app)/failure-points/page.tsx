import { redirect } from "next/navigation";
import { requireProfile, getUserPlatform } from "@/lib/auth";
import { canCreateBugs, canManageProjects } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui";
import FailurePoints from "@/components/FailurePoints";
import { FP_CATALOG, findKineticProject } from "@/lib/failure-points-server";
import { canSeeFailurePoints } from "@/lib/failure-points";

export const dynamic = "force-dynamic";

/**
 * Failure points (2026-12-02): the Kinetic MainServer failure-point register (cats-infra
 * reference/failure-points.json), with "File as bug" into the Kinetic MainServer project and
 * import of the incident files Deploy-MainServer.ps1 v3 writes on a house.
 * Seen by everyone not bound to one platform (the same people who see a no-platform project).
 */
export default async function FailurePointsPage() {
  const { level } = await requireProfile();
  const platform = await getUserPlatform();
  if (!canSeeFailurePoints(platform)) redirect("/dashboard");

  const supabase = await createClient();
  const project = await findKineticProject(supabase);
  let versions: string[] = [];
  let filed: { key: string; id: string; status: string }[] = [];
  const live: Record<string, number> = {};
  if (project) {
    // House Monitor (0083): where each failure point is open and still true right now
    const { data: cards } = await supabase
      .from("app_warnings")
      .select("data")
      .eq("project_id", project.id)
      .like("source", "house:%")
      .eq("status", "open")
      .eq("active", true);
    const seen = new Set<string>();
    for (const c of cards ?? []) {
      const d = (c.data ?? {}) as { fp_id?: string; house_id?: string };
      if (!d.fp_id || !d.house_id || seen.has(`${d.fp_id}|${d.house_id}`)) continue;
      seen.add(`${d.fp_id}|${d.house_id}`);
      live[d.fp_id] = (live[d.fp_id] ?? 0) + 1;
    }
    const [{ data: rel }, { data: bugs }] = await Promise.all([
      supabase.from("releases").select("version").eq("project_id", project.id).order("version", { ascending: false }),
      supabase.from("bugs").select("id, status, automation_key").eq("project_id", project.id).like("automation_key", "fp:%"),
    ]);
    versions = (rel ?? []).map((r) => r.version as string);
    filed = (bugs ?? []).map((b) => ({ key: b.automation_key as string, id: b.id as string, status: b.status as string }));
  }

  return (
    <div>
      <PageHeader
        title="Failure points"
        subtitle={`Kinetic MainServer: what can fail on a house, in the release/deploy pipeline and in the QA Console, and how to file it. Register as of ${FP_CATALOG.asOf}.`}
      />
      <FailurePoints
        catalog={FP_CATALOG}
        project={project}
        versions={versions}
        filed={filed}
        canFile={canCreateBugs(level)}
        canCreateProject={canManageProjects(level)}
        live={live}
      />
    </div>
  );
}
