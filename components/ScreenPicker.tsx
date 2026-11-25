"use client";

import { useState } from "react";
import { cx } from "@/components/ui";
import type { ScreenOption } from "@/lib/bug-screen";

/**
 * The screen a bug happens on (migration 0079): a select with "Not set", the suggestion from
 * the bug's text as a "Use it" chip (never picked by itself), and "+ New screen" for QA.
 */
export default function ScreenPicker({
  screens,
  value,
  onChange,
  onCreate,
  suggestion,
  hint,
  disabled = false,
  className,
}: {
  screens: ScreenOption[];
  value: string | null;
  onChange: (id: string | null) => void;
  /** Adds a screen to the project and returns it; absent = the person can't add screens. */
  onCreate?: (name: string) => Promise<ScreenOption | null>;
  suggestion?: { screen: ScreenOption; matched: string[] } | null;
  /** A screen name that matched no screen (phone capture, automation): offered as the new name. */
  hint?: string | null;
  disabled?: boolean;
  className?: string;
}) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);

  async function add() {
    if (!onCreate || !name.trim()) return;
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
      <div className={cx("flex flex-wrap items-center gap-1.5", className)}>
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
          placeholder="Screen name, e.g. Symbol detail - Market Depth"
          maxLength={120}
          className="min-w-0 flex-1 rounded-md border border-slate-300 px-2 py-1.5 text-sm"
        />
        <button type="button" onClick={add} disabled={busy || !name.trim()} className="rounded-md bg-brand px-2.5 py-1.5 text-xs font-medium text-white disabled:opacity-50">
          {busy ? "Adding…" : "Add"}
        </button>
        <button type="button" onClick={() => setAdding(false)} className="text-xs text-slate-500 hover:underline">
          Cancel
        </button>
      </div>
    );
  }

  const showSuggestion = suggestion && suggestion.screen.id !== value;
  return (
    <div className={className}>
      <select
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value === "__new") {
            setName(hint ?? "");
            setAdding(true);
            return;
          }
          onChange(e.target.value || null);
        }}
        className={cx("w-full rounded-md border border-slate-300 px-3 py-2 text-sm", !value && "text-slate-500")}
      >
        <option value="">Not set</option>
        {screens.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
        {onCreate && <option value="__new">+ New screen…</option>}
      </select>
      {(showSuggestion || (hint && !value)) && !disabled && (
        <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-500">
          {showSuggestion && (
            <span>
              Suggested: <b className="text-slate-700">{suggestion!.screen.name}</b>
              {suggestion!.matched.length ? ` (matched ${suggestion!.matched.slice(0, 3).join(", ")})` : ""}{" "}
              <button type="button" onClick={() => onChange(suggestion!.screen.id)} className="font-medium text-brand hover:underline">
                Use it
              </button>
            </span>
          )}
          {hint && !value && (
            <span>
              Captured on <b className="text-slate-700">{hint}</b>
              {onCreate ? (
                <>
                  {" "}
                  <button
                    type="button"
                    onClick={() => {
                      setName(hint);
                      setAdding(true);
                    }}
                    className="font-medium text-brand hover:underline"
                  >
                    Add as a screen
                  </button>
                </>
              ) : null}
            </span>
          )}
        </p>
      )}
    </div>
  );
}
