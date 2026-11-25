"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { requireProfile } from "@/lib/auth";
import { canAdminister, canManageProjects, isManager } from "@/lib/permissions";
import { normalizeVersion } from "@/lib/release-notes";

export async function createProject(formData: FormData) {
  const { userId, level } = await requireProfile();
  if (!canManageProjects(level)) throw new Error("Not authorized");

  const name = String(formData.get("name") || "").trim();
  const description = String(formData.get("description") || "").trim() || null;
  if (!name) throw new Error("Name is required");
  // only the Tradecast (0064) and Web Tradecast (0077) lists send one; Android/iOS is set later
  // on Settings, as before
  const sent = String(formData.get("platform") || "");
  const platform = sent === "tradecast" || sent === "web_tradecast" ? sent : null;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("projects")
    .insert({ name, description, created_by: userId, platform })
    .select("id")
    .single();
  if (error) throw new Error(error.message);

  revalidatePath("/", "layout"); // refresh the sidebar project list
  redirect(`/projects/${data.id}`);
}

export async function deleteProject(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");

  const projectId = String(formData.get("project_id") || "");
  const confirm = String(formData.get("confirm") || "").trim();
  if (!projectId) throw new Error("Missing project id");

  const supabase = await createClient();
  const { data: project, error: readErr } = await supabase
    .from("projects")
    .select("id, name")
    .eq("id", projectId)
    .single();
  if (readErr || !project) throw new Error("Project not found");

  // Belt-and-braces: the client gates the button on this too, but never
  // trust that — a mismatched confirmation must not delete anything.
  if (confirm !== project.name)
    throw new Error("Type the project name exactly to confirm deletion.");

  // Every child table (bugs, tasks, requirements, test_cases, base_page
  // client_requirement rows, requirement_documents, sla_settings,
  // project_members — and their own children: comments, attachments,
  // notifications) is ON DELETE CASCADE, so this one delete clears the
  // whole project. RLS still gates it to admins.
  const { error } = await supabase.from("projects").delete().eq("id", projectId);
  if (error) throw new Error(error.message);

  revalidatePath("/", "layout"); // refresh the sidebar project list
  redirect("/projects");
}

export async function addProjectMember(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const user_id = String(formData.get("user_id"));

  const supabase = await createClient();
  const { error } = await supabase
    .from("project_members")
    .upsert({ project_id, user_id });
  if (error) throw new Error(error.message);
  revalidatePath(`/projects/${project_id}/settings`);
}

export async function removeProjectMember(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const user_id = String(formData.get("user_id"));

  const supabase = await createClient();
  const { error } = await supabase
    .from("project_members")
    .delete()
    .eq("project_id", project_id)
    .eq("user_id", user_id);
  if (error) throw new Error(error.message);
  revalidatePath(`/projects/${project_id}/settings`);
}

/**
 * Sets which platform a project belongs to. The Master Bug Library connects
 * Android entries only to Android projects and iOS entries only to iOS ones,
 * so this decides which library list a project can pull from. Projects that
 * are half of a house's Android/iOS pair (house_group set) are locked: their
 * platform is what links them to their sibling and the automation mapping.
 */
export async function updateProjectPlatform(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const platform = String(formData.get("platform") || "");
  if (!["android", "ios", "tradecast", "web_tradecast"].includes(platform))
    throw new Error("Choose Android, iOS, Tradecast or Web Tradecast.");

  const supabase = await createClient();
  const { data: project, error: readErr } = await supabase
    .from("projects")
    .select("house_group, house_slug")
    .eq("id", project_id)
    .single();
  if (readErr || !project) throw new Error("Project not found");
  if (project.house_group || project.house_slug)
    throw new Error("This project is part of a house's Android/iOS pair; its platform can't be changed.");

  const { error } = await supabase.from("projects").update({ platform }).eq("id", project_id);
  if (error) throw new Error(error.message);
  revalidatePath(`/projects/${project_id}/settings`);
  revalidatePath("/master-library");
}

/** The Android package name the cloud app monitor checks on Google Play (migration 0056). */
export async function updateAndroidPackage(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const pkg = String(formData.get("android_package") || "").trim() || null;
  if (pkg && !/^[A-Za-z][A-Za-z0-9_]*(\.[A-Za-z][A-Za-z0-9_]*)+$/.test(pkg)) {
    throw new Error("A package name looks like com.company.app.");
  }
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update({ android_package: pkg }).eq("id", project_id);
  if (error) {
    throw new Error(error.code === "23505" ? "Another project already has this package." : error.message);
  }
  revalidatePath(`/projects/${project_id}/settings`);
}

/** The iOS app's bundle id (migration 0069): which app on the iPhone the Mac runner tests. */
export async function updateIosBundleId(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const bid = String(formData.get("ios_bundle_id") || "").trim() || null;
  if (bid && !/^[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+$/.test(bid)) {
    throw new Error("A bundle id looks like com.company.app.");
  }
  const supabase = await createClient();
  const { error } = await supabase.from("projects").update({ ios_bundle_id: bid }).eq("id", project_id);
  if (error) {
    throw new Error(error.code === "23505" ? "Another project already has this bundle id." : error.message);
  }
  revalidatePath(`/projects/${project_id}/settings`);
}

/**
 * "App versions" panel on the Bugs page (QA/admin): adds a version of this app that
 * bugs can be filed under, and optionally makes it the project's current version (the
 * default for new bugs). Writes under the user's session (RLS `releases_qa_insert`,
 * migration 0037). Adding a version that already exists just returns it.
 * Note: automation runs still need release notes for the current version before they start.
 */
export async function addAppVersion(
  projectId: string,
  rawVersion: string,
  makeCurrent: boolean,
  targetSdk?: number | null,
): Promise<{ error?: string; id?: string; version?: string; existed?: boolean }> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can add app versions." };
  const version = normalizeVersion(rawVersion);
  if (!version) return { error: `'${rawVersion}' is not an app version. Write it like 1.0.7.` };

  const supabase = await createClient();
  const { data: project, error: pErr } = await supabase
    .from("projects")
    .select("id, notify_emails")
    .eq("id", projectId)
    .maybeSingle();
  if (pErr || !project) return { error: pErr?.message ?? "Project not found." };

  const { data: existing } = await supabase
    .from("releases")
    .select("id")
    .eq("project_id", projectId)
    .eq("version", version)
    .maybeSingle();
  let id = existing?.id;
  if (!id) {
    const { data: created, error } = await supabase
      .from("releases")
      .insert({ project_id: projectId, version, notify_emails: project.notify_emails, target_sdk: targetSdk ?? null })
      .select("id")
      .single();
    if (error) return { error: error.message };
    id = created.id;
  } else if (targetSdk) {
    const { error } = await supabase.from("releases").update({ target_sdk: targetSdk }).eq("id", id);
    if (error) return { error: error.message };
  }
  if (makeCurrent) {
    const { error } = await supabase.from("projects").update({ current_version: version }).eq("id", projectId);
    if (error) return { error: `Version added, but making it current failed: ${error.message}` };
  }
  revalidatePath(`/projects/${projectId}/bugs`);
  return { id, version, existed: !!existing };
}

/**
 * A version's target API level (targetSdkVersion), migration 0056. Google has no API for it,
 * so the cloud app monitor reads it from here to check Google Play's target API deadlines.
 * Saving re-checks the app at once (trigger on releases.target_sdk).
 */
export async function setVersionTargetSdk(
  projectId: string,
  releaseId: string,
  targetSdk: number | null,
): Promise<{ error?: string }> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can set a version's target SDK." };
  if (targetSdk !== null && !(Number.isInteger(targetSdk) && targetSdk >= 1 && targetSdk <= 99)) {
    return { error: "Target SDK is an API level, e.g. 35." };
  }
  const supabase = await createClient();
  const { error } = await supabase
    .from("releases")
    .update({ target_sdk: targetSdk })
    .eq("id", releaseId)
    .eq("project_id", projectId);
  if (error) return { error: error.message };
  revalidatePath(`/projects/${projectId}/bugs`);
  return {};
}

/**
 * Sets this house's expected release version + release-notes reference
 * (REQ-2 version gate). Read by the aktrade/akdapiautomation suites via
 * GET /api/automation/version before every run — a mismatch against the
 * app's actual version aborts the whole run.
 */
export async function updateProjectVersion(formData: FormData) {
  const { level } = await requireProfile();
  if (!canAdminister(level)) throw new Error("Not authorized");
  const project_id = String(formData.get("project_id"));
  const current_version = String(formData.get("current_version") || "").trim() || null;
  const release_notes_ref = String(formData.get("release_notes_ref") || "").trim() || null;
  const notify_emails = String(formData.get("notify_emails") || "")
    .split(/[\s,;]+/)
    .map((e) => e.trim())
    .filter((e) => e.includes("@"));

  const supabase = await createClient();
  const { error } = await supabase
    .from("projects")
    .update({ current_version, release_notes_ref, notify_emails })
    .eq("id", project_id);
  if (error) throw new Error(error.message);
  revalidatePath(`/projects/${project_id}/settings`);
}

/**
 * Screens (migration 0079): copies another project's screens into this one, names, descriptions,
 * keywords, phone ids and reference shots. Screens this project already has (same name) are
 * skipped. The white-label apps share most screens, so a new project can start from one.
 */
export async function copyScreensFrom(
  projectId: string,
  fromProjectId: string,
): Promise<{ error?: string; copied?: number; skipped?: number }> {
  const { userId, level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can copy screens." };
  if (projectId === fromProjectId) return { error: "Pick another project." };
  const supabase = await createClient();
  const [{ data: source, error: sErr }, { data: mine }] = await Promise.all([
    supabase
      .from("screens")
      .select("name, name_key, description, keywords, match_ids, reference_path, sort_order")
      .eq("project_id", fromProjectId),
    supabase.from("screens").select("name_key, sort_order").eq("project_id", projectId),
  ]);
  if (sErr) return { error: sErr.message };
  if (!source?.length) return { error: "That project has no screens." };
  const have = new Set((mine ?? []).map((s) => s.name_key));
  const base = Math.max(0, ...(mine ?? []).map((s) => s.sort_order));
  let copied = 0;
  for (const s of source.sort((a, b) => a.sort_order - b.sort_order)) {
    if (have.has(s.name_key)) continue;
    const { data: created, error } = await supabase
      .from("screens")
      .insert({
        project_id: projectId,
        name: s.name,
        description: s.description,
        keywords: s.keywords,
        match_ids: s.match_ids,
        sort_order: base + s.sort_order + 1,
        source: "manual",
        created_by: userId,
      })
      .select("id")
      .single();
    if (error) return { error: error.message, copied, skipped: source.length - copied };
    copied++;
    if (s.reference_path) {
      const to = `${projectId}/${created.id}-${Date.now()}.jpg`;
      const { error: cpErr } = await supabase.storage.from("screen-shots").copy(s.reference_path, to);
      if (!cpErr) {
        await supabase
          .from("screens")
          .update({ reference_path: to, reference_updated_at: new Date().toISOString() })
          .eq("id", created.id);
      }
    }
  }
  revalidatePath(`/projects/${projectId}/screens`);
  revalidatePath(`/projects/${projectId}/bugs`);
  return { copied, skipped: source.length - copied };
}
