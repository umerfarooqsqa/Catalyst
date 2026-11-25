import { NextResponse } from "next/server";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { badPlatform, checkAutomationSecret, parsePlatform, resolveProject } from "@/lib/automation-release";
import { nameKey } from "@/lib/bug-screen";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type MapScreen = { name?: unknown; activity?: unknown; ids?: unknown; notes?: unknown; reach?: unknown };

const MAX_SCREENS = 200;
// what the runner writes when it doesn't know the activity
const NOT_AN_ACTIVITY = /^(unknown|flutter|search screen)$|\(flutter/i;

/**
 * Screens (migration 0079) from the aktrade runner: its screen map for a house
 * (projects/<platform>/<house>/screens.json, written by the Development Portal's auto-test).
 *
 * GET  ?house=&platform=: the project's screens (name, phone ids, has a reference shot).
 * POST {house, platform, screens:[{name, activity?, ids?, notes?, reach?}]}
 *      - a screen is matched by name (screens.name_key: lowercase, punctuation as spaces);
 *      - a new one is added (source 'automation'), its description from the map's notes and reach;
 *      - an existing one only gains: the activity in its phone ids, and a description when it has
 *        none. A name, description, keywords or order a person set are never changed.
 *      Idempotent: the runner sends the whole map on every portal sync.
 */
export async function GET(req: Request) {
  const authError = checkAutomationSecret(req);
  if (authError) return authError;
  const url = new URL(req.url);
  const house = url.searchParams.get("house") ?? "";
  const platform = parsePlatform(url.searchParams.get("platform") ?? "android");
  if (!platform) return badPlatform();
  if (!house) return NextResponse.json({ error: "house is required" }, { status: 400 });
  const found = await resolveProject(house, platform);
  if (!found.project) return NextResponse.json({ error: found.error }, { status: found.status });
  const { data, error } = await serviceRoleClient()
    .from("screens")
    .select("name, match_ids, reference_path, sort_order, source")
    .eq("project_id", found.project.id)
    .order("sort_order")
    .order("name");
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({
    project: { id: found.project.id, name: found.project.name },
    screens: (data ?? []).map((s) => ({
      name: s.name,
      match_ids: s.match_ids,
      has_reference: !!s.reference_path,
      source: s.source,
    })),
  });
}

export async function POST(req: Request) {
  const authError = checkAutomationSecret(req);
  if (authError) return authError;
  const body = await req.json().catch(() => null);
  const house = String(body?.house ?? "").trim();
  if (!house) return NextResponse.json({ error: "house is required" }, { status: 400 });
  const platform = parsePlatform(body?.platform ?? "android");
  if (!platform) return badPlatform();
  const list: MapScreen[] = Array.isArray(body?.screens) ? body.screens.slice(0, MAX_SCREENS) : [];
  const found = await resolveProject(house, platform);
  if (!found.project) return NextResponse.json({ error: found.error }, { status: found.status });
  const projectId = found.project.id;

  const supabase = serviceRoleClient();
  const { data: have, error } = await supabase
    .from("screens")
    .select("id, name_key, description, match_ids, sort_order")
    .eq("project_id", projectId);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  const byKey = new Map((have ?? []).map((s) => [s.name_key, s]));
  let order = Math.max(0, ...(have ?? []).map((s) => s.sort_order));

  const added: string[] = [];
  const updated: string[] = [];
  const seen = new Set<string>();
  for (const m of list) {
    const name = typeof m.name === "string" ? m.name.trim().replace(/\s+/g, " ").slice(0, 120) : "";
    const key = nameKey(name);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const activity = typeof m.activity === "string" && !NOT_AN_ACTIVITY.test(m.activity.trim()) ? m.activity.trim().slice(0, 200) : null;
    const notes = [m.notes, m.reach ? `Reach: ${m.reach}` : null]
      .filter((x): x is string => typeof x === "string" && !!x.trim())
      .join("\n")
      .slice(0, 2000);
    const cur = byKey.get(key);
    if (!cur) {
      const { error: insErr } = await supabase.from("screens").insert({
        project_id: projectId,
        name,
        description: notes || null,
        match_ids: activity ? [activity] : [],
        source: "automation",
        sort_order: ++order,
      });
      if (insErr && insErr.code !== "23505") return NextResponse.json({ error: insErr.message, added, updated }, { status: 500 });
      if (!insErr) added.push(name);
      continue;
    }
    const patch: { match_ids?: string[]; description?: string } = {};
    if (activity && !cur.match_ids.some((x) => x.toLowerCase() === activity.toLowerCase())) {
      patch.match_ids = [...cur.match_ids, activity].slice(0, 20);
    }
    if (!cur.description && notes) patch.description = notes;
    if (Object.keys(patch).length) {
      const { error: upErr } = await supabase.from("screens").update(patch).eq("id", cur.id);
      if (upErr) return NextResponse.json({ error: upErr.message, added, updated }, { status: 500 });
      updated.push(name);
    }
  }
  return NextResponse.json({ project_id: projectId, added, updated, total: (have?.length ?? 0) + added.length });
}
