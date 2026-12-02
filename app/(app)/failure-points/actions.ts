"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { canManageProjects } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { KINETIC_PROJECT_NAME } from "@/lib/failure-points";
import { findKineticProject } from "@/lib/failure-points-server";

/** Creates the Kinetic MainServer project (no platform: QA/admin and cross-platform staff see it). */
export async function createKineticProject(): Promise<{ error?: string; id?: string }> {
  const { userId, level } = await requireProfile();
  if (!canManageProjects(level)) return { error: "Only QA or an admin can create projects." };
  const supabase = await createClient();
  const existing = await findKineticProject(supabase);
  if (existing) return { id: existing.id };
  const { data, error } = await supabase
    .from("projects")
    .insert({
      name: KINETIC_PROJECT_NAME,
      description:
        "CATS Kinetic MainServer (house servers, release/deploy pipeline, QA Console). Bugs here are filed from the Failure points register.",
      created_by: userId,
      platform: null,
    })
    .select("id")
    .single();
  if (error) return { error: error.message };
  revalidatePath("/", "layout");
  return { id: data.id };
}
