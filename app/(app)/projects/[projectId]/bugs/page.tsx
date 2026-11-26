import BugBoard from "@/components/BugBoard";
import { loadBugBoard } from "@/lib/project-bugs";

export const dynamic = "force-dynamic";

/** Every bug of the project, whatever its source (lib/project-bugs.ts loads the board). */
export default async function BugsPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { board } = await loadBugBoard(projectId);
  return <BugBoard {...board} />;
}
