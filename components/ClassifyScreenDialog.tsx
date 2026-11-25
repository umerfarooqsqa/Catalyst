"use client";

import { useMemo, useState } from "react";
import { createClient } from "@/lib/supabase/client";
import { Badge, Button, cx } from "@/components/ui";
import { SEVERITY_LABELS } from "@/lib/severity";
import { titleCase } from "@/lib/format";
import { nameKey, suggestScreen, type ScreenOption } from "@/lib/bug-screen";
import { createScreen } from "@/lib/screens-client";
import type { BugWithJoins } from "@/lib/types/models";

/** A choice in the list: an existing screen, a new screen from the bug's captured name, or nothing. */
type Pick = { kind: "screen"; id: string } | { kind: "new"; name: string } | null;

/**
 * Classify the bugs that have no screen (migration 0079): each comes with the screen suggested
 * by its text pre-picked, or, when the phone capture or automation named a screen that isn't in
 * the list, "+ new screen <name>". QA adjusts and saves them in one go. Like ClassifyAreaDialog.
 */
export default function ClassifyScreenDialog({
  projectId,
  userId,
  bugs,
  screens,
  onClose,
  onDone,
}: {
  projectId: string;
  userId: string;
  bugs: BugWithJoins[];
  screens: ScreenOption[];
  onClose: () => void;
  onDone: (saved: number, created: number) => void;
}) {
  const [showClosed, setShowClosed] = useState(false);
  const list = useMemo(() => {
    const rows = showClosed ? bugs : bugs.filter((b) => b.status !== "closed");
    return [...rows].sort((a, b) => Number(a.status === "closed") - Number(b.status === "closed"));
  }, [bugs, showClosed]);
  const suggestions = useMemo(
    () =>
      new Map(
        bugs.map((b) => [b.id, suggestScreen(`${b.title} ${b.description ?? ""} ${b.steps_to_reproduce ?? ""}`, screens)]),
      ),
    [bugs, screens],
  );
  const initial = (b: BugWithJoins): Pick => {
    const s = suggestions.get(b.id);
    if (s) return { kind: "screen", id: s.screen.id };
    if (b.screen_hint) {
      const same = screens.find((x) => x.name_key === nameKey(b.screen_hint!));
      return same ? { kind: "screen", id: same.id } : { kind: "new", name: b.screen_hint };
    }
    return null;
  };
  const [picked, setPicked] = useState<Map<string, Pick>>(() => new Map(bugs.map((b) => [b.id, initial(b)])));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const chosen = list.filter((b) => picked.get(b.id)).length;
  const set = (id: string, p: Pick) => setPicked((m) => new Map(m).set(id, p));

  async function save() {
    setBusy(true);
    setErr(null);
    const supabase = createClient();
    const made = new Map<string, string>(); // new screen name key -> id
    let saved = 0;
    for (const b of list) {
      const p = picked.get(b.id);
      if (!p) continue;
      let screenId: string;
      if (p.kind === "new") {
        const key = nameKey(p.name);
        if (!made.has(key)) {
          const { screen, error } = await createScreen(supabase, projectId, p.name, { source: "capture", created_by: userId });
          if (!screen) {
            setBusy(false);
            setErr(`${p.name}: ${error}`);
            if (saved) onDone(saved, made.size);
            return;
          }
          made.set(key, screen.id);
        }
        screenId = made.get(key)!;
      } else {
        screenId = p.id;
      }
      const { error } = await supabase.from("bugs").update({ screen_id: screenId }).eq("id", b.id);
      if (error) {
        setBusy(false);
        setErr(`${b.title}: ${error.message}`);
        if (saved) onDone(saved, made.size);
        return;
      }
      saved++;
    }
    setBusy(false);
    onDone(saved, made.size);
  }

  const closedCount = bugs.filter((b) => b.status === "closed").length;
  return (
    <div
      className="fixed inset-0 z-40 flex items-stretch justify-center overflow-y-auto bg-slate-900/40 sm:items-start sm:p-8"
      onClick={onClose}
    >
      <div
        className="flex min-h-full w-full max-w-3xl flex-col bg-white shadow-xl sm:min-h-0 sm:rounded-sm sm:border sm:border-grid-line"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-grid-line bg-white px-4 py-3 sm:px-5">
          <h2 className="font-semibold text-slate-800">Classify bugs by screen</h2>
          <button onClick={onClose} className="text-slate-400 hover:text-slate-600">
            ✕
          </button>
        </div>
        <div className="flex-1 space-y-3 overflow-y-auto p-4 sm:max-h-[70vh] sm:p-5">
          <p className="text-sm text-slate-600">
            {list.length} bug{list.length === 1 ? " has" : "s have"} no screen yet. The screen suggested by each bug&apos;s
            text is already picked, and a screen the phone or automation named that isn&apos;t in the list yet is offered as a
            new screen. Change any that are wrong; bugs left on &quot;Leave unclassified&quot; stay Not set.
            {screens.length === 0 && " This project has no screens yet: add them on the Screens tab, or pick a captured name to add it."}
          </p>
          {closedCount > 0 && (
            <label className="flex items-center gap-1.5 text-xs text-slate-600">
              <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
              Include closed bugs ({closedCount})
            </label>
          )}
          <ul className="divide-y divide-grid-line rounded-md border border-grid-line">
            {list.map((b) => {
              const s = suggestions.get(b.id);
              const cur = picked.get(b.id) ?? null;
              const value = !cur ? "" : cur.kind === "screen" ? cur.id : "__new";
              return (
                <li key={b.id} className="flex flex-wrap items-start gap-2 px-3 py-2 text-sm sm:flex-nowrap">
                  <span className="min-w-0 flex-1">
                    <span className="font-medium text-slate-800">{b.title}</span>
                    <span className="ml-2 inline-flex gap-1 align-middle">
                      <Badge tone={b.severity === "critical" ? "red" : b.severity === "major" ? "amber" : "slate"}>
                        {SEVERITY_LABELS[b.severity]}
                      </Badge>
                      <Badge tone="blue">{titleCase(b.status)}</Badge>
                    </span>
                    <span className="mt-0.5 block text-xs text-slate-400">
                      {s
                        ? `suggested ${s.screen.name}: ${s.matched.slice(0, 4).join(", ")}`
                        : b.screen_hint
                          ? `captured on ${b.screen_hint}`
                          : "no suggestion"}
                    </span>
                  </span>
                  <select
                    value={value}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (!v) set(b.id, null);
                      else if (v === "__new") set(b.id, { kind: "new", name: b.screen_hint ?? "" });
                      else set(b.id, { kind: "screen", id: v });
                    }}
                    aria-label={`Screen for ${b.title}`}
                    className={cx(
                      "w-full shrink-0 rounded-md border px-2 py-1 text-xs sm:w-56",
                      cur ? "border-brand bg-brand/5 text-slate-800" : "border-slate-300 text-slate-500",
                    )}
                  >
                    <option value="">Leave unclassified</option>
                    {screens.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                    {b.screen_hint && !screens.some((x) => x.name_key === nameKey(b.screen_hint!)) && (
                      <option value="__new">+ New screen &quot;{b.screen_hint}&quot;</option>
                    )}
                  </select>
                </li>
              );
            })}
          </ul>
          {err && <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
        </div>
        <div className="flex items-center justify-end gap-2 border-t border-grid-line px-4 py-3 sm:px-5">
          <Button variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button onClick={save} disabled={busy || chosen === 0}>
            {busy ? "Saving…" : `Save ${chosen} bug${chosen === 1 ? "" : "s"}`}
          </Button>
        </div>
      </div>
    </div>
  );
}
