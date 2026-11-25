import { NextResponse } from "next/server";
import { resolveScreen } from "@/lib/screens-server";
import {
  BUG_SELECT,
  COMMENT_PREFIX,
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
  findRelease,
  grokComment,
  handle,
  isUuid,
  readJson,
  shapeBug,
  str,
  type BugStatus,
  type Priority,
  type Severity,
} from "@/lib/grok-api";
import type { Database } from "@/lib/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ bugId: string }> };

async function loadBug(bugId: string) {
  if (!isUuid(bugId)) return null;
  const { data, error } = await db().from("bugs").select(BUG_SELECT).eq("id", bugId).maybeSingle();
  if (error) throw new Error(error.message);
  return data as unknown as Record<string, unknown> | null;
}

/** Who wrote a comment, as the portal shows it. */
function commentAuthor(c: { author_id: string | null; content: string; author: unknown }) {
  const a = Array.isArray(c.author) ? c.author[0] : c.author;
  if (a && typeof a === "object" && "full_name" in a) return String((a as { full_name: string }).full_name);
  if (!c.author_id && c.content.startsWith(COMMENT_PREFIX)) return "Grok";
  if (!c.author_id && c.content.startsWith("WhatsApp update (")) return "WhatsApp";
  return "Former user";
}

/** GET /api/grok/bugs/{id}: the bug with its comments (oldest first). */
export const GET = handle(async (req: Request, ctx: Ctx) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const { bugId } = await ctx.params;
  const bug = await loadBug(bugId);
  if (!bug) return bad(`no bug ${bugId}`, 404);
  const { data: comments, error } = await db()
    .from("comments")
    .select("id, content, created_at, edited_at, author_id, author:profiles(full_name)")
    .eq("bug_id", bugId)
    .order("created_at");
  if (error) throw new Error(error.message);
  return NextResponse.json({
    bug: shapeBug(bug),
    comments: (comments ?? []).map((c) => ({
      id: c.id,
      author: commentAuthor(c),
      content: c.content,
      created_at: c.created_at,
      edited_at: c.edited_at,
    })),
  });
});

type BugUpdate = Database["public"]["Tables"]["bugs"]["Update"];

/**
 * PATCH /api/grok/bugs/{id}: change a bug, live at once. Any of
 *   status, severity, priority, title, description, steps_to_reproduce (or steps), area, category,
 *   version (an existing version of the bug's project, or its current one),
 *   screen (the app screen, by name; "" clears it; one the project doesn't have is kept as screen_hint)
 * plus note? (why; it goes in the change comment). The assignee is not changed here: the portal's
 * own assignment rules do that. Every change also leaves a "Grok: changed ..." comment on the bug.
 * -> {status: "updated" | "unchanged", changed: {field: {from, to}}, bug}
 */
export const PATCH = handle(async (req: Request, ctx: Ctx) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const { bugId } = await ctx.params;
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;
  const bug = await loadBug(bugId);
  if (!bug) return bad(`no bug ${bugId}`, 404);

  const allowed = new Set(["status", "severity", "priority", "title", "description", "steps_to_reproduce", "steps", "area", "category", "version", "screen", "note"]);
  const unknown = Object.keys(body).filter((k) => !allowed.has(k));
  if (unknown.length) return bad(`can't change: ${unknown.join(", ")} (allowed: ${[...allowed].filter((k) => k !== "steps").join(", ")})`);

  const update: BugUpdate = {};
  const changed: Record<string, { from: unknown; to: unknown }> = {};
  const set = (field: string, from: unknown, to: unknown, apply: () => void) => {
    if ((from ?? null) === (to ?? null)) return;
    apply();
    changed[field] = { from: from ?? null, to: to ?? null };
  };

  if (body.status !== undefined) {
    const s = str(body.status) as BugStatus;
    if (!STATUSES.includes(s)) return bad(`status must be one of: ${STATUSES.join(", ")}`);
    set("status", bug.status, s, () => (update.status = s));
  }
  if (body.severity !== undefined) {
    const s = str(body.severity) as Severity;
    if (!SEVERITIES.includes(s)) return bad(`severity must be one of: ${SEVERITIES.join(", ")}`);
    set("severity", bug.severity, s, () => (update.severity = s));
  }
  if (body.priority !== undefined) {
    const p = str(body.priority) as Priority;
    if (!PRIORITIES.includes(p)) return bad(`priority must be one of: ${PRIORITIES.join(", ")}`);
    set("priority", bug.priority, p, () => (update.priority = p));
  }
  if (body.title !== undefined) {
    const t = str(body.title).slice(0, TITLE_MAX);
    if (!t) return bad("title can't be empty");
    set("title", bug.title, t, () => (update.title = t));
  }
  if (body.description !== undefined) {
    const d = str(body.description).slice(0, TEXT_MAX) || null;
    set("description", bug.description, d, () => (update.description = d));
  }
  const steps = body.steps_to_reproduce ?? body.steps;
  if (steps !== undefined) {
    const s = str(steps).slice(0, TEXT_MAX) || null;
    set("steps_to_reproduce", bug.steps_to_reproduce, s, () => (update.steps_to_reproduce = s));
  }
  if (body.area !== undefined) {
    const a = str(body.area) || null;
    if (a) {
      const keys = await areaKeys();
      if (!keys.includes(a)) return bad(`area must be one of: ${keys.join(", ")}`);
    }
    set("area", bug.area, a, () => (update.area = a));
  }
  if (body.category !== undefined) {
    const cat = await categoryId(body.category);
    if (cat && typeof cat === "object") return bad(cat.error);
    const { data: cur } = await db().from("bugs").select("category_id").eq("id", bugId).single();
    const name = str(body.category) || null;
    if ((cur?.category_id ?? null) !== cat) {
      update.category_id = cat;
      changed.category = { from: shapeBug(bug).category, to: cat ? name : null };
    }
  }
  if (body.version !== undefined) {
    const v = str(body.version);
    if (!v) {
      set("version", shapeBug(bug).version, null, () => (update.release_id = null));
    } else {
      const { data: proj, error } = await db()
        .from("projects")
        .select("id, name, platform, house_slug, house_group, current_version")
        .eq("id", String(bug.project_id))
        .single();
      if (error) throw new Error(error.message);
      const rel = await findRelease(proj, v);
      if ("error" in rel) return bad(rel.error, rel.status);
      set("version", shapeBug(bug).version, rel.version, () => (update.release_id = rel.id));
    }
  }

  if (body.screen !== undefined) {
    const from = shapeBug(bug).screen ?? shapeBug(bug).screen_hint;
    const s = await resolveScreen(db(), String(bug.project_id), body.screen, false);
    if (s.error) throw new Error(s.error);
    const to = str(body.screen) || null;
    if ((bug.screen_id ?? null) !== s.screen_id || (bug.screen_hint ?? null) !== s.screen_hint) {
      update.screen_id = s.screen_id;
      update.screen_hint = s.screen_hint;
      changed.screen = { from: from ?? null, to };
    }
  }

  if (!Object.keys(changed).length) {
    return NextResponse.json({ status: "unchanged", changed: {}, bug: shapeBug(bug) });
  }
  const { error: upErr } = await db().from("bugs").update(update).eq("id", bugId);
  if (upErr) throw new Error(upErr.message);

  const short = (v: unknown) => {
    const s = v === null || v === undefined || v === "" ? "(empty)" : String(v);
    return s.length > 60 ? `${s.slice(0, 57)}...` : s;
  };
  const long = new Set(["description", "steps_to_reproduce"]);
  const lines = Object.entries(changed).map(([f, c]) =>
    long.has(f) ? `${f.replace(/_/g, " ")} updated` : `${f.replace(/_/g, " ")} ${short(c.from)} → ${short(c.to)}`,
  );
  const note = str(body.note);
  await grokComment(bugId, `changed ${lines.join("; ")}${note ? `\nNote: ${note}` : ""}`);

  const after = await loadBug(bugId);
  return NextResponse.json({ status: "updated", changed, bug: after ? shapeBug(after) : null });
});
