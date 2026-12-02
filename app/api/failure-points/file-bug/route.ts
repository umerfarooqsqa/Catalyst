import { NextResponse } from "next/server";
import { requireProfile } from "@/lib/auth";
import { canCreateBugs } from "@/lib/permissions";
import { createClient } from "@/lib/supabase/server";
import { fileFailurePointBug } from "@/lib/failure-points-server";

export const runtime = "nodejs";

/**
 * "File as bug" on the Failure points page (2026-12-02).
 *
 * POST {fp_id, version?, house?, host?, action?, time?, notes?, output?}
 * - Session auth, QA/admin (canCreateBugs); written with the person's own session, so RLS applies.
 * - The bug text is rendered on the server from the bundled catalog (lib/failure-points-server.ts);
 *   everything the browser sends is redacted.
 * - Filed in the Kinetic MainServer project with automation_key fp:<id>|<version>|<house>.
 */
export async function POST(req: Request) {
  const { userId, level } = await requireProfile();
  if (!canCreateBugs(level)) return NextResponse.json({ error: "Only QA or an admin can file bugs" }, { status: 403 });
  const b = await req.json().catch(() => null);
  if (!b || typeof b !== "object") return NextResponse.json({ error: "Send JSON" }, { status: 400 });
  const str = (v: unknown, n: number) => (v == null ? undefined : String(v).slice(0, n));
  const supabase = await createClient();
  const r = await fileFailurePointBug(
    supabase,
    {
      fpId: String(b.fp_id ?? ""),
      version: str(b.version, 40),
      house: str(b.house, 80),
      host: str(b.host, 80),
      action: str(b.action, 20),
      time: str(b.time, 40),
      notes: str(b.notes, 4000),
      output: str(b.output, 20000),
    },
    userId,
  );
  if (!r.ok) return NextResponse.json({ error: r.error }, { status: r.status });
  return NextResponse.json({ bug_id: r.bug_id, created: r.created, project_id: r.project_id, url_path: `/bugs/${r.bug_id}` });
}
