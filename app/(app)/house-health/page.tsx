import { redirect } from "next/navigation";
import { requireProfile, getUserPlatform } from "@/lib/auth";
import { isManager } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { PageHeader } from "@/components/ui";
import HouseHealth from "@/components/HouseHealth";
import { canSeeFailurePoints } from "@/lib/failure-points";
import { findKineticProject } from "@/lib/failure-points-server";
import { HOUSE_COLUMNS, type HouseRow } from "@/lib/house-monitor";

export const dynamic = "force-dynamic";

/**
 * House health (2026-12-02, migration 0083): every Kinetic house the House Monitor watches, what it
 * reported last and the failure points open on it. Seen by the people who see Failure points.
 */
export default async function HouseHealthPage() {
  const { level } = await requireProfile();
  if (!canSeeFailurePoints(await getUserPlatform())) redirect("/dashboard");
  const supabase = await createClient();
  const project = await findKineticProject(supabase);
  const [{ data: houses }, { data: cards }, { data: cfg }] = await Promise.all([
    supabase.from("houses").select(HOUSE_COLUMNS).order("name"),
    supabase
      .from("app_warnings")
      .select("id, source, severity, title, data")
      .like("source", "house:%")
      .eq("status", "open")
      .eq("active", true),
    supabase.from("house_monitor_config").select("rules_version, silent_minutes").maybeSingle(),
  ]);
  return (
    <div>
      <PageHeader
        title="House health"
        subtitle="Kinetic MainServer on each client house, as the House Monitor sees it: FIX, DB link, MSMQ, ports, firewall, disk and clock, pushed every 2 minutes. S1 failure points are filed as bugs; S1 and S2 ring QA and admins."
      />
      <HouseHealth
        houses={(houses ?? []) as unknown as HouseRow[]}
        cards={(cards ?? []).map((c) => ({ ...c, house_id: c.source.split(":")[1] }))}
        canManage={isManager(level)}
        hasProject={!!project}
        rulesVersion={cfg?.rules_version ?? null}
        silentMinutes={cfg?.silent_minutes ?? 6}
      />
    </div>
  );
}
