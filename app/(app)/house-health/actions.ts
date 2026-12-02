"use server";

import { revalidatePath } from "next/cache";
import { requireProfile } from "@/lib/auth";
import { isManager } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { hashHouseKey, houseKeyPrefix, newHouseKey } from "@/lib/house-monitor";

/**
 * Adding, re-keying and revoking houses (migration 0083). The key is made here, shown once to the
 * person who asked, and only its sha256 reaches the database. The functions re-check QA/admin.
 */
type KeyResult = { error?: string; id?: string; key?: string };

export async function addHouse(name: string, expectedUser: string): Promise<KeyResult> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can add houses." };
  const n = name.trim();
  if (!n || n.length > 80) return { error: "Give the house a name (up to 80 characters)." };
  const key = newHouseKey();
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("house_create", {
    p_name: n,
    p_expected_user: expectedUser.trim() || null,
    p_key_hash: await hashHouseKey(key),
    p_key_prefix: houseKeyPrefix(key),
  });
  if (error) return { error: /houses_name_key|duplicate/.test(error.message) ? `There is already a house called "${n}".` : error.message };
  revalidatePath("/house-health");
  return { id: data as string, key };
}

export async function rekeyHouse(id: string): Promise<KeyResult> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can change a house key." };
  const key = newHouseKey();
  const supabase = await createClient();
  const { error } = await supabase.rpc("house_rekey", { p_id: id, p_key_hash: await hashHouseKey(key), p_key_prefix: houseKeyPrefix(key) });
  if (error) return { error: error.message };
  revalidatePath("/house-health");
  revalidatePath(`/house-health/${id}`);
  return { id, key };
}

export async function revokeHouse(id: string): Promise<{ error?: string }> {
  const { level } = await requireProfile();
  if (!isManager(level)) return { error: "Only QA or an admin can revoke a house." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("house_revoke", { p_id: id });
  if (error) return { error: error.message };
  revalidatePath("/house-health");
  revalidatePath(`/house-health/${id}`);
  return {};
}
