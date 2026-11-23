import { NextResponse } from "next/server";
import {
  LIBRARY_COLLECTIONS,
  LIBRARY_PLATFORMS,
  LIBRARY_SELECT,
  SEVERITIES,
  TEXT_MAX,
  TITLE_MAX,
  areaKeys,
  bad,
  categoryId,
  checkGrokKey,
  db,
  handle,
  intParam,
  readJson,
  shapeLibrary,
  str,
  type Severity,
} from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const esc = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);

async function projectNames() {
  const { data } = await db().from("projects").select("id, name");
  return new Map((data ?? []).map((p) => [p.id, p.name]));
}

/**
 * GET /api/grok/library: the Master Bug Library (reusable bugs; client requirements are not included),
 * newest first. Filters: platform (android|ios|generic|tradecast|web_tradecast; generic = the Generic Bugs tab),
 * collection (java_to_flutter, or "none" for the main lists), severity (comma list), house, q (words
 * in the title), updated_since (ISO), limit (1-1000, default 200), offset.
 * -> {total, limit, offset, next_offset, entries: [...]}
 */
export const GET = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const p = new URL(req.url).searchParams;
  const limit = intParam(p.get("limit"), 200, 1, 1000);
  const offset = intParam(p.get("offset"), 0, 0, 1_000_000);

  let q = db().from("base_page").select(LIBRARY_SELECT, { count: "exact" }).eq("source_type", "master_bug");
  const platform = p.get("platform");
  if (platform) {
    if (!LIBRARY_PLATFORMS.includes(platform as never)) return bad(`platform must be one of: ${LIBRARY_PLATFORMS.join(", ")}`);
    q = platform === "generic" ? q.is("platform", null) : q.eq("platform", platform);
  }
  const collection = p.get("collection");
  if (collection) {
    if (collection === "none") q = q.is("collection", null);
    else if (LIBRARY_COLLECTIONS.includes(collection as never)) q = q.eq("collection", collection);
    else return bad(`collection must be one of: ${LIBRARY_COLLECTIONS.join(", ")}, none`);
  }
  const severities = (p.get("severity") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const badSev = severities.find((s) => !SEVERITIES.includes(s as never));
  if (badSev) return bad(`unknown severity '${badSev}'; one of: ${SEVERITIES.join(", ")}`);
  if (severities.length) q = q.in("severity", severities as never[]);
  if (p.get("house")) q = q.eq("house_slug", p.get("house")!.toLowerCase());
  const since = p.get("updated_since");
  if (since) {
    if (Number.isNaN(Date.parse(since))) return bad("updated_since must be an ISO date/time");
    q = q.gte("updated_at", new Date(since).toISOString());
  }
  for (const word of (p.get("q") ?? "").split(/\s+/).filter(Boolean).slice(0, 8)) q = q.ilike("title", `%${esc(word)}%`);

  const [{ data, count, error }, names] = await Promise.all([
    q.order("created_at", { ascending: false }).range(offset, offset + limit - 1),
    projectNames(),
  ]);
  if (error) throw new Error(error.message);
  const total = count ?? 0;
  return NextResponse.json({
    total,
    limit,
    offset,
    next_offset: offset + limit < total ? offset + limit : null,
    entries: (data ?? []).map((e) => shapeLibrary(e as unknown as Record<string, unknown>, names)),
  });
});

/**
 * POST /api/grok/library: add a Master Bug Library entry, live at once (tagged "grok").
 * {title, platform (android|ios|generic|tradecast|web_tradecast), description?, steps_to_reproduce? (or steps),
 *  severity? (default minor), category?, area?, tags? (strings), collection? (java_to_flutter),
 *  force? (true = add even if an entry with the same title is already on that list)}
 * -> 201 {status: "created", entry} or 200 {status: "exists", entry} (same title, same list)
 */
export const POST = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;

  const title = str(body.title).slice(0, TITLE_MAX);
  if (!title) return bad("title is required");
  const platform = str(body.platform);
  if (!LIBRARY_PLATFORMS.includes(platform as never)) {
    return bad(`platform is required, one of: ${LIBRARY_PLATFORMS.join(", ")} (generic = Android and iOS alike)`);
  }
  const severity = (str(body.severity) || "minor") as Severity;
  if (!SEVERITIES.includes(severity)) return bad(`severity must be one of: ${SEVERITIES.join(", ")}`);
  const collection = str(body.collection) || null;
  if (collection && !LIBRARY_COLLECTIONS.includes(collection as never)) {
    return bad(`collection must be one of: ${LIBRARY_COLLECTIONS.join(", ")}`);
  }
  const area = str(body.area) || null;
  if (area) {
    const keys = await areaKeys();
    if (!keys.includes(area)) return bad(`area must be one of: ${keys.join(", ")}`);
  }
  const cat = await categoryId(body.category);
  if (cat && typeof cat === "object") return bad(cat.error);
  if (body.tags !== undefined && !Array.isArray(body.tags)) return bad("tags must be a list of strings");
  const tags = [...new Set(["grok", ...((body.tags as unknown[] | undefined) ?? []).map((t) => str(t).toLowerCase()).filter(Boolean)])].slice(0, 20);
  const dbPlatform = platform === "generic" ? null : platform;

  const supabase = db();
  if (body.force !== true) {
    let dup = supabase
      .from("base_page")
      .select(LIBRARY_SELECT)
      .eq("source_type", "master_bug")
      .ilike("title", esc(title));
    dup = dbPlatform ? dup.eq("platform", dbPlatform) : dup.is("platform", null);
    dup = collection ? dup.eq("collection", collection) : dup.is("collection", null);
    const { data: existing, error } = await dup.limit(1);
    if (error) throw new Error(error.message);
    if (existing?.length) {
      return NextResponse.json({
        status: "exists",
        entry: shapeLibrary(existing[0] as unknown as Record<string, unknown>, await projectNames()),
      });
    }
  }

  const { data: created, error: insErr } = await supabase
    .from("base_page")
    .insert({
      source_type: "master_bug",
      project_id: null,
      title,
      description: str(body.description).slice(0, TEXT_MAX) || null,
      steps_to_reproduce: str(body.steps_to_reproduce ?? body.steps).slice(0, TEXT_MAX) || null,
      severity,
      platform: dbPlatform,
      collection,
      area,
      category_id: cat,
      tags,
      created_by: null,
    })
    .select(LIBRARY_SELECT)
    .single();
  if (insErr) throw new Error(insErr.message);
  return NextResponse.json(
    { status: "created", entry: shapeLibrary(created as unknown as Record<string, unknown>, new Map()) },
    { status: 201 },
  );
});
