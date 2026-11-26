import { requireProfile, getProjects } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import SectionIndex, { countBugs, mainApps, OPEN_STATUSES, WAITING_STATUSES } from "@/components/SectionIndex";
import { BUG_SOURCES } from "@/lib/test-sections";

export const dynamic = "force-dynamic";

/** Manual Testing: every app with its hand-logged (and WhatsApp-imported) bugs. */
export default async function ManualTestingPage() {
  await requireProfile();
  const supabase = await createClient();
  const [projects, { data: counts }] = await Promise.all([
    getProjects(),
    supabase.rpc("bug_section_counts", { p_sources: BUG_SOURCES.manual }),
  ]);
  const n = countBugs(counts);
  const rows = mainApps(projects).map((p) => ({
    id: p.id,
    name: p.name,
    platform: p.platform,
    cells: [n(p.id, OPEN_STATUSES), n(p.id, WAITING_STATUSES), n(p.id)],
  }));
  return (
    <SectionIndex
      section="manual"
      headers={["Open", "Fixed, waiting for retest", "All manual bugs"]}
      rows={rows}
      footnote="Manual bugs are the ones QA logged in catalyst plus those imported from the client WhatsApp groups. Each app's Bugs page still lists every bug."
    />
  );
}
