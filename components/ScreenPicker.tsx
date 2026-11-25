"use client";

import { useState } from "react";
import { cx } from "@/components/ui";
import type { ScreenOption } from "@/lib/bug-screen";

/**
 * The screen a bug happens on (migration 0079): a plain dropdown of the project's screens, plus
 * "Not set". With `onCreate` (QA/admin) its last option, "+ Add new screen…", turns it into a
 * name box; the new screen is added to the project and picked at once.
 */
export default function ScreenPicker({
  screens,
  value,
  onChange,
  onCreate,
  disabled = false,
  className,
}: {
  screens: ScreenOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Adds a screen to the project and returns it (or null, having shown why it failed). */
  onCreate?: (name: string) => Promise<ScreenOption | null>;
  disabled?: boolean;
  className?: string;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!onCreate || !name.trim() || busy) return;
    setBusy(true);
    const s = await onCreate(name.trim());
    setBusy(false);
    if (s) {
      onChange(s.id);
      setAdding(false);
      setName("");
    }
  }

  if (adding) {
    return (
      <div className={cx("flex w-full items-center gap-1.5", className)}>
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              add();
            }
            if (e.key === "Escape") setAdding(false);
          }}
          maxLength={120}
          placeholder="New screen's name, e.g. Market Depth"
          className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-2 text-sm"
        />
        <button
          type="button"
          onClick={add}
          disabled={busy || !name.trim()}
          className="shrink-0 rounded-md bg-brand px-3 py-2 text-sm font-medium text-white disabled:opacity-50"
        >
          {busy ? "Adding…" : "Add"}
        </button>
        <button type="button" onClick={() => setAdding(false)} className="shrink-0 text-sm text-slate-500 hover:underline">
          Cancel
        </button>
      </div>
    );
  }

  return (
    <select
      value={value ?? ""}
      disabled={disabled}
      onChange={(e) => {
        if (e.target.value === "__new") {
          setAdding(true);
          return;
        }
        onChange(e.target.value || null);
      }}
      className={cx("w-full rounded-md border border-slate-300 px-3 py-2 text-sm", !value && "text-slate-500", className)}
    >
      <option value="">{screens.length || onCreate ? "Not set" : "Not set (no screens yet: add them on the Screens tab)"}</option>
      {screens.map((s) => (
        <option key={s.id} value={s.id}>
          {s.name}
        </option>
      ))}
      {onCreate && <option value="__new">+ Add new screen…</option>}
    </select>
  );
}
