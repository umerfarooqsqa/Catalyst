"use client";

import { cx } from "@/components/ui";
import type { ScreenOption } from "@/lib/bug-screen";

/**
 * The screen a bug happens on (migration 0079): a plain dropdown of the project's screens, plus
 * "Not set". Screens are added on the project's Screens tab.
 */
export default function ScreenPicker({
  screens,
  value,
  onChange,
  disabled = false,
  className,
}: {
  screens: ScreenOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <select
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => onChange(e.target.value || null)}
      className={cx("w-full rounded-md border border-slate-300 px-3 py-2 text-sm", !value && "text-slate-500", className)}
    >
      <option value="">{screens.length ? "Not set" : "Not set (no screens yet: add them on the Screens tab)"}</option>
      {screens.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
    </select>
  );
}
