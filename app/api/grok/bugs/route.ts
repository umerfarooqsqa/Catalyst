import { NextResponse } from "next/server";
import { resolveScreen } from "@/lib/screens-server";
import {
  BUG_SELECT,
  PRIORITIES,
  SEVERITIES,
  STATUSES,
  TEXT_MAX,
  TITLE_MAX,
  areaKeys,
  bad,
  categoryId,
  checkGrokKey,
  db,
  findProject,
  findRelease,
  handle,
  intParam,
  readJson,
  shapeBug,
  str,
  type Priority,
  type Severity,
} from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const list = (v: string | null) => (v ?? "").split(",").map((s) => s.trim()).filter(Boolean);

/**
 * GET /api/grok/bugs: bugs of every project, newest first, filtered by
 *   project (id, exact name or house), platform (android|ios|tradecast), status / severity (comma
 *   lists), source (manual|automation|whatsapp|app_monitor|grok), q (words in the title),
 *   updated_since (ISO time), limit (1-1000, default 200), offset.
 * -> {total, limit, offset, next_offset (null at the end), bugs: [...]}
 */
export const GET = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const p = new URL(req.url).searchParams;
  const limit = intParam(p.get("limit"), 200, 1, 1000);
  const offset = intParam(p.get("offset"), 0, 0, 1_000_000);
  const statuses = list(p.get("status"));
  const severities = list(p.get("severity"));
  const badStatus = statuses.find((s) => !STATUSES.includes(s as never));
  if (badStatus) return bad(`unknown status '${badStatus}'; one of: ${STATUSES.join(", ")}`);
  const badSev = severities.find((s) => !SEVERITIES.includes(s as never));
  if (badSev) return bad(`unknown severity '${badSev}'; one of: ${SEVERITIES.join(", ")}`);

  const supabase = db();
  let q = supabase.from("bugs").select(BUG_SELECT, { count: "exact" });
  const platform = p.get("platform");
  if (p.get("project")) {
    const found = await findProject(p.get("project")!, platform ?? undefined);
    if ("error" in found) return bad(found.error, found.status);
    q = q.eq("project_id", found.project.id);
  } else if (platform) {
    const { data: ids, error } = await supabase.from("projects").select("id").eq("platform", platform);
    if (error) throw new Error(error.message);
    q = q.in("project_id", (ids ?? []).map((r) => r.id));
  }
  if (statuses.length) q = q.in("status", statuses as never[]);
  if (severities.length) q = q.in("severity", severities as never[]);
  if (p.get("source")) q = q.eq("source", p.get("source")!);
  const since = p.get("updated_since");
  if (since) {
    if (Number.isNaN(Date.parse(since))) return bad("updated_since must be an ISO date/time");
    q = q.gte("updated_at", new Date(since).toISOString());
  }
  for (const word of (p.get("q") ?? "").split(/\s+/).filter(Boolean).slice(0, 8)) {
    q = q.ilike("title", `%${word.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
  }
  const { data, count, error } = await q.order("created_at", { ascending: false }).range(offset, offset + limit - 1);
  if (error) throw new Error(error.message);
  const total = count ?? 0;
  return NextResponse.json({
    total,
    limit,
    offset,
    next_offset: offset + limit < total ? offset + limit : null,
    bugs: (data ?? []).map((b) => shapeBug(b as unknown as Record<string, unknown>)),
  });
});

/**
 * POST /api/grok/bugs: file a bug in a project, live at once (source 'grok', status open).
 * {project (id, exact name or house), platform? (to tell same-named projects apart), title,
 *  description?, steps_to_reproduce? (or steps), severity? (default minor), priority? (default medium),
 *  area? (role category key; it decides who the bug is assigned to), category? (bug category name),
 *  screen? (the app screen it happens on, by name; one the project doesn't have is kept as screen_hint),
 *  version? (an existing version; default the project's current one),
 *  library_entry_id? (a Bug Library entry it comes from: missing fields are copied from it),
 *  key? (your own id for this bug: sending the same key again returns the first bug, never a duplicate)}
 * -> 201 {status: "created", bug} or 200 {status: "exists", bug}
 */
export const POST = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;

  const found = await findProject(str(body.project ?? body.project_id), str(body.platform) || undefined);
  if ("error" in found) return bad(found.error, found.status);
  const project = found.project;
  const supabase = db();

  // A Bug Library entry it comes from: copied, never linked (catalyst's library rule).
  let entry: {
    id: string; title: string; description: string | null; steps_to_reproduce: string | null; severity: Severity;
    area: string | null; category_id: string | null; platform: string | null; times_reused: number;
  } | null = null;
  const entryId = str(body.library_entry_id);
  if (entryId) {
    const { data, error } = await supabase
      .from("base_page")
      .select("id, title, description, steps_to_reproduce, severity, area, category_id, platform, times_reused")
      .eq("id", entryId)
      .eq("source_type", "master_bug")
      .maybeSingle();
    if (error || !data) return bad(`no Bug Library entry ${entryId}`, 404);
    if (data.platform && data.platform !== project.platform) {
      return bad(`that library entry is on the ${data.platform} list; '${project.name}' is ${project.platform ?? "not set"}`, 409);
    }
    entry = data;
  }

  const title = str(body.title) || entry?.title || "";
  if (!title) return bad("title is required");
  const severity = (str(body.severity) || entry?.severity || "minor") as Severity;
  if (!SEVERITIES.includes(severity)) return bad(`severity must be one of: ${SEVERITIES.join(", ")}`);
  const priority = (str(body.priority) || "medium") as Priority;
  if (!PRIORITIES.includes(priority)) return bad(`priority must be one of: ${PRIORITIES.join(", ")}`);
  const area = str(body.area) || entry?.area || "";
  if (area) {
    const keys = await areaKeys();
    if (!keys.includes(area)) return bad(`area must be one of: ${keys.join(", ")}`);
  }
  const cat = body.category !== undefined ? await categoryId(body.category) : (entry?.category_id ?? null);
  if (cat && typeof cat === "object") return bad(cat.error);

  const version = str(body.version) || project.current_version || "";
  let releaseId: string | null = null;
  if (version) {
    const rel = await findRelease(project, version);
    if ("error" in rel) return bad(rel.error, rel.status);
    releaseId = rel.id;
  }

  const key = str(body.key).slice(0, 200);
  const automationKey = key ? `grok:${key}` : null;
  if (automationKey) {
    const { data: existing, error } = await supabase
      .from("bugs")
      .select(BUG_SELECT)
      .eq("project_id", project.id)
      .eq("automation_key", automationKey)
      .maybeSingle();
    if (error) throw new Error(error.message);
    if (existing) return NextResponse.json({ status: "exists", bug: shapeBug(existing as unknown as Record<string, unknown>) });
  }

  // Grok never adds screens: an unknown name waits as the bug's hint for QA (migration 0079)
  const screen = await resolveScreen(supabase, project.id, body.screen, false);
  const { data: created, error: insErr } = await supabase
    .from("bugs")
    .insert({
      screen_id: screen.screen_id,
      screen_hint: screen.screen_hint,
      project_id: project.id,
      title: title.slice(0, TITLE_MAX),
      description: (str(body.description) || entry?.description || "").slice(0, TEXT_MAX) || null,
      steps_to_reproduce: (str(body.steps_to_reproduce ?? body.steps) || entry?.steps_to_reproduce || "").slice(0, TEXT_MAX) || null,
      severity,
      priority,
      area: area || null,
      category_id: cat,
      release_id: releaseId,
      base_page_id: entry?.id ?? null,
      source: "grok",
      automation_key: automationKey,
      created_by: null,
    })
    .select("id")
    .single();
  if (insErr) {
    if (insErr.message.includes("bugs_source_check")) {
      return bad("the portal's database doesn't accept Grok bugs yet (migration 0072 not applied)", 503);
    }
    throw new Error(insErr.message);
  }
  if (entry) {
    await supabase
      .from("base_page")
      .update({ times_reused: entry.times_reused + 1, last_reused_at: new Date().toISOString() })
      .eq("id", entry.id);
  }
  // Read it back after the triggers ran (default assignee, closed_at, ...).
  const { data: bug, error: readErr } = await supabase.from("bugs").select(BUG_SELECT).eq("id", created.id).single();
  if (readErr) throw new Error(readErr.message);
  return NextResponse.json({ status: "created", bug: shapeBug(bug as unknown as Record<string, unknown>) }, { status: 201 });
});
