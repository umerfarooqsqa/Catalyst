import { NextResponse } from "next/server";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { HOUSE_CADENCE, HOUSE_KEY_RE, hashHouseKey } from "@/lib/house-monitor";

export const runtime = "nodejs";

/**
 * What a house agent needs from the portal (migration 0083), fetched at start and then hourly:
 * the ErrorLogs signatures it counts on the box (log text never leaves the house, only
 * "log.<FP id>": count), the cadence, and the rules version.
 * GET -> {rules_version, cadence, house, logs: [{fp_id, patterns}]}. Auth: header x-house-key.
 */
export async function GET(req: Request) {
  const key = req.headers.get("x-house-key") ?? "";
  if (!HOUSE_KEY_RE.test(key)) return NextResponse.json({ error: "missing or malformed x-house-key" }, { status: 401 });
  const db = serviceRoleClient();
  const { data: house } = await db
    .from("houses")
    .select("name")
    .eq("key_hash", await hashHouseKey(key))
    .is("revoked_at", null)
    .maybeSingle();
  if (!house) return NextResponse.json({ error: "unknown_key" }, { status: 401 });
  const [{ data: rules }, { data: cfg }] = await Promise.all([
    db.from("house_rules").select("fp_id, patterns").eq("signal", "log").order("rule_key"),
    db.from("house_monitor_config").select("rules_version").maybeSingle(),
  ]);
  return NextResponse.json({
    rules_version: cfg?.rules_version ?? null,
    cadence: HOUSE_CADENCE,
    house: house.name,
    logs: (rules ?? []).map((r) => ({ fp_id: r.fp_id, patterns: r.patterns ?? [] })),
  });
}
