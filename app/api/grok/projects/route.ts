import { NextResponse } from "next/server";
import { allRows, bad, checkGrokKey, db, handle } from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PLATFORMS = ["android", "ios", "tradecast", "web_tradecast"];

/**
 * GET /api/grok/projects[?platform=android|ios|tradecast]: every project with its house, current
 * version, all its versions (newest first, with release-notes and done flags) and its bug counts by
 * status. A project's bugs: GET /api/grok/projects/{id} or GET /api/grok/bugs?project=<id>.
 */
export const GET = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const platform = new URL(req.url).searchParams.get("platform");
  if (platform && !PLATFORMS.includes(platform)) return bad(`platform must be one of: ${PLATFORMS.join(", ")}`);

  const supabase = db();
  const projects = await allRows((a, b) => {
    let q = supabase
      .from("projects")
      .select("id, name, description, platform, house_slug, house_group, current_version, android_package, ios_bundle_id, created_at, updated_at")
      .order("name")
      .range(a, b);
    if (platform) q = q.eq("platform", platform);
    return q;
  });
  const ids = new Set(projects.map((p) => p.id));
  const [releases, bugs] = await Promise.all([
    allRows((a, b) => supabase.from("releases").select("project_id, version, status, release_notes_ref, started_at").order("started_at", { ascending: false }).range(a, b)),
    allRows((a, b) => supabase.from("bugs").select("project_id, status").range(a, b)),
  ]);

  const versions = new Map<string, { version: string; status: string; has_release_notes: boolean }[]>();
  for (const r of releases) {
    if (!ids.has(r.project_id)) continue;
    const list = versions.get(r.project_id) ?? [];
    list.push({ version: r.version, status: r.status, has_release_notes: !!r.release_notes_ref });
    versions.set(r.project_id, list);
  }
  const counts = new Map<string, Record<string, number>>();
  for (const b of bugs) {
    if (!ids.has(b.project_id)) continue;
    const c = counts.get(b.project_id) ?? { total: 0 };
    c.total += 1;
    c[b.status] = (c[b.status] ?? 0) + 1;
    counts.set(b.project_id, c);
  }

  return NextResponse.json({
    count: projects.length,
    projects: projects.map((p) => {
      const c = counts.get(p.id) ?? { total: 0 };
      return {
        id: p.id,
        name: p.name,
        description: p.description,
        platform: p.platform,
        house: p.house_slug ?? p.house_group,
        app_id: p.platform === "ios" ? p.ios_bundle_id : p.android_package,
        current_version: p.current_version,
        versions: versions.get(p.id) ?? [],
        bugs: { ...c, not_closed: c.total - (c.closed ?? 0) },
        created_at: p.created_at,
        updated_at: p.updated_at,
      };
    }),
  });
});
