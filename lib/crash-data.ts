import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import { CRASH_SOURCES } from "@/lib/test-sections";
import type { TrendSeries } from "@/components/VitalsTrend";

/** Google's defaults (app_monitor_config, 0056), used when the viewer can't read the config. */
const DEFAULT_LIMITS = { crash: 0.0109, anr: 0.0047 };

export async function rateLimits(supabase: SupabaseClient<Database>) {
  const { data } = await supabase.from("app_monitor_config").select("crash_limit, anr_limit").maybeSingle();
  return { crash: Number(data?.crash_limit ?? DEFAULT_LIMITS.crash), anr: Number(data?.anr_limit ?? DEFAULT_LIMITS.anr) };
}

/** The last `days` days of crash and ANR rates (app_vitals_history, 0081); empty until 0081 is applied. */
export async function rateHistory(supabase: SupabaseClient<Database>, projectIds: string[], days: number) {
  if (!projectIds.length) return [];
  const since = new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
  const { data, error } = await supabase
    .from("app_vitals_history")
    .select("project_id, metric, day, rate, users")
    .in("project_id", projectIds)
    .gte("day", since)
    .order("day", { ascending: false })
    .limit(5000);
  return error ? [] : (data ?? []);
}

export function trendSeries(
  rows: { metric: string; day: string; rate: number; users: number | null }[],
  limits: { crash: number; anr: number },
): TrendSeries[] {
  const pick = (m: string) => rows.filter((r) => r.metric === m).map((r) => ({ day: r.day, rate: Number(r.rate), users: r.users }));
  return [
    { metric: "crash_rate", label: "User-perceived crash rate", limit: limits.crash, points: pick("crash_rate") },
    { metric: "anr_rate", label: "User-perceived ANR rate", limit: limits.anr, points: pick("anr_rate") },
  ];
}

/** Every bug a Crashlytics / vitals card was filed as (0065/0066), with its card's project. */
export async function crashBugIds(supabase: SupabaseClient<Database>, projectId?: string) {
  let q = supabase.from("app_warnings").select("project_id, bug_id").in("source", CRASH_SOURCES).not("bug_id", "is", null);
  if (projectId) q = q.eq("project_id", projectId);
  const { data } = await q.limit(5000);
  return (data ?? []).filter((w): w is { project_id: string; bug_id: string } => !!w.bug_id);
}
