import "server-only";
import { NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { serviceRoleClient } from "@/lib/supabase/admin";
import type { Database } from "@/lib/types/database";

/**
 * The Grok API (`/api/grok/*`, migration 0072, decided with the user 2026-11-19): Grok reads every
 * project with its bugs and the Master Bug Library, and writes Bug Library entries, new bugs, bug
 * comments and bug field/status changes. Writes go live at once (the user's choice), marked as Grok's:
 * bugs get `source = 'grok'`, library entries the tag `grok`, comments start with "Grok: " and have no
 * author, and every bug change also leaves a "Grok: changed ..." comment in the bug's thread.
 * `audit_log` records each write with no actor.
 *
 * Auth: header `X-Api-Key: <GROK_API_KEY>` or `Authorization: Bearer <GROK_API_KEY>`. The key is its
 * own (not the WhatsApp intake keys), so it can be switched off alone: unset it and redeploy.
 */

export type Severity = Database["public"]["Enums"]["bug_severity"];
export type Priority = Database["public"]["Enums"]["bug_priority"];
export type BugStatus = Database["public"]["Enums"]["bug_status"];

export const SEVERITIES: Severity[] = ["critical", "major", "minor", "trivial"];
export const PRIORITIES: Priority[] = ["high", "medium", "low"];
export const STATUSES: BugStatus[] = ["open", "in_progress", "fixed", "ready_for_retest", "reopened", "closed"];
/** Library platforms as Grok names them; "generic" is the Generic Bugs tab (platform NULL). */
export const LIBRARY_PLATFORMS = ["android", "ios", "generic", "tradecast", "web_tradecast"] as const;
export const LIBRARY_COLLECTIONS = ["java_to_flutter"] as const;
export const COMMENT_PREFIX = "Grok: ";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: string) => UUID.test(v);

export const MAX_BODY_BYTES = 1024 * 1024;
export const TEXT_MAX = 8000;
export const TITLE_MAX = 300;

export function db() {
  return serviceRoleClient();
}

const PAGE = 1000; // PostgREST returns at most this many rows per request

/** Every row of a select, page by page (the project and bug tables outgrow one page). */
export async function allRows<T>(
  fetchPage: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
) {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await fetchPage(from, from + PAGE - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < PAGE) return rows;
  }
}

export function bad(message: string, status = 400, extra: Record<string, unknown> = {}) {
  return NextResponse.json({ error: message, ...extra }, { status });
}

/** null when the key is right; otherwise the response to send. */
export function checkGrokKey(req: Request): NextResponse | null {
  const expected = process.env.GROK_API_KEY?.trim() ?? "";
  if (!expected) return bad("The Grok API is not configured on this deployment (GROK_API_KEY)", 503);
  const got = (req.headers.get("x-api-key") ?? (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "")).trim();
  const a = Buffer.from(got);
  const b = Buffer.from(expected);
  if (!got || a.length !== b.length || !timingSafeEqual(a, b)) return bad("unauthorized", 401);
  return null;
}

/** The request's JSON body (an object), or the response to send. */
export async function readJson(req: Request): Promise<Record<string, unknown> | NextResponse> {
  const text = await req.text();
  if (text.length > MAX_BODY_BYTES) return bad("body over 1 MB", 413);
  try {
    const body = JSON.parse(text);
    if (!body || typeof body !== "object" || Array.isArray(body)) return bad("send a JSON object");
    return body as Record<string, unknown>;
  } catch {
    return bad("body is not JSON");
  }
}

/** A trimmed string field, or "" (also for null/undefined). */
export function str(v: unknown): string {
  return v === null || v === undefined ? "" : String(v).trim();
}

export function intParam(v: string | null, def: number, min: number, max: number): number {
  const n = Number.parseInt(v ?? "", 10);
  return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : def;
}

type ProjectRow = Pick<
  Database["public"]["Tables"]["projects"]["Row"],
  "id" | "name" | "platform" | "house_slug" | "house_group" | "current_version"
>;

/**
 * A project named by Grok: its id, its exact name (any case), or its house (android house_slug; with
 * platform=ios the iOS project of that house_group). Never guesses: several matches is an error.
 */
export async function findProject(
  ref: string,
  platform?: string,
): Promise<{ project: ProjectRow } | { error: string; status: number }> {
  const r = ref.trim();
  if (!r) return { error: "project is required (its id, exact name or house)", status: 400 };
  const cols = "id, name, platform, house_slug, house_group, current_version";
  const supabase = db();
  if (isUuid(r)) {
    const { data, error } = await supabase.from("projects").select(cols).eq("id", r).maybeSingle();
    if (error) throw new Error(error.message);
    return data ? { project: data } : { error: `no project with id ${r}`, status: 404 };
  }
  let byName = supabase.from("projects").select(cols).ilike("name", r.replace(/[\\%_]/g, (c) => `\\${c}`));
  if (platform) byName = byName.eq("platform", platform);
  const { data: named, error: nameErr } = await byName.limit(5);
  if (nameErr) throw new Error(nameErr.message);
  if (named && named.length === 1) return { project: named[0] };
  if (named && named.length > 1) {
    return {
      error: `${named.length} projects are named '${r}' (${named.map((p) => p.platform ?? "no platform").join(", ")}): send platform or the project id`,
      status: 409,
    };
  }
  const house = r.toLowerCase();
  const { data: housed, error: houseErr } =
    platform === "ios"
      ? await supabase.from("projects").select(cols).eq("house_group", house).eq("platform", "ios").limit(2)
      : await supabase.from("projects").select(cols).eq("house_slug", house).limit(2);
  if (houseErr) throw new Error(houseErr.message);
  if (housed && housed.length === 1) return { project: housed[0] };
  return { error: `no project named or with house '${r}' (GET /api/grok/projects lists them)`, status: 404 };
}

/**
 * The release of `version` in a project. Only an existing version can be used, except the project's
 * current version, whose release is created on first use (as bugs/export does): a typo must never
 * create a new version.
 */
export async function findRelease(
  project: ProjectRow,
  version: string,
): Promise<{ id: string; version: string } | { error: string; status: number }> {
  const supabase = db();
  const { data, error } = await supabase
    .from("releases")
    .select("id, version")
    .eq("project_id", project.id)
    .eq("version", version)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (data) return data;
  if (version !== project.current_version) {
    return { error: `project '${project.name}' has no version '${version}' (its versions are in GET /api/grok/projects)`, status: 404 };
  }
  const { data: proj } = await supabase.from("projects").select("release_notes_ref, notify_emails").eq("id", project.id).single();
  const { data: created, error: insErr } = await supabase
    .from("releases")
    .insert({ project_id: project.id, version, release_notes_ref: proj?.release_notes_ref ?? null, notify_emails: proj?.notify_emails ?? [] })
    .select("id, version")
    .single();
  if (insErr) throw new Error(insErr.message);
  return created;
}

/** Role-category keys (bugs.area), e.g. frontend/backend/app_health. */
export async function areaKeys(): Promise<string[]> {
  const { data } = await db().from("role_categories").select("key").order("sort_order");
  return (data ?? []).map((r) => r.key);
}

/** A bug-category id from its name (any case) or id; null when not given. */
export async function categoryId(v: unknown): Promise<string | null | { error: string }> {
  const c = str(v);
  if (!c) return null;
  const supabase = db();
  const q = isUuid(c)
    ? supabase.from("bug_categories").select("id, name").eq("id", c)
    : supabase.from("bug_categories").select("id, name").ilike("name", c.replace(/[\\%_]/g, (x) => `\\${x}`));
  const { data } = await q.limit(1);
  if (data?.length) return data[0].id;
  const { data: all } = await supabase.from("bug_categories").select("name").order("name");
  return { error: `unknown category '${c}'; one of: ${(all ?? []).map((x) => x.name).join(", ")}` };
}

/** The bug columns Grok reads, with names instead of ids. */
export const BUG_SELECT =
  "id, title, description, steps_to_reproduce, severity, priority, status, area, source, recurring, occurrences, " +
  "due_date, created_at, updated_at, closed_at, base_page_id, project_id, screen_id, screen_hint, " +
  "project:projects(name, platform, house_slug, house_group), release:releases(version), " +
  "category:bug_categories(name), assignee:profiles!bugs_assignee_id_fkey(full_name), screen:screens(name)";

type Joined = { [k: string]: unknown };
const one = (v: unknown): Joined | null => (Array.isArray(v) ? (v[0] ?? null) : ((v as Joined) ?? null));

export function shapeBug(b: Joined) {
  const project = one(b.project);
  return {
    id: b.id,
    url_path: `/bugs/${b.id}`,
    title: b.title,
    description: b.description,
    steps_to_reproduce: b.steps_to_reproduce,
    severity: b.severity,
    priority: b.priority,
    status: b.status,
    area: b.area,
    category: one(b.category)?.name ?? null,
    // the app screen it happens on (migration 0079); screen_hint: a name not in the project's screens yet
    screen: one(b.screen)?.name ?? null,
    screen_hint: b.screen_hint ?? null,
    version: one(b.release)?.version ?? null,
    assignee: one(b.assignee)?.full_name ?? null,
    source: b.source,
    recurring: b.recurring,
    occurrences: b.occurrences,
    due_date: b.due_date,
    library_entry_id: b.base_page_id,
    project: {
      id: b.project_id,
      name: project?.name ?? null,
      platform: project?.platform ?? null,
      house: project?.house_slug ?? project?.house_group ?? null,
    },
    created_at: b.created_at,
    updated_at: b.updated_at,
    closed_at: b.closed_at,
  };
}

/** Library columns Grok reads. */
export const LIBRARY_SELECT =
  "id, title, description, steps_to_reproduce, severity, platform, collection, area, tags, house_slug, " +
  "times_reused, recurring_count, last_reused_at, created_at, updated_at, source_project_id, source_bug_id, " +
  "category:bug_categories(name)";

export function shapeLibrary(e: Joined, projectNames: Map<string, string>) {
  return {
    id: e.id,
    title: e.title,
    description: e.description,
    steps_to_reproduce: e.steps_to_reproduce,
    severity: e.severity,
    platform: e.platform ?? "generic",
    collection: e.collection,
    category: one(e.category)?.name ?? null,
    area: e.area,
    tags: e.tags ?? [],
    house: e.house_slug,
    times_reused: e.times_reused,
    recurring_count: e.recurring_count,
    last_reused_at: e.last_reused_at,
    sent_from_project: e.source_project_id
      ? { id: e.source_project_id, name: projectNames.get(String(e.source_project_id)) ?? null, bug_id: e.source_bug_id }
      : null,
    created_at: e.created_at,
    updated_at: e.updated_at,
  };
}

/** Leave a comment from Grok on a bug (author none, text starts with "Grok: "). */
export async function grokComment(bugId: string, text: string) {
  const { data, error } = await db()
    .from("comments")
    .insert({ bug_id: bugId, author_id: null, content: `${COMMENT_PREFIX}${text}`.slice(0, TEXT_MAX + COMMENT_PREFIX.length) })
    .select("id, content, created_at")
    .single();
  if (error) throw new Error(error.message);
  return data;
}

/** Wraps a handler so a thrown database error becomes a 500 with its message, not an HTML page. */
export function handle<A extends unknown[]>(fn: (...args: A) => Promise<Response>) {
  return async (...args: A): Promise<Response> => {
    try {
      return await fn(...args);
    } catch (e) {
      return bad(e instanceof Error ? e.message : String(e), 500);
    }
  };
}
