import BugBoard from "@/components/BugBoard";
import { requireProfile } from "@/lib/auth";
import SectionAppNav from "@/components/SectionAppNav";
import { loadBugBoard } from "@/lib/project-bugs";
import { BUG_SOURCES } from "@/lib/test-sections";

export const dynamic = "force-dynamic";

/** One app's manual bugs: logged by QA, or imported from WhatsApp. New bugs logged here are manual. */
export default async function ManualTestingAppPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const [{ project, board }, { level, profile }] = await Promise.all([
    loadBugBoard(projectId, { sources: BUG_SOURCES.manual }),
    requireProfile(),
  ]);
  return (
    <div>
      <SectionAppNav section="manual" projectId={projectId} projectName={project.name} viewer={{ level, skills: profile.skills }} />
      <BugBoard
        {...board}
        scope={{ title: "Manual testing bugs", note: "Logged by QA in catalyst or imported from the client WhatsApp groups." }}
      />
    </div>
  );
}
