import { redirect } from "next/navigation";
import AppWarningsSection from "@/components/AppWarningsSection";
import BugBoard from "@/components/BugBoard";
import SectionAppNav from "@/components/SectionAppNav";
import VitalsTrend from "@/components/VitalsTrend";
import { Card } from "@/components/ui";
import { requireProfile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { loadBugBoard } from "@/lib/project-bugs";
import { loadWarningCards } from "@/lib/app-warning-cards";
import { CRASH_SOURCES, canSeeSection } from "@/lib/test-sections";
import { crashBugIds, rateHistory, rateLimits, trendSeries } from "@/lib/crash-data";

export const dynamic = "force-dynamic";

/**
 * One app's crashes, Firebase Crashlytics and Google Play together: the crash / ANR rate trend,
 * every open crash card (as in My Queue), and the bugs those cards were filed as.
 */
export default async function CrashlyticsAppPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  const { userId, level, profile } = await requireProfile();
  const viewer = { level, skills: profile.skills };
  if (!canSeeSection("crashlytics", viewer)) redirect(`/manual-testing/${projectId}`);
  const supabase = await createClient();
  const [filed, cards, history, limits] = await Promise.all([
    crashBugIds(supabase, projectId),
    loadWarningCards(supabase, { userId, projectId, sources: CRASH_SOURCES }),
    rateHistory(supabase, [projectId], 30),
    rateLimits(supabase),
  ]);
  const { project, board } = await loadBugBoard(projectId, { ids: [...new Set(filed.map((f) => f.bug_id))] });
  const android = board.projectPlatform === "android";

  return (
    <div>
      <SectionAppNav section="crashlytics" projectId={projectId} projectName={project.name} viewer={viewer} />

      <Card className="mb-4 p-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Google Play crash and ANR rates, last 30 days</h2>
        {android ? (
          <VitalsTrend
            series={trendSeries(history, limits)}
            note="Google Play's user-perceived rates (28-day, user-weighted), as read by catalyst's app monitor. Days appear after its next vitals check."
          />
        ) : (
          <p className="text-sm text-slate-500">Google Play vitals are Android only. This app&apos;s crashes come from Firebase Crashlytics, below.</p>
        )}
      </Card>

      <div className="mb-4">
        <h2 className="mb-2 text-sm font-semibold text-slate-800">Open crash cards (Firebase Crashlytics and Google Play)</h2>
        {cards.items.length ? (
          <AppWarningsSection items={cards.items} apps={cards.apps} userId={userId} emailPrefs={cards.emailPrefs} />
        ) : (
          <Card className="p-4 text-sm text-slate-500">No open crash cards for this app.</Card>
        )}
      </div>

      <BugBoard
        {...board}
        scope={{
          title: "Crash bugs",
          note: "The bugs catalyst's app monitor filed for this app's critical Crashlytics and vitals cards.",
          allowNew: false,
        }}
      />
    </div>
  );
}
