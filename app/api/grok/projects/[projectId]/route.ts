import { NextResponse } from "next/server";
import { BUG_SELECT, allRows, bad, checkGrokKey, db, findProject, handle, shapeBug } from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/grok/projects/{project}[?platform=]: one project (its id, exact name or house) with its
 * versions, its app screens (migration 0079) and ALL its bugs (newest first). For big projects or filters use GET /api/grok/bugs.
 */
export const GET = handle(async (req: Request, ctx: { params: Promise<{ projectId: string }> }) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const { projectId } = await ctx.params;
  const platform = new URL(req.url).searchParams.get("platform") ?? undefined;
  const found = await findProject(decodeURIComponent(projectId), platform);
  if ("error" in found) return bad(found.error, found.status);

  const supabase = db();
  const [{ data: project, error }, { data: releases }, bugs, { data: screens }] = await Promise.all([
    supabase
      .from("projects")
      .select("id, name, description, platform, house_slug, house_group, current_version, android_package, ios_bundle_id, created_at, updated_at")
      .eq("id", found.project.id)
      .single(),
    supabase.from("releases").select("version, status, release_notes_ref, started_at").eq("project_id", found.project.id).order("started_at", { ascending: false }),
    allRows((a, b) =>
      supabase.from("bugs").select(BUG_SELECT).eq("project_id", found.project.id).order("created_at", { ascending: false }).range(a, b),
    ),
    supabase.from("screens").select("name, description").eq("project_id", found.project.id).order("sort_order").order("name"),
  ]);
  if (error) throw new Error(error.message);

  return NextResponse.json({
    project: {
      id: project.id,
      name: project.name,
      description: project.description,
      platform: project.platform,
      house: project.house_slug ?? project.house_group,
      app_id: project.platform === "ios" ? project.ios_bundle_id : project.android_package,
      current_version: project.current_version,
      versions: (releases ?? []).map((r) => ({ version: r.version, status: r.status, has_release_notes: !!r.release_notes_ref })),
      screens: (screens ?? []).map((sc) => ({ name: sc.name, description: sc.description })),
      created_at: project.created_at,
      updated_at: project.updated_at,
    },
    bug_count: bugs.length,
    bugs: bugs.map((b) => shapeBug(b as unknown as Record<string, unknown>)),
  });
});
