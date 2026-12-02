import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import catalogJson from "@/lib/failure-points/catalog.json";
import {
  automationKey,
  BUG_AREA,
  findEntry,
  KINETIC_PROJECT_NAME,
  renderBug,
  type FpCatalog,
  type FpContext,
} from "@/lib/failure-points";
import { normalizeVersion } from "@/lib/release-notes";

export const FP_CATALOG = catalogJson as unknown as FpCatalog;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Db = SupabaseClient<any, any, any>;

/** The Kinetic MainServer project (no platform), or null when nobody has created it yet. */
export async function findKineticProject(db: Db): Promise<{ id: string; name: string } | null> {
  const { data } = await db
    .from("projects")
    .select("id, name")
    .ilike("name", KINETIC_PROJECT_NAME)
    .is("platform", null)
    .limit(1)
    .maybeSingle();
  return (data as { id: string; name: string } | null) ?? null;
}

export type FileFpInput = FpContext & { fpId: string };
export type FileFpResult =
  | { ok: true; bug_id: string; created: boolean; project_id: string; key: string }
  | { ok: false; status: number; error: string };

/**
 * Files one occurrence of a failure point as a bug in the Kinetic MainServer project.
 * - The bug is rendered here from the bundled catalog; only context (version, house, host,
 *   notes, output) comes from the caller, and all of it is redacted.
 * - automation_key "fp:<id>|<version>|<house>": the same failure on the same version and house is
 *   one bug, however many times (or from however many places) it is filed.
 * - The version becomes a release of the project when it doesn't exist yet.
 * `db` is the person's session (RLS applies) or, for the QA Console route, the service role.
 */
export async function fileFailurePointBug(db: Db, input: FileFpInput, createdBy: string | null): Promise<FileFpResult> {
  const entry = findEntry(FP_CATALOG, String(input.fpId || ""));
  if (!entry) return { ok: false, status: 400, error: `Unknown failure point ${input.fpId}` };
  const rawVersion = String(input.version ?? "").trim();
  const version = rawVersion ? normalizeVersion(rawVersion) : null;
  if (rawVersion && !version) return { ok: false, status: 400, error: `'${rawVersion}' is not a version. Write it like 8.2.4.3.` };
  const house = String(input.house ?? "").trim().slice(0, 80);

  const project = await findKineticProject(db);
  if (!project) {
    return { ok: false, status: 409, error: `There is no "${KINETIC_PROJECT_NAME}" project yet. Create it on the Failure points page first.` };
  }

  const key = automationKey(entry.id, version ?? "", house);
  const { data: existing } = await db
    .from("bugs")
    .select("id")
    .eq("project_id", project.id)
    .eq("automation_key", key)
    .maybeSingle();
  if (existing) return { ok: true, bug_id: (existing as { id: string }).id, created: false, project_id: project.id, key };

  let releaseId: string | null = null;
  if (version) {
    const { data: rel } = await db.from("releases").select("id").eq("project_id", project.id).eq("version", version).maybeSingle();
    releaseId = (rel as { id: string } | null)?.id ?? null;
    if (!releaseId) {
      const { data: made, error } = await db.from("releases").insert({ project_id: project.id, version }).select("id").single();
      if (error) return { ok: false, status: 500, error: `Could not add version ${version}: ${error.message}` };
      releaseId = (made as { id: string }).id;
    }
  }

  let area: string | null = BUG_AREA[entry.category] ?? null;
  if (area) {
    const { data: rc } = await db.from("role_categories").select("key").eq("key", area).maybeSingle();
    if (!rc) area = null;
  }

  const bug = renderBug(FP_CATALOG, entry, { ...input, version: version ?? "", house });
  const { data: made, error } = await db
    .from("bugs")
    .insert({
      project_id: project.id,
      title: bug.title,
      description: bug.description,
      steps_to_reproduce: bug.steps_to_reproduce,
      severity: bug.severity,
      release_id: releaseId,
      area,
      source: "manual",
      automation_key: key,
      created_by: createdBy,
    })
    .select("id")
    .single();
  if (error) {
    if (error.code === "23505") {
      // filed by someone else a moment ago
      const { data: again } = await db.from("bugs").select("id").eq("project_id", project.id).eq("automation_key", key).maybeSingle();
      if (again) return { ok: true, bug_id: (again as { id: string }).id, created: false, project_id: project.id, key };
    }
    return { ok: false, status: 500, error: error.message };
  }
  return { ok: true, bug_id: (made as { id: string }).id, created: true, project_id: project.id, key };
}
