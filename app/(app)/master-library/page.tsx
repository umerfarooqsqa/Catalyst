import { redirect } from "next/navigation";
import { requireProfile, getProjects, getUserPlatform } from "@/lib/auth";
import { getCategories } from "@/lib/data";
import { createClient } from "@/lib/supabase/server";
import MasterLibrary from "@/components/MasterLibrary";
import { areaHome, isTradecast, isWebTradecast, seesMain, seesTradecast, seesWebTradecast, TRADECAST, WEB_TRADECAST } from "@/lib/tradecast";
import { isManager } from "@/lib/permissions";

export const dynamic = "force-dynamic";

export default async function MasterLibraryPage() {
  const { userId, level } = await requireProfile();
  // Tradecast has its own library (0064); its team is sent there
  const userPlatform = await getUserPlatform();
  // Tradecast (0064) and Web Tradecast (0078) have their own libraries; their teams are sent there
  if (!seesMain(userPlatform))
    redirect(userPlatform === TRADECAST ? "/tradecast/library" : userPlatform === WEB_TRADECAST ? "/web-tradecast/library" : areaHome(userPlatform));
  // Admins, QA and cross-platform categories also get a Tradecast tab here (2026-11-12, decided
  // with the user); Android/iOS developers don't (RLS would show them no entries anyway).
  const showTradecast = seesTradecast(userPlatform);
  // and a Web Tradecast tab (0078), the same way
  const showWebTradecast = seesWebTradecast(userPlatform);
  const supabase = await createClient();

  const [{ data: master }, categories, projects, waiting] = await Promise.all([
    supabase
      .from("base_page")
      .select("*")
      .eq("source_type", "master_bug")
      .eq("platform", "android") // default tab; the client switches lists
      .is("collection", null) // Java to Flutter entries (0071) have their own tab
      .order("times_reused", { ascending: false })
      .limit(100),
    getCategories(),
    getProjects(),
    // Grok's WhatsApp messages still waiting for a house (QA/admin; migration 0047)
    isManager(level) ? supabase.rpc("whatsapp_inbox_waiting") : null,
  ]);

  return (
    <MasterLibrary
      initial={master ?? []}
      categories={categories}
      projects={projects.filter((p) => (showWebTradecast || !isWebTradecast(p)) && (showTradecast || !isTradecast(p)))}
      showTradecast={showTradecast}
      showWebTradecast={showWebTradecast}
      role={level}
      userId={userId}
      whatsappWaiting={waiting && !waiting.error ? (waiting.data ?? []).length : null}
    />
  );
}
