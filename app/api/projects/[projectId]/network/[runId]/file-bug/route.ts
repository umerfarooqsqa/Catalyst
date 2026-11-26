import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { canCreateBugs } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import type { Database } from "@/lib/types/database";

export const runtime = "nodejs";

type Severity = Database["public"]["Enums"]["bug_severity"];
const SEVERITIES: Severity[] = ["critical", "major", "minor", "trivial"];

/**
 * "File as bug" on a failed network-test check (migration 0080), from the project's Automation tab.
 *
 * POST {check: <check id>, title, description, severity}
 * - Session auth, QA/admin (canCreateBugs). The run is read and the bug inserted with the person's own
 *   session, so RLS applies.
 * - automation_key "network:<run_id>:<check id>": a second click (or two people at once) finds the same bug.
 * - The bug goes under the run's release (if that version's release exists). Its area is left for QA:
 *   a network problem can be the app's or the server's.
 */
export async function POST(req: Request, { params }: { params: Promise<{ projectId: string; runId: string }> }) {
  const { userId, level } = await requireProfile();
  if (!canCreateBugs(level)) return NextResponse.json({ error: "Only QA or an admin can file bugs" }, { status: 403 });
  const { projectId, runId } = await params;
  const body = await req.json().catch(() => null);
  const checkId = String(body?.check ?? "");
  const title = String(body?.title ?? "").trim().slice(0, 300);
  const severity = (SEVERITIES.includes(body?.severity) ? body.severity : "major") as Severity;
  if (!/^[a-z0-9_]{1,60}$/.test(checkId)) return NextResponse.json({ error: "check is required" }, { status: 400 });
  if (!title) return NextResponse.json({ error: "The bug needs a title" }, { status: 400 });

  const supabase = await createClient();
  const { data: run, error: rErr } = await supabase
    .from("network_runs")
    .select("id, run_id, release_id, checks")
    .eq("id", runId)
    .eq("project_id", projectId)
    .maybeSingle();
  if (rErr) return NextResponse.json({ error: rErr.message }, { status: 500 });
  if (!run) return NextResponse.json({ error: "No such network run" }, { status: 404 });
  const checks = (Array.isArray(run.checks) ? run.checks : []) as { id?: string; ok?: boolean }[];
  if (!checks.some((c) => c.id === checkId && c.ok === false)) {
    return NextResponse.json({ error: "That check didn't fail in this run" }, { status: 400 });
  }

  const key = `network:${run.run_id}:${checkId}`;
  const { data: existing } = await supabase
    .from("bugs")
    .select("id")
    .eq("project_id", projectId)
    .eq("automation_key", key)
    .maybeSingle();
  if (existing) return NextResponse.json({ bug_id: existing.id, created: false });
  const { data: bug, error: bErr } = await supabase
    .from("bugs")
    .insert({
      project_id: projectId,
      title,
      description: String(body?.description ?? "").slice(0, 8000) || null,
      severity,
      release_id: run.release_id,
      source: "automation",
      automation_key: key,
      created_by: userId,
    })
    .select("id")
    .single();
  if (bErr) return NextResponse.json({ error: bErr.message }, { status: bErr.code === "23505" ? 409 : 500 });
  return NextResponse.json({ bug_id: bug.id, created: true });
}
