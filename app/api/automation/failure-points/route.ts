import { NextResponse } from "next/server";
import { checkAutomationSecret } from "@/lib/automation-release";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { FP_CATALOG, fileFailurePointBug, findKineticProject } from "@/lib/failure-points-server";

export const runtime = "nodejs";

/**
 * The QA Console's bug-portal adapter (qa-console/lib/bugportal.mjs, 2026-12-02).
 *
 * GET  -> {as_of, entries, project}: confirms the secret and that the Kinetic MainServer project exists.
 * POST {fp_id, version?, house?, host?, notes?, output?, filed_by?}
 *   -> {id, url, created}. Same filing as the Failure points page (lib/failure-points-server.ts):
 *   the text comes from the bundled catalog, everything sent is redacted, and the same
 *   fp:<id>|<version>|<house> key finds a bug already filed from the page.
 * Auth: header x-automation-secret (AUTOMATION_INGEST_SECRET), service role, no created_by.
 */
export async function GET(req: Request) {
  const denied = checkAutomationSecret(req);
  if (denied) return denied;
  const project = await findKineticProject(serviceRoleClient());
  return NextResponse.json({ as_of: FP_CATALOG.asOf, entries: FP_CATALOG.entries.length, project });
}

export async function POST(req: Request) {
  const denied = checkAutomationSecret(req);
  if (denied) return denied;
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") return NextResponse.json({ error: "Send JSON" }, { status: 400 });
  const str = (v: unknown, n: number) => (v == null ? undefined : String(v).slice(0, n));
  const filedBy = str(b.filed_by, 80);
  const notes = [filedBy && `Filed from the QA Console by ${filedBy}.`, str(b.notes, 4000)].filter(Boolean).join("\n");
  const r = await fileFailurePointBug(
    serviceRoleClient(),
    {
      fpId: String(b.fp_id ?? ""),
      version: str(b.version, 40),
      house: str(b.house, 80),
      host: str(b.host, 80),
      action: str(b.action, 20),
      time: str(b.time, 40),
      notes: notes || "Filed from the QA Console.",
      output: str(b.output, 20000),
    },
    null,
  );
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  const base = new URL(req.url).origin;
  return NextResponse.json({ id: r.bug_id, url: `${base}/bugs/${r.bug_id}`, created: r.created });
}
