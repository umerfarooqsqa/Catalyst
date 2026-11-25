import type { SupabaseClient } from "@supabase/supabase-js";
import { nameKey } from "@/lib/bug-screen";

/**
 * Screens (migration 0079) for the server routes (automation, Grok): a screen name sent with a bug
 * becomes the project's screen of that name. When the project has no such screen, `create`
 * (automation, whose names come from the runner's screen maps) adds it; otherwise (Grok) the name
 * is kept as the bug's screen_hint for QA to add or map.
 */
export async function resolveScreen(
  supabase: SupabaseClient,
  projectId: string,
  rawName: unknown,
  create: boolean,
): Promise<{ screen_id: string | null; screen_hint: string | null; error?: string }> {
  const name = typeof rawName === "string" ? rawName.trim().replace(/\s+/g, " ").slice(0, 120) : "";
  const key = nameKey(name);
  if (!key) return { screen_id: null, screen_hint: null };
  const { data: found, error } = await supabase
    .from("screens")
    .select("id")
    .eq("project_id", projectId)
    .eq("name_key", key)
    .maybeSingle();
  if (error) return { screen_id: null, screen_hint: name, error: error.message };
  if (found) return { screen_id: found.id, screen_hint: null };
  if (!create) return { screen_id: null, screen_hint: name };
  const { data: made, error: insErr } = await supabase
    .from("screens")
    .insert({ project_id: projectId, name, source: "automation", sort_order: 1000 })
    .select("id")
    .single();
  if (made) return { screen_id: made.id, screen_hint: null };
  // created at the same moment by another request: read it back
  const { data: again } = await supabase
    .from("screens")
    .select("id")
    .eq("project_id", projectId)
    .eq("name_key", key)
    .maybeSingle();
  return again ? { screen_id: again.id, screen_hint: null } : { screen_id: null, screen_hint: name, error: insErr?.message };
}
