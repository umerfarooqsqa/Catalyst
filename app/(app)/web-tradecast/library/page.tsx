import { redirect } from "next/navigation";
import { requireProfile, getProjects, getUserPlatform } from "@/lib/auth";
import { getCategories } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import MasterLibrary from "@/components/MasterLibrary";
import { TRADECAST, WEB_TRADECAST, isWebTradecast, seesWebTradecast } from "@/lib/tradecast";

export const dynamic = "force-dynamic";

/**
 * Web Tradecast's own Bug Library (0078), built like Tradecast's (0064): one list of Web
 * Tradecast entries, copied only into Web Tradecast projects. Anyone who can't see Web Tradecast
 * is sent to their own area (RLS would show them nothing anyway).
 */
export default async function WebTradecastLibraryPage() {
  const [{ userId, level }, userPlatform] = await Promise.all([requireProfile(), getUserPlatform()]);
  if (!seesWebTradecast(userPlatform)) redirect(userPlatform === TRADECAST ? "/tradecast/library" : "/master-library");
  const supabase = await createClient();

  const [{ data: master }, categories, projects] = await Promise.all([
    supabase
      .from("base_page")
      .select("*")
      .eq("source_type", "master_bug")
      .eq("platform", WEB_TRADECAST)
      .is("collection", null) // Java to Flutter entries (0071) are listed on /master-library
      .order("times_reused", { ascending: false })
      .limit(100),
    getCategories(),
    getProjects(),
  ]);

  return (
    <MasterLibrary
      area="web_tradecast"
      initial={master ?? []}
      categories={categories}
      projects={projects.filter(isWebTradecast)}
      role={level}
      userId={userId}
      whatsappWaiting={null}
    />
  );
}
