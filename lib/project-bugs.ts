import "server-only";
import { notFound } from "next/navigation";
import { requireProfile, getProjects } from "@/lib/auth";
import { getCategories, getMembers } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import { isManager } from "@/lib/permissions";
import { SCREEN_SELECT, sortScreens, type ScreenOption } from "@/lib/bug-screen";
import type { BugWithJoins } from "@/lib/types/models";
import type { EmailSettings, EmailStats } from "@/components/EmailModePanel";

/** Which of a project's bugs the board shows: all of them, those from some sources, or given ids. */
export type BugFilter = { sources?: string[]; ids?: string[] };

/**
 * Everything BugBoard needs for one project, under the viewer's session (RLS). Used by the
 * project's Bugs page (every bug) and by the Crashlytics / Automation Testing / Manual Testing
 * sections (one kind of bug each). 404s when the viewer can't see the project.
 */
export async function loadBugBoard(projectId: string, filter: BugFilter = {}) {
  const { userId, level } = await requireProfile();
  const supabase = await createClient();

  let bugQuery = supabase
    .from("bugs")
    .select(
      "*, assignee:profiles!bugs_assignee_id_fkey(id, full_name), category:bug_categories(id, name), requirement:requirements(id, title), release:releases(id, version), confirmer:profiles!bugs_version_confirmed_by_fkey(id, full_name)",
    )
    .eq("project_id", projectId);
  if (filter.sources) bugQuery = bugQuery.in("source", filter.sources);
  if (filter.ids) bugQuery = bugQuery.in("id", filter.ids.length ? filter.ids : ["00000000-0000-0000-0000-000000000000"]);

  const [projects, categories, members, { data: bugs }, { data: requirements }, { data: projectRow }] =
    await Promise.all([
      getProjects(),
      getCategories(),
      getMembers(),
      bugQuery.order("created_at", { ascending: false }),
      supabase.from("requirements").select("id, title").eq("project_id", projectId).order("title"),
      supabase
        .from("projects")
        .select("house_group, platform, current_version, assigned_developer_id")
        .eq("id", projectId)
        .maybeSingle(),
    ]);

  const project = projects.find((p) => p.id === projectId);
  if (!project) notFound();

  // The project's screens (migration 0079), its person per role category (0043) and its app
  // versions (releases, newest first).
  const [{ data: screenRows }, { data: areaDevRows }, { data: releaseRows }] = await Promise.all([
    supabase.from("screens").select(SCREEN_SELECT).eq("project_id", projectId),
    supabase.from("project_area_developers").select("area, developer_id").eq("project_id", projectId),
    supabase
      .from("releases")
      .select("id, version, release_notes_ref, target_sdk")
      .eq("project_id", projectId)
      .order("started_at", { ascending: false }),
  ]);
  const releases = (releaseRows ?? []).map((r) => ({
    id: r.id,
    version: r.version,
    hasNotes: !!r.release_notes_ref,
    targetSdk: r.target_sdk,
  }));

  // Email mode and counters (migration 0044), QA/admin only. Until 0044 is applied both
  // queries fail, and the panel stays hidden instead of breaking the page.
  let email: { settings: EmailSettings | null; stats: EmailStats | null } | null = null;
  if (isManager(level)) {
    const [{ data: settings, error: settingsErr }, { data: stats, error: statsErr }] = await Promise.all([
      supabase.from("project_email_settings").select("*").eq("project_id", projectId).maybeSingle(),
      supabase.rpc("email_stats", { p_project: projectId }),
    ]);
    if (!settingsErr) email = { settings: settings ?? null, stats: statsErr ? null : (stats?.[0] ?? null) };
  }

  // Android/iOS sibling of this house (same house_group, other platform), if
  // this house is platform-split -- lets the bug drawer offer "copy to X".
  let siblingProject: { id: string; name: string; platform: string } | null = null;
  if (projectRow?.house_group && projectRow.platform) {
    const { data } = await supabase
      .from("projects")
      .select("id, name, platform")
      .eq("house_group", projectRow.house_group)
      .neq("platform", projectRow.platform)
      .maybeSingle();
    siblingProject = data && data.platform ? { id: data.id, name: data.name, platform: data.platform } : null;
  }

  return {
    project,
    board: {
      projectId,
      projectName: project.name,
      initialBugs: (bugs ?? []) as unknown as BugWithJoins[],
      categories,
      requirements: requirements ?? [],
      releases,
      currentVersion: projectRow?.current_version ?? null,
      members,
      role: level,
      userId,
      siblingProject,
      projectPlatform: projectRow?.platform ?? null,
      email,
      screens: sortScreens((screenRows ?? []) as ScreenOption[]),
      projectDevelopers: {
        none: projectRow?.assigned_developer_id ?? null,
        areas: Object.fromEntries((areaDevRows ?? []).map((r) => [r.area, r.developer_id])),
      },
    },
  };
}
