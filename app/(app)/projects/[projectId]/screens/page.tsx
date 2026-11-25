import { notFound } from "next/navigation";
import { requireProfile, getProjects } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import ScreensView, { type ScreenBug, type ScreenRow } from "@/components/ScreensView";
import { sortScreens } from "@/lib/bug-screen";

export const dynamic = "force-dynamic";

const IMAGE = /\.(png|jpe?g|gif|webp|bmp)$/i;

/**
 * Screens (migration 0079): the project's app screens, each with its reference screenshot and
 * the bugs filed under it (with their own screenshots), plus the bugs whose screen isn't set.
 */
export default async function ScreensPage({
  params,
}: {
  params: Promise<{ projectId: string }>;
}) {
  const { projectId } = await params;
  const { level, userId } = await requireProfile();
  const projects = await getProjects();
  const project = projects.find((p) => p.id === projectId);
  if (!project) notFound();

  const supabase = await createClient();
  const [{ data: screens }, { data: bugs }, { data: shots }, { data: allScreens }, { data: projectRow }] = await Promise.all([
    supabase
      .from("screens")
      .select("id, name, name_key, description, keywords, match_ids, reference_path, reference_updated_at, sort_order, source")
      .eq("project_id", projectId),
    supabase
      .from("bugs")
      .select("id, title, status, severity, screen_id, screen_hint, created_at, release:releases(version)")
      .eq("project_id", projectId)
      .order("created_at", { ascending: false }),
    supabase
      .from("attachments")
      .select("bug_id, file_path, file_name, created_at, bug:bugs!inner(project_id)")
      .eq("bug.project_id", projectId)
      .order("created_at", { ascending: true }),
    // other projects' screen counts, for "Copy screens from…"
    supabase.from("screens").select("project_id"),
    supabase.from("projects").select("house_slug, house_group").eq("id", projectId).maybeSingle(),
  ]);

  // each bug's first screenshot
  const shotOf = new Map<string, string>();
  for (const a of shots ?? []) {
    if (a.bug_id && IMAGE.test(a.file_name) && !shotOf.has(a.bug_id)) shotOf.set(a.bug_id, a.file_path);
  }
  const counts = new Map<string, number>();
  for (const s of allScreens ?? []) counts.set(s.project_id, (counts.get(s.project_id) ?? 0) + 1);
  const copyFrom = projects
    .filter((p) => p.id !== projectId && counts.get(p.id))
    .map((p) => ({ id: p.id, name: p.name, count: counts.get(p.id) ?? 0 }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const rows: ScreenBug[] = (bugs ?? []).map((b) => {
    const rel = b.release as unknown as { version: string } | { version: string }[] | null;
    return {
      id: b.id,
      title: b.title,
      status: b.status,
      severity: b.severity,
      screen_id: b.screen_id,
      screen_hint: b.screen_hint,
      created_at: b.created_at,
      version: (Array.isArray(rel) ? rel[0]?.version : rel?.version) ?? null,
      shot: shotOf.get(b.id) ?? null,
    };
  });

  return (
    <ScreensView
      projectId={projectId}
      projectName={project.name}
      house={projectRow?.house_slug ?? projectRow?.house_group ?? null}
      role={level}
      userId={userId}
      screens={sortScreens((screens ?? []) as ScreenRow[])}
      bugs={rows}
      copyFrom={copyFrom}
    />
  );
}
