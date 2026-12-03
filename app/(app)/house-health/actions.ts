"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { isManager } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";

/**
 * Approving, rejecting and revoking houses (migrations 0083, 0084). Houses enrol themselves: the agent
 * makes its own key and sends only its hash, so nobody here ever handles a key. The functions re-check
 * QA/admin.
 */
type Result = { error?: string };

async function call(fn: "house_approve" | "house_reject" | "house_revoke", id: string, verb: string): Promise<Result> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: `Only QA or an admin can ${verb} a house.` };
  const supabase = await createClient();
  const { error } = await supabase.rpc(fn, { p_id: id });
  if (error) return { error: error.message };
  revalidatePath("/house-health");
  revalidatePath(`/house-health/${id}`);
  return {};
}

export async function approveHouse(id: string): Promise<Result> {
  return call("house_approve", id, "approve");
}

export async function rejectHouse(id: string): Promise<Result> {
  return call("house_reject", id, "reject");
}

export async function revokeHouse(id: string): Promise<Result> {
  return call("house_revoke", id, "revoke");
}
