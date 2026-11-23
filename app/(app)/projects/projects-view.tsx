import { Suspense } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { requireProfile, getUserPlatform } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { PageHeader, EmptyState, LinkButton } from "@/components/ui";
import { canManageProjects, canAdminister } from "@/lib/permissions";
import { fmtDate } from "@/lib/format";
import NewProjectForm from "./new-project-form";
import DeleteProjectButton from "@/components/DeleteProjectButton";
import { SEPARATE_AREAS, TRADECAST, WEB_TRADECAST, areaHome, seesMain, seesTradecast, seesWebTradecast } from "@/lib/tradecast";

/**
 * The projects list. Tradecast (0064) and Web Tradecast (0077) are their own areas: /projects
 * lists the Android/iOS (and unset) projects, /tradecast and /web-tradecast list theirs, each
 * with its own "+ New project". Someone who can't see an area is sent to the one they can.
 */
const AREA = {
  tradecast: { platform: TRADECAST, name: "Tradecast", sees: seesTradecast,
    subtitle: "Tradecast's own projects, kept apart from the Android and iOS apps. Its bugs go to the Tradecast Bug Library." },
  web_tradecast: { platform: WEB_TRADECAST, name: "Web Tradecast", sees: seesWebTradecast,
    subtitle: "Web Tradecast's own projects, kept apart from the Android, iOS and Tradecast ones. Its bugs go to the Web Tradecast Bug Library." },
} as const;

export default async function ProjectsView({ area }: { area: "main" | keyof typeof AREA }) {
  const [{ level }, userPlatform] = await Promise.all([requireProfile(), getUserPlatform()]);
  const own = area === "main" ? null : AREA[area];
  if (!own && !seesMain(userPlatform)) redirect(areaHome(userPlatform));
  if (own && !own.sees(userPlatform)) redirect(areaHome(userPlatform));
  const supabase = await createClient();

  let q = supabase.from("projects").select("id, name, description, created_at").order("name");
  q = own ? q.eq("platform", own.platform) : q.or(`platform.is.null,platform.not.in.(${SEPARATE_AREAS.join(",")})`);
  const { data: projects } = await q;

  const { data: bugRows } = projects?.length
    ? await supabase
        .from("bugs")
        .select("project_id, status")
        .in("project_id", projects.map((p) => p.id))
    : { data: [] };
  const counts = new Map<string, { open: number; total: number }>();
  for (const b of bugRows ?? []) {
    const c = counts.get(b.project_id) ?? { open: 0, total: 0 };
    c.total++;
    if (!["closed", "fixed"].includes(b.status)) c.open++;
    counts.set(b.project_id, c);
  }

  const canManage = canManageProjects(level);
  const canDelete = canAdminister(level);

  return (
    <div>
      <PageHeader
        title={own ? `${own.name} projects` : "Projects"}
        subtitle={own ? own.subtitle : "One row per app being tested."}
        actions={
          canManage && area === "main" ? (
            <LinkButton href="/import/whatsapp" title="Import bugs and tasks from Grok's WhatsApp sheet">
              Import from WhatsApp
            </LinkButton>
          ) : undefined
        }
      />

      {canManage && (
        <div className="mb-4">
          <Suspense>
            <NewProjectForm platform={own?.platform} />
          </Suspense>
        </div>
      )}

      {!projects || projects.length === 0 ? (
        <EmptyState title={own ? `No ${own.name} projects yet` : "No projects yet"}>
          {canManage
            ? "Use “+ New project” above to add the first one."
            : "A QA or Admin user needs to create a project."}
        </EmptyState>
      ) : (
        <div className="sheet-wrap rounded-sm border border-grid-line">
          <table className="sheet">
            <thead>
              <tr>
                <th className="rownum">#</th>
                <th className="min-w-[10rem]">Project</th>
                <th className="hidden min-w-[16rem] sm:table-cell">Description</th>
                <th className="w-20 text-right">Open</th>
                <th className="w-20 text-right">Total</th>
                <th className="hidden w-28 sm:table-cell">Created</th>
                {canDelete && <th className="hidden w-56 sm:table-cell" />}
              </tr>
            </thead>
            <tbody>
              {projects.map((p, i) => {
                const c = counts.get(p.id) ?? { open: 0, total: 0 };
                return (
                  <tr key={p.id} className="group">
                    <td className="rownum">{i + 1}</td>
                    <td className="font-medium">
                      <Link
                        href={`/projects/${p.id}`}
                        className="text-brand-fg hover:underline"
                      >
                        {p.name}
                      </Link>
                    </td>
                    <td className="hidden text-slate-500 sm:table-cell">
                      {p.description || "—"}
                    </td>
                    <td className="text-right tabular-nums">{c.open}</td>
                    <td className="text-right tabular-nums text-slate-500">
                      {c.total}
                    </td>
                    <td className="hidden whitespace-nowrap text-xs text-slate-500 sm:table-cell">
                      {fmtDate(p.created_at)}
                    </td>
                    {canDelete && (
                      <td className="hidden text-right sm:table-cell">
                        <DeleteProjectButton
                          projectId={p.id}
                          projectName={p.name}
                        />
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
