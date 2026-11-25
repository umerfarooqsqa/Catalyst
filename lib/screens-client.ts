import type { SupabaseClient } from "@supabase/supabase-js";
import { matchCapture, nameKey, SCREEN_SELECT, type CaptureContext, type ScreenOption } from "@/lib/bug-screen";

/**
 * Screens (migration 0079), the browser side: adding a screen, its reference shot (bucket
 * screen-shots, "<project id>/<screen id>-<stamp>.jpg") and classifying a bug from a phone capture.
 * Writes run under the person's session, so RLS keeps them to QA/admin.
 */

export const SCREEN_BUCKET = "screen-shots";

/** A screen of this project with that name: the existing one when the name is taken. */
export async function createScreen(
  supabase: SupabaseClient,
  projectId: string,
  name: string,
  extra: { source?: "manual" | "capture"; match_ids?: string[]; description?: string | null; created_by?: string } = {},
): Promise<{ screen: ScreenOption | null; error: string | null }> {
  const clean = name.trim().replace(/\s+/g, " ").slice(0, 120);
  if (!nameKey(clean)) return { screen: null, error: "Give the screen a name." };
  const { data, error } = await supabase
    .from("screens")
    .insert({ project_id: projectId, name: clean, source: extra.source ?? "manual", match_ids: extra.match_ids ?? [],
      description: extra.description ?? null, created_by: extra.created_by ?? null, sort_order: 1000 })
    .select(SCREEN_SELECT)
    .single();
  if (!error) return { screen: data as ScreenOption, error: null };
  if (error.code === "23505") {
    const { data: existing } = await supabase
      .from("screens")
      .select(SCREEN_SELECT)
      .eq("project_id", projectId)
      .eq("name_key", nameKey(clean))
      .maybeSingle();
    if (existing) return { screen: existing as ScreenOption, error: null };
  }
  return { screen: null, error: error.message };
}

/** Downscales a screenshot and re-encodes it as JPEG (phone PNGs are ~600 KB at full size). */
export async function toReferenceJpeg(blob: Blob): Promise<Blob> {
  const bmp = await createImageBitmap(blob);
  const scale = Math.min(1, 720 / bmp.width, 1600 / bmp.height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return await new Promise<Blob>((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("Couldn't read the image"))), "image/jpeg", 0.85),
  );
}

/** Saves the screen's reference shot (replacing the old one) and returns null or an error. */
export async function uploadReference(
  supabase: SupabaseClient,
  projectId: string,
  screen: Pick<ScreenOption, "id" | "reference_path">,
  image: Blob,
): Promise<string | null> {
  let jpeg: Blob;
  try {
    jpeg = await toReferenceJpeg(image);
  } catch (e) {
    return e instanceof Error ? e.message : String(e);
  }
  const path = `${projectId}/${screen.id}-${Date.now()}.jpg`;
  const { error: upErr } = await supabase.storage.from(SCREEN_BUCKET).upload(path, jpeg, { contentType: "image/jpeg" });
  if (upErr) return upErr.message;
  const { error } = await supabase
    .from("screens")
    .update({ reference_path: path, reference_updated_at: new Date().toISOString() })
    .eq("id", screen.id);
  if (error) {
    await supabase.storage.from(SCREEN_BUCKET).remove([path]);
    return error.message;
  }
  if (screen.reference_path) await supabase.storage.from(SCREEN_BUCKET).remove([screen.reference_path]);
  return null;
}

/** Signed URLs (1 h) for reference shots, in one call. */
export async function referenceUrls(supabase: SupabaseClient, paths: string[]): Promise<Map<string, string>> {
  const list = [...new Set(paths.filter(Boolean))];
  if (!list.length) return new Map();
  const { data } = await supabase.storage.from(SCREEN_BUCKET).createSignedUrls(list, 3600);
  const out = new Map<string, string>();
  for (const d of data ?? []) if (d.path && d.signedUrl) out.set(d.path, d.signedUrl);
  return out;
}

/**
 * After a phone capture ("Capture where it happens"): file the bug under the screen the capture
 * was taken on, if the bug has none yet. No match keeps the capture's screen name as the bug's
 * hint, for QA to add or map later. A matched screen without a reference shot gets the capture's.
 * Only QA/admin (canClassify) change the bug or the screen; for others this does nothing.
 */
export async function applyCapture(
  supabase: SupabaseClient,
  bug: { id: string; project_id: string; screen_id?: string | null },
  ctx: (CaptureContext & Record<string, unknown>) | null | undefined,
  shot: { b64?: string; type?: string },
  canClassify: boolean,
): Promise<{ screen: string | null; hint: string | null }> {
  if (!canClassify || !ctx) return { screen: null, hint: null };
  const { data } = await supabase.from("screens").select(SCREEN_SELECT).eq("project_id", bug.project_id);
  const screens = (data ?? []) as ScreenOption[];
  const match = matchCapture(ctx, screens);
  const hint = (ctx.screen || ctx.activity || "").toString().slice(0, 120) || null;
  if (!match) {
    if (!bug.screen_id && hint) await supabase.from("bugs").update({ screen_hint: hint }).eq("id", bug.id);
    return { screen: null, hint };
  }
  if (!bug.screen_id) await supabase.from("bugs").update({ screen_id: match.id }).eq("id", bug.id);
  // remember the activity, so the next capture of this screen matches even under another name
  const activity = (ctx.activity || "").toString().trim();
  if (activity && !match.match_ids.some((m) => m.toLowerCase() === activity.toLowerCase())) {
    await supabase.from("screens").update({ match_ids: [...match.match_ids, activity].slice(0, 20) }).eq("id", match.id);
  }
  if (!match.reference_path && shot.b64) {
    const bin = Uint8Array.from(atob(shot.b64), (c) => c.charCodeAt(0));
    await uploadReference(supabase, bug.project_id, match, new Blob([bin], { type: shot.type || "image/jpeg" }));
  }
  return { screen: match.name, hint: null };
}
