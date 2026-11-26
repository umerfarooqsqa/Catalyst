import Link from "next/link";
import type { ReactNode } from "react";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { SECTIONS, type SectionKey } from "@/lib/test-sections";

export type SectionRow = { id: string; name: string; platform: string | null; cells: ReactNode[] };

/** A section's front page: every app, one row each, with that section's figures; a row opens the app's page. */
export default function SectionIndex({
  section,
  headers,
  rows,
  footnote,
}: {
  section: SectionKey;
  headers: string[];
  rows: SectionRow[];
  footnote?: ReactNode;
}) {
  const s = SECTIONS[section];
  return (
    <div>
      <PageHeader title={s.label} subtitle={s.blurb} />
      {rows.length === 0 ? (
        <EmptyState title="No apps to show" />
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead>
              <tr className="border-b border-grid-line bg-grid-head/60 text-xs text-slate-500">
                <th className="px-3 py-2 font-medium">App</th>
                {headers.map((h) => (
                  <th key={h} className="px-3 py-2 font-medium">
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className="border-b border-slate-100 last:border-0 hover:bg-slate-50">
                  <td className="px-3 py-2">
                    <Link href={`${s.path}/${r.id}`} className="font-medium text-brand-fg hover:underline">
                      {r.name}
                    </Link>{" "}
                    {r.platform && <Badge tone={r.platform === "ios" ? "amber" : "green"}>{r.platform === "ios" ? "iOS" : "Android"}</Badge>}
                  </td>
                  {r.cells.map((c, i) => (
                    <td key={i} className="px-3 py-2 align-middle text-slate-700">
                      {c}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
      {footnote && <p className="mt-2 text-xs text-slate-500">{footnote}</p>}
    </div>
  );
}

/** The Android/iOS apps of the main area (not Tradecast / Web Tradecast), A-Z. */
export function mainApps<T extends { platform: string | null; name: string }>(projects: T[]): T[] {
  return projects.filter((p) => p.platform === "android" || p.platform === "ios").sort((a, b) => a.name.localeCompare(b.name));
}

/** n(projectId, statuses?) over bug_section_counts() rows (0081); nothing when the function is missing. */
export function countBugs(rows: { project_id: string; status: string; n: number }[] | null) {
  return (id: string, statuses?: string[]) =>
    (rows ?? [])
      .filter((r) => r.project_id === id && (!statuses || statuses.includes(r.status)))
      .reduce((sum, r) => sum + Number(r.n), 0);
}

export const OPEN_STATUSES = ["open", "in_progress", "reopened"];
export const WAITING_STATUSES = ["fixed", "ready_for_retest"];
