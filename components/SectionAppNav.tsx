import Link from "next/link";
import { cx } from "@/components/ui";
import type { RoleLevel } from "@/lib/types/models";
import { SECTIONS, SECTION_ORDER, canSeeSection, type SectionKey } from "@/lib/test-sections";

/** Above an app's page in a section: back to the section's list, and the same app in the other sections. */
export default function SectionAppNav({
  section,
  projectId,
  projectName,
  level,
}: {
  section: SectionKey;
  projectId: string;
  projectName: string;
  level: RoleLevel;
}) {
  const here = SECTIONS[section];
  return (
    <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm">
      <Link href={here.path} className="text-brand-fg hover:underline">
        ← {here.label}
      </Link>
      <span className="text-slate-300">|</span>
      <span className="font-medium text-slate-700">{projectName}</span>
      <span className="flex flex-wrap gap-1">
        {SECTION_ORDER.filter((k) => canSeeSection(k, level)).map((k) => (
          <Link
            key={k}
            href={`${SECTIONS[k].path}/${projectId}`}
            className={cx(
              "rounded-full border px-2.5 py-0.5 text-xs",
              k === section ? "border-brand bg-brand/10 font-medium text-brand-fg" : "border-slate-300 text-slate-600 hover:bg-slate-50",
            )}
          >
            {SECTIONS[k].label}
          </Link>
        ))}
        <Link
          href={`/projects/${projectId}/bugs`}
          className="rounded-full border border-slate-300 px-2.5 py-0.5 text-xs text-slate-600 hover:bg-slate-50"
        >
          All bugs
        </Link>
      </span>
    </div>
  );
}
