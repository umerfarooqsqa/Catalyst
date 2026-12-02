import "server-only";
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/lib/types/database";
import type { AppVersions, AppWarningItem } from "@/components/AppWarningsSection";
import { warningLevel, type WarningLevel } from "@/lib/monitor/levels";

/**
 * The app-warning cards as My Queue shows them (AppWarningsSection): open cards, each with its
 * level, the bug it was filed as, the bugs of a "Critical bugs on live" card, and per app the
 * versions on Play; plus this person's "Email me" switches. Shared by My Queue (every card) and
 * the Crashlytics section (one app's Firebase Crashlytics + Android vitals cards).
 * RLS decides what comes back: developers (contributor level) read no cards (0056).
 */
export async function loadWarningCards(
  supabase: SupabaseClient<Database>,
  /** houses (0083): "only" the House Monitor's cards (source house:...), "exclude" them, or both (default) */
  opts: { userId: string; projectId?: string; sources?: string[]; houses?: "only" | "exclude" },
): Promise<{ items: AppWarningItem[]; apps: Record<string, AppVersions>; emailPrefs: Partial<Record<WarningLevel, boolean>> }> {
  let query = supabase
    .from("app_warnings")
    .select(
      "id, project_id, source, kind, severity, title, detail, action_url, active, data, bug_id, first_seen_at, last_seen_at, cleared_at, reopened_count, projects(name, current_version, android_package)",
    )
    .eq("status", "open");
  if (opts.projectId) query = query.eq("project_id", opts.projectId);
  if (opts.sources) query = query.in("source", opts.sources);
  if (opts.houses === "only") query = query.like("source", "house:%");
  if (opts.houses === "exclude") query = query.not("source", "like", "house:%");
  const { data: warningRows } = await query.order("last_seen_at", { ascending: false }).limit(500);
  const appWarnings: AppWarningItem[] = [...(warningRows ?? [])]
    .sort((a, b) => (a.projects?.name ?? "").localeCompare(b.projects?.name ?? ""))
    .map(({ projects: _p, ...w }) => ({ ...w, level: warningLevel(w) }));
  // Critical cards are filed as bugs (0065): the card opens its bug and shows where it stands
  const filedIds = [...new Set(appWarnings.map((w) => w.bug_id).filter((id): id is string => !!id))];
  if (filedIds.length) {
    const { data: filed } = await supabase
      .from("bugs")
      .select("id, status, assignee:profiles!bugs_assignee_id_fkey(full_name)")
      .in("id", filedIds);
    for (const w of appWarnings) {
      const b = filed?.find((x) => x.id === w.bug_id);
      if (b) w.bug = { id: b.id, status: b.status, assignee: b.assignee?.full_name ?? null };
    }
  }
  // "Critical bugs on live" cards list the bugs, by the release the monitor counted (data.release_id,
  // or the version in the fingerprint for cards found before 2026-10-28)
  const liveCards = appWarnings.filter((w) => w.kind === "critical_bugs_live");
  if (liveCards.length) {
    const fact = (w: AppWarningItem, k: string) => (w.data as Record<string, unknown> | null)?.[k];
    const missing = liveCards.filter((w) => !fact(w, "release_id"));
    const { data: rels } = missing.length
      ? await supabase
          .from("releases")
          .select("id, project_id, version")
          .in("project_id", missing.map((w) => w.project_id))
      : { data: [] };
    const releaseOf = new Map<string, string>();
    for (const w of liveCards) {
      const version = String(fact(w, "version") ?? w.title.replace(/^.* live version /, ""));
      const id = (fact(w, "release_id") as string | undefined) ?? rels?.find((r) => r.project_id === w.project_id && r.version === version)?.id;
      if (id) releaseOf.set(w.id, id);
    }
    const { data: liveBugs } = releaseOf.size
      ? await supabase
          .from("bugs")
          .select("id, title, status, release_id, assignee:profiles!bugs_assignee_id_fkey(full_name)")
          .in("release_id", [...new Set(releaseOf.values())])
          .eq("severity", "critical")
          .in("status", ["open", "in_progress", "reopened"])
          .order("created_at", { ascending: false })
      : { data: [] };
    for (const w of liveCards)
      w.bugs = (liveBugs ?? [])
        .filter((b) => b.release_id === releaseOf.get(w.id))
        .map((b) => ({ id: b.id, title: b.title, status: b.status, assignee: b.assignee?.full_name ?? null }));
  }
  // this person's "Email me" switch per tab (0063)
  const { data: prefRows } = await supabase
    .from("app_warning_email_prefs")
    .select("category, enabled")
    .eq("user_id", opts.userId);
  const emailPrefs = Object.fromEntries((prefRows ?? []).map((p) => [p.category, p.enabled]));
  const warnApps: Record<string, AppVersions> = {};
  if (warningRows?.length) {
    const ids = [...new Set(warningRows.map((w) => w.project_id))];
    const { data: pvs } = await supabase
      .from("play_versions")
      .select("project_id, package, live_version, live_code, upcoming_version, upcoming_code, upcoming_status, upcoming_track, upcoming_fraction, checked_at")
      .in("project_id", ids);
    const codes = [...new Set((pvs ?? []).flatMap((v) => [v.live_code, v.upcoming_code]).filter((c): c is number => c !== null))];
    const { data: builds } = codes.length
      ? await supabase
          .from("play_builds")
          .select("package, version_code, target_sdk, min_sdk")
          .in("package", [...new Set((pvs ?? []).map((v) => v.package))])
          .in("version_code", codes)
      : { data: [] };
    const sdk = new Map((builds ?? []).map((b) => [`${b.package}:${b.version_code}`, b]));
    const pvOf = new Map((pvs ?? []).map((v) => [v.project_id, v]));
    const build = (pkg: string, version: string | null, code: number | null) => {
      if (version === null && code === null) return null;
      const b = code !== null ? sdk.get(`${pkg}:${code}`) : undefined;
      return { version, code, target: b?.target_sdk ?? null, min: b?.min_sdk ?? null };
    };
    for (const w of warningRows) {
      if (warnApps[w.project_id]) continue;
      const pv = pvOf.get(w.project_id);
      const up = pv ? build(pv.package, pv.upcoming_version, pv.upcoming_code) : null;
      warnApps[w.project_id] = {
        name: w.projects?.name ?? "?",
        package: w.projects?.android_package ?? pv?.package ?? null,
        tested: w.projects?.current_version ?? null,
        live: pv ? build(pv.package, pv.live_version, pv.live_code) : null,
        upcoming: up && pv
          ? { ...up, status: pv.upcoming_status, track: pv.upcoming_track, fraction: pv.upcoming_fraction }
          : null,
        checkedAt: pv?.checked_at ?? null,
      };
    }
  }

  return { items: appWarnings, apps: warnApps, emailPrefs };
}
