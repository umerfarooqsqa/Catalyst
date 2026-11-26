import { NextResponse } from "next/server";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { badPlatform, checkAutomationSecret, parsePlatform, resolveProject } from "@/lib/automation-release";
import type { Json } from "@/lib/types/database";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SUITES = ["market_depth", "recovery", "background"] as const;
const VERDICTS = ["pass", "warn", "fail", "skipped"] as const;
const SUITE_LABEL: Record<string, string> = {
  market_depth: "Market Depth",
  recovery: "Bad network",
  background: "Background data",
};

type Check = { id?: unknown; label?: unknown; value?: unknown; limit?: unknown; unit?: unknown; ok?: unknown; level?: unknown };

const clip = (v: unknown, n: number) => (v === undefined || v === null ? null : String(v).slice(0, n));
const fmt = (v: unknown, unit: string) =>
  v === null || v === undefined ? "never" : v === true ? "yes" : v === false ? "no" : `${v}${unit ? ` ${unit}` : ""}`;

/**
 * Network-test runs (migration 0080) from the aktrade runner: one row per suite run, upserted on
 * (project, run_id), so the runner's outbox may send it again.
 *
 * GET  ?house=&platform=&limit=: the project's latest runs.
 * POST {house, platform, run_id, suite, verdict, version?, run_ts_iso?, test_result?, checks[], metrics{},
 *       hosts{}, latency?, app_domain?, app_bytes?, total_bytes?, test_symbol?, reason?, error?, start_gate_skipped?}
 *   - a release is linked only if that version's release already exists (never created here);
 *   - alerts: every measured check with level "fail" is synced as an app warning of its own source
 *     'network_<check id>': failing -> the warning is raised (or kept), passing -> it is cleared and,
 *     being a 'warning', closes by itself (0060's app_warnings_sync). Checks that weren't measured
 *     in this run leave their warning as it is.
 */
export async function GET(req: Request) {
  const authError = checkAutomationSecret(req);
  if (authError) return authError;
  const url = new URL(req.url);
  const house = url.searchParams.get("house") ?? "";
  const platform = parsePlatform(url.searchParams.get("platform") ?? "android");
  if (!platform) return badPlatform();
  if (!house) return NextResponse.json({ error: "house is required" }, { status: 400 });
  const limit = Math.min(Math.max(Number(url.searchParams.get("limit")) || 30, 1), 200);
  const found = await resolveProject(house, platform);
  if (!found.project) return NextResponse.json({ error: found.error }, { status: found.status });
  const { data, error } = await serviceRoleClient()
    .from("network_runs")
    .select("run_id, suite, verdict, version, ran_at, test_result, checks")
    .eq("project_id", found.project.id)
    .order("ran_at", { ascending: false })
    .limit(limit);
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });
  return NextResponse.json({ project: { id: found.project.id, name: found.project.name }, runs: data ?? [] });
}

export async function POST(req: Request) {
  const authError = checkAutomationSecret(req);
  if (authError) return authError;
  const body = await req.json().catch(() => null);
  const house = String(body?.house ?? "").trim();
  const runId = String(body?.run_id ?? "").trim().slice(0, 120);
  if (!house || !runId) return NextResponse.json({ error: "house and run_id are required" }, { status: 400 });
  const platform = parsePlatform(body?.platform ?? "android");
  if (!platform) return badPlatform();
  const suite = SUITES.includes(body?.suite) ? (body.suite as string) : "market_depth";
  const verdict = VERDICTS.includes(body?.verdict) ? (body.verdict as string) : "pass";
  const found = await resolveProject(house, platform);
  if (!found.project) return NextResponse.json({ error: found.error }, { status: found.status });
  const project = found.project;
  const supabase = serviceRoleClient();

  const version = clip(body?.version, 40);
  let releaseId: string | null = null;
  if (version) {
    const { data: rel } = await supabase
      .from("releases")
      .select("id")
      .eq("project_id", project.id)
      .eq("version", version)
      .maybeSingle();
    releaseId = rel?.id ?? null;
  }
  const checks: Check[] = Array.isArray(body?.checks) ? body.checks.slice(0, 50) : [];
  const ranAt = body?.run_ts_iso && !Number.isNaN(Date.parse(body.run_ts_iso)) ? String(body.run_ts_iso) : new Date().toISOString();
  const details = {
    latency: Array.isArray(body?.latency) ? body.latency.slice(0, 20) : [],
    app_domain: clip(body?.app_domain, 200),
    app_bytes: body?.app_bytes ?? null,
    total_bytes: typeof body?.total_bytes === "number" ? body.total_bytes : null,
    test_symbol: clip(body?.test_symbol, 40),
    reason: clip(body?.reason, 1000),
    error: clip(body?.error, 1000),
    start_gate_skipped: clip(body?.start_gate_skipped, 500),
  };

  const { data: row, error } = await supabase
    .from("network_runs")
    .upsert(
      {
        project_id: project.id,
        release_id: releaseId,
        version,
        platform,
        run_id: runId,
        suite,
        verdict,
        test_result: clip(body?.test_result, 20),
        ran_at: ranAt,
        checks: checks as Json,
        metrics: (body?.metrics ?? {}) as Json,
        hosts: (body?.hosts ?? {}) as Json,
        details: details as Json,
      },
      { onConflict: "project_id,run_id" },
    )
    .select("id")
    .single();
  if (error) return NextResponse.json({ error: error.message }, { status: 500 });

  // Alerts: one warning source per check, so a passing run clears only what it measured.
  const alerts = { raised: 0, cleared: 0, errors: [] as string[] };
  for (const c of checks) {
    if (c.level !== "fail" || typeof c.id !== "string" || !/^[a-z0-9_]{1,60}$/.test(c.id)) continue;
    const unit = typeof c.unit === "string" ? c.unit : "";
    const label = clip(c.label, 120) ?? c.id;
    const items = c.ok
      ? []
      : [
          {
            fingerprint: `network:${c.id}`,
            kind: `network_${c.id}`,
            severity: "warning",
            title: `Network test: ${label}: ${fmt(c.value, unit)} (limit ${fmt(c.limit, unit)})`,
            detail:
              `${SUITE_LABEL[suite]} run ${runId}${version ? ` on version ${version}` : ""} measured ` +
              `${fmt(c.value, unit)} against a limit of ${fmt(c.limit, unit)}. It clears by itself when a later run passes.`,
            action_url: `/projects/${project.id}/automation#network`,
            data: { value: c.value ?? null, limit: c.limit ?? null, unit, suite, run_id: runId, version } as Json,
          },
        ];
    const { error: wErr } = await supabase.rpc("app_warnings_sync", {
      p_project: project.id,
      p_source: `network_${c.id}`,
      p_items: items as unknown as Json,
      p_clear: true,
    });
    if (wErr) alerts.errors.push(`${c.id}: ${wErr.message}`);
    else if (items.length) alerts.raised++;
    else alerts.cleared++;
  }
  return NextResponse.json({ id: row.id, project_id: project.id, release_id: releaseId, alerts });
}
