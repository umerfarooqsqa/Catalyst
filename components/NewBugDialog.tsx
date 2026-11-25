"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { attachBugContext, captureBugContext, pathAsSteps } from "@/lib/bug-context";
import ScreenPicker from "@/components/ScreenPicker";
import { SCREEN_SELECT, sortScreens, suggestScreen, type ScreenOption } from "@/lib/bug-screen";
import { applyCapture, createScreen } from "@/lib/screens-client";
import { usePhoneHelper } from "@/lib/phone-helper-available";
import { Button, Badge, cx } from "@/components/ui";
import DueInput from "@/components/DueInput";
import AssigneeOptions from "@/components/AssigneeOptions";
import { suggestSeverity, SEVERITY_LABELS } from "@/lib/severity";
import { categoryOf, isArea, suggestArea } from "@/lib/bug-area";
import { useRoleCategories } from "@/components/RoleCategories";
import type { BugArea } from "@/lib/bug-area";
import type {
  ReleaseOption,
  BasePageEntry,
  BugCategory,
  MemberOption,
  Requirement,
  Severity,
} from "@/lib/types/models";
import { SEVERITIES, PRIORITIES } from "@/lib/types/models";

type Props = {
  projectId: string;
  categories: BugCategory[];
  requirements: Pick<Requirement, "id" | "title">[];
  /** App versions (releases) the bug can be filed under; defaults to `currentVersion`. */
  releases?: ReleaseOption[];
  currentVersion?: string | null;
  members: MemberOption[];
  userId: string;
  open: boolean;
  onClose: () => void;
  /** Optional library entry to seed the form (from the "copy" flow). */
  seed?: BasePageEntry | null;
};

/**
 * Which Bug Library entries to suggest for a project of this platform: its own list plus
 * unassigned ones (old Android/iOS entries nobody classified). A Tradecast project (0064) gets
 * the Tradecast list only, a Web Tradecast project (0078) the Web Tradecast list only; a project
 * with no platform gets every list.
 */
function libraryFilter(platform: string | null): string {
  if (platform === "tradecast" || platform === "web_tradecast") return `platform.eq.${platform}`;
  return platform ? `platform.eq.${platform},platform.is.null` : "platform.not.is.null,platform.is.null";
}

export default function NewBugDialog({
  projectId,
  categories,
  requirements,
  releases = [],
  currentVersion = null,
  members,
  userId,
  open,
  onClose,
  seed,
}: Props) {
  const router = useRouter();
  const defaultRelease = releases.find((r) => r.version === currentVersion)?.id ?? releases[0]?.id ?? "";
  const [releaseId, setReleaseId] = useState(defaultRelease);
  useEffect(() => {
    if (open) setReleaseId(defaultRelease);
  }, [open, defaultRelease]);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [steps, setSteps] = useState("");
  const [severity, setSeverity] = useState<Severity>("minor");
  const [severityTouched, setSeverityTouched] = useState(false);
  const [priority, setPriority] = useState("medium");
  // Role category (migration 0043): required, suggested from the text until QA picks.
  const roleCats = useRoleCategories();
  const [area, setArea] = useState<BugArea | null>(null);
  const [areaTouched, setAreaTouched] = useState(false);
  const [categoryId, setCategoryId] = useState("");
  const [requirementId, setRequirementId] = useState("");
  const [assigneeId, setAssigneeId] = useState("");
  const [dueIso, setDueIso] = useState<string | null>(null);
  const [dueErr, setDueErr] = useState<string | null>(null);
  const [basePageId, setBasePageId] = useState<string | null>(null);
  // The screen it happens on (migration 0079): optional, suggested from the text, never auto-picked.
  const [screens, setScreens] = useState<ScreenOption[]>([]);
  const [screenId, setScreenId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [dupes, setDupes] = useState<BasePageEntry[]>([]);
  // Suggestions come from this project's platform list (plus unassigned
  // entries, so nothing unclassified is hidden). null = project isn't split.
  const [platform, setPlatform] = useState<string | null>(null);
  // The project's app (house): with one, the bug's screen on the test phone can be attached + learned.
  const [house, setHouse] = useState<string | null>(null);
  const [withContext, setWithContext] = useState(true);
  const phoneHelper = usePhoneHelper(); // only on the PC that runs the aktrade Control Center
  const titleRef = useRef<HTMLInputElement>(null);

  // seed from a library entry (reuse) — copies fields, keeps a
  // historical pointer via base_page_id. No live link.
  useEffect(() => {
    if (!open) return;
    if (seed) {
      setTitle(seed.title);
      setDescription(seed.description ?? "");
      setSteps(seed.steps_to_reproduce ?? "");
      setSeverity(seed.severity);
      setSeverityTouched(true);
      if (isArea(roleCats, seed.area)) {
        setArea(seed.area);
        setAreaTouched(true);
      }
      setCategoryId(seed.category_id ?? "");
      setBasePageId(seed.id);
    }
    setTimeout(() => titleRef.current?.focus(), 50);
  }, [open, seed]);

  useEffect(() => {
    if (!open) return;
    createClient()
      .from("projects")
      .select("platform, house_slug, house_group")
      .eq("id", projectId)
      .maybeSingle()
      .then(({ data }) => {
        setPlatform(data?.platform ?? null);
        setHouse(data?.house_slug ?? data?.house_group ?? null);
      });
    createClient()
      .from("screens")
      .select(SCREEN_SELECT)
      .eq("project_id", projectId)
      .then(({ data }) => setScreens(sortScreens((data ?? []) as ScreenOption[])));
  }, [open, projectId]);

  // Live duplicate suggestion against the master library (trigram indexed).
  useEffect(() => {
    if (!open) return;
    const q = title.trim();
    if (q.length < 3) {
      setDupes([]);
      return;
    }
    const t = setTimeout(async () => {
      const supabase = createClient();
      const { data: whole } = await supabase
        .from("base_page")
        .select("*")
        .eq("source_type", "master_bug")
        .or(libraryFilter(platform))
        .ilike("title", `%${q}%`)
        .limit(5);

      // Broaden with a per-significant-word OR (trigram index backs the
      // title ilike) so "app crashes on session timeout" still surfaces
      // "Session dropped…" and "App crashes on opening…".
      const words = [
        ...new Set(
          q
            .toLowerCase()
            .split(/[^a-z0-9]+/)
            .filter((w) => w.length >= 4),
        ),
      ].slice(0, 6);
      let byWord: BasePageEntry[] = [];
      if (words.length) {
        const { data } = await supabase
          .from("base_page")
          .select("*")
          .eq("source_type", "master_bug")
          .or(libraryFilter(platform))
          .or(words.map((w) => `title.ilike.%${w}%`).join(","))
          .limit(8);
        byWord = data ?? [];
      }
      const merged = [...(whole ?? [])];
      const seen = new Set(merged.map((m) => m.id));
      for (const m of byWord) if (!seen.has(m.id)) merged.push(m);
      setDupes(merged.slice(0, 5));
    }, 250);
    return () => clearTimeout(t);
  }, [title, open, platform]);

  // Auto-severity suggestion (keyword hints). Never forces — only fills
  // until the user changes it themselves.
  const autoSev = useMemo(
    () => suggestSeverity(`${title} ${description}`, categories),
    [title, description, categories],
  );
  useEffect(() => {
    if (!severityTouched && autoSev) setSeverity(autoSev.severity);
  }, [autoSev, severityTouched]);

  // Same for the area: the text plus the chosen category's usual area.
  const autoArea = useMemo(
    () => suggestArea(`${title} ${description} ${steps}`, roleCats, categories, categoryId),
    [title, description, steps, roleCats, categories, categoryId],
  );
  useEffect(() => {
    if (!areaTouched) setArea(autoArea?.area ?? null);
  }, [autoArea, areaTouched]);

  const autoScreen = useMemo(
    () => suggestScreen(`${title} ${description} ${steps}`, screens),
    [title, description, steps, screens],
  );
  async function addScreen(name: string) {
    const { screen, error: e } = await createScreen(createClient(), projectId, name, { created_by: userId });
    if (e) setError(e);
    if (screen) setScreens((list) => (list.some((x) => x.id === screen.id) ? list : sortScreens([...list, screen])));
    return screen;
  }

  function applyCategoryTemplate(id: string) {
    setCategoryId(id);
    const cat = categories.find((c) => c.id === id);
    if (!cat) return;
    if (cat.template_steps && (!steps.trim() || confirmReplace())) {
      setSteps(cat.template_steps);
    }
    if (!severityTouched && cat.default_severity) setSeverity(cat.default_severity);
  }
  function confirmReplace() {
    return window.confirm("Replace the current steps with this category's template?");
  }

  function useMaster(mb: BasePageEntry) {
    setTitle(mb.title);
    setDescription(mb.description ?? "");
    setSteps(mb.steps_to_reproduce ?? "");
    setSeverity(mb.severity);
    setSeverityTouched(true);
    if (isArea(roleCats, mb.area)) {
      setArea(mb.area);
      setAreaTouched(true);
    }
    setCategoryId(mb.category_id ?? "");
    setBasePageId(mb.id);
    setDupes([]);
  }

  function reset() {
    setTitle("");
    setDescription("");
    setSteps("");
    setSeverity("minor");
    setSeverityTouched(false);
    setPriority("medium");
    setArea(null);
    setAreaTouched(false);
    setCategoryId("");
    setRequirementId("");
    setAssigneeId("");
    setDueIso(null);
    setDueErr(null);
    setBasePageId(null);
    setScreenId(null);
    setDupes([]);
    setError(null);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!area) {
      setError("Choose the bug's category (frontend, backend, …).");
      return;
    }
    setBusy(true);
    setError(null);
    const supabase = createClient();
    const { data: created, error } = await supabase.from("bugs").insert({
      project_id: projectId,
      title: title.trim(),
      description: description.trim() || null,
      steps_to_reproduce: steps.trim() || null,
      severity,
      priority: priority as never,
      area,
      category_id: categoryId || null,
      requirement_id: requirementId || null,
      assignee_id: assigneeId || null,
      due_date: dueIso,
      base_page_id: basePageId,
      release_id: releaseId || null,
      screen_id: screenId,
    }).select("id").single();

    if (error) {
      setError(error.message);
      setBusy(false);
      return;
    }

    // If copied from the library, bump the reuse counter (informational only).
    if (basePageId) {
      const mb = dupes.find((d) => d.id === basePageId) ?? seed;
      await supabase
        .from("base_page")
        .update({
          times_reused: (mb?.times_reused ?? 0) + 1,
          last_reused_at: new Date().toISOString(),
        })
        .eq("id", basePageId);
    }

    // Watch and learn: attach where the bug is on the test phone (screen + path) and let
    // automation learn it (aktrade utils/bug_context.py). Never blocks saving the bug.
    if (withContext && house && phoneHelper && created?.id) {
      const ctx = await captureBugContext(house, created.id, title.trim());
      if (ctx.ok) {
        const attachErr = await attachBugContext(supabase, created.id, userId, ctx);
        // no screen picked: file it under the screen the phone was on (or keep that name as a hint)
        await applyCapture(supabase, { id: created.id, project_id: projectId, screen_id: screenId }, ctx.context,
          { b64: ctx.screenshot_b64, type: ctx.screenshot_type }, true);
        const path = pathAsSteps(ctx);
        if (!steps.trim() && path) {
          await supabase.from("bugs").update({ steps_to_reproduce: path }).eq("id", created.id);
        }
        if (attachErr) window.alert(`Bug saved; attaching the phone screen failed: ${attachErr}`);
      } else {
        window.alert(`Bug saved without the phone screen: ${ctx.error}`);
      }
    }

    setBusy(false);
    reset();
    onClose();
    router.refresh();
  }

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-40 flex items-stretch justify-center overflow-y-auto bg-slate-900/40 sm:items-start sm:p-8"
      onClick={() => {
        reset();
        onClose();
      }}
    >
      <div
        className="flex min-h-full w-full max-w-2xl flex-col bg-white shadow-xl sm:min-h-0 sm:rounded-sm sm:border sm:border-grid-line"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="sticky top-0 z-10 flex items-center justify-between border-b border-grid-line bg-white px-4 py-3 sm:px-5">
          <h2 className="font-semibold text-slate-800">Log a bug</h2>
          <button
            onClick={() => {
              reset();
              onClose();
            }}
            className="text-slate-400 hover:text-slate-600"
          >
            ✕
          </button>
        </div>

        <form
          onSubmit={submit}
          className="flex-1 space-y-4 overflow-y-auto p-4 sm:max-h-[75vh] sm:p-5"
        >
          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              Title
            </label>
            <input
              ref={titleRef}
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              required
              placeholder="Short summary of the bug"
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand/40"
            />

            {dupes.length > 0 && (
              <div className="mt-2 rounded-md border border-amber-200 bg-amber-50 p-2">
                <p className="mb-1 text-xs font-medium text-amber-800">
                  Similar bugs in the master library — reuse instead of
                  retyping?
                </p>
                <ul className="space-y-1">
                  {dupes.map((d) => (
                    <li
                      key={d.id}
                      className="flex items-center justify-between gap-2 rounded bg-white px-2 py-1 text-sm"
                    >
                      <span className="min-w-0 truncate">
                        <Badge
                          tone={
                            d.severity === "critical"
                              ? "red"
                              : d.severity === "major"
                                ? "amber"
                                : "slate"
                          }
                        >
                          {SEVERITY_LABELS[d.severity]}
                        </Badge>{" "}
                        {d.title}
                      </span>
                      <button
                        type="button"
                        onClick={() => useMaster(d)}
                        className="shrink-0 rounded bg-brand px-2 py-0.5 text-xs font-medium text-white hover:bg-brand-fg"
                      >
                        Use this
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
            {basePageId && (
              <p className="mt-1 text-xs text-slate-500">
                Copied from a library entry (historical link only — edits
                won&apos;t sync back).
              </p>
            )}
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Category (pre-fills steps + severity)
              </label>
              <select
                value={categoryId}
                onChange={(e) => applyCategoryTemplate(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">— none —</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Severity
                {autoSev && !severityTouched && (
                  <span className="ml-1 text-xs font-normal text-brand">
                    (suggested: {SEVERITY_LABELS[autoSev.severity]})
                  </span>
                )}
              </label>
              <select
                value={severity}
                onChange={(e) => {
                  setSeverity(e.target.value as Severity);
                  setSeverityTouched(true);
                }}
                className={cx(
                  "w-full rounded-md border px-3 py-2 text-sm",
                  autoSev && !severityTouched
                    ? "border-brand/50 bg-brand/5"
                    : "border-slate-300",
                )}
              >
                {SEVERITIES.map((s) => (
                  <option key={s} value={s}>
                    {SEVERITY_LABELS[s]}
                  </option>
                ))}
              </select>
              {autoSev && autoSev.matched.length > 0 && !severityTouched && (
                <p className="mt-1 text-xs text-slate-400">
                  matched: {autoSev.matched.join(", ")}
                </p>
              )}
            </div>
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              Screen <span className="font-normal text-slate-400">(where it happens; optional)</span>
            </label>
            <ScreenPicker
              screens={screens}
              value={screenId}
              onChange={setScreenId}
              onCreate={addScreen}
              suggestion={autoScreen}
            />
          </div>

          <div>
            <span className="mb-1 block text-sm font-medium text-slate-700">
              Category
              {autoArea && !areaTouched && (
                <span className="ml-1 text-xs font-normal text-brand">
                  (suggested: {categoryOf(roleCats, autoArea.area)?.label})
                </span>
              )}
            </span>
            <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Category">
              {roleCats.map(({ key: a, label, description: what }) => (
                <button
                  key={a}
                  type="button"
                  role="radio"
                  aria-checked={area === a}
                  title={what ?? undefined}
                  onClick={() => {
                    setArea(a);
                    setAreaTouched(true);
                  }}
                  className={cx(
                    "rounded-md border px-3 py-1.5 text-sm",
                    area === a
                      ? autoArea && !areaTouched
                        ? "border-brand/60 bg-brand/10 font-medium text-brand-fg"
                        : "border-brand bg-brand text-white"
                      : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50",
                  )}
                >
                  {label}
                </button>
              ))}
            </div>
            {autoArea && autoArea.matched.length > 0 && !areaTouched ? (
              <p className="mt-1 text-xs text-slate-400">matched: {autoArea.matched.join(", ")}</p>
            ) : !area ? (
              <p className="mt-1 text-xs text-slate-400">
                {roleCats
                  .filter((c) => c.description)
                  .map((c) => `${c.short_label}: ${c.description}`)
                  .join(" · ")}
              </p>
            ) : null}
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              Description
            </label>
            <textarea
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              rows={2}
              className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm outline-none focus:ring-2 focus:ring-brand/40"
            />
          </div>

          <div>
            <label className="mb-1 block text-sm font-medium text-slate-700">
              Steps to reproduce
            </label>
            <textarea
              value={steps}
              onChange={(e) => setSteps(e.target.value)}
              rows={5}
              className="w-full rounded-md border border-slate-300 px-3 py-2 font-mono text-xs outline-none focus:ring-2 focus:ring-brand/40"
            />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Priority
              </label>
              <select
                value={priority}
                onChange={(e) => setPriority(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                {PRIORITIES.map((p) => (
                  <option key={p} value={p}>
                    {p[0].toUpperCase() + p.slice(1)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                App version
              </label>
              <select
                value={releaseId}
                onChange={(e) => setReleaseId(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                {releases.map((r) => (
                  <option key={r.id} value={r.id}>
                    v{r.version}
                    {r.version === currentVersion ? " (current)" : ""}
                    {r.hasNotes ? "" : " (no release notes)"}
                  </option>
                ))}
                <option value="">— unknown —</option>
              </select>
              {releases.length === 0 && (
                <p className="mt-1 text-xs text-amber-700">
                  No versions yet: add the release notes on the project&apos;s settings page to file bugs by version.
                </p>
              )}
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Violates requirement
              </label>
              <select
                value={requirementId}
                onChange={(e) => setRequirementId(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">— none —</option>
                {requirements.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.title}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Assign to
              </label>
              <select
                value={assigneeId}
                onChange={(e) => setAssigneeId(e.target.value)}
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm"
              >
                <option value="">— auto (by category) —</option>
                <AssigneeOptions people={members} area={area} withRole />
              </select>
            </div>
            <div>
              <label className="mb-1 block text-sm font-medium text-slate-700">
                Due{" "}
                <span className="font-normal text-slate-400">
                  — e.g. 3d, 4h, tomorrow 9am
                </span>
              </label>
              <DueInput
                value={dueIso}
                onCommit={setDueIso}
                onError={setDueErr}
              />
              {dueErr && (
                <p className="mt-1 text-xs text-red-600">{dueErr}</p>
              )}
            </div>
          </div>

          {error && (
            <p className="rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}

          {house && phoneHelper && (
            <label className="flex items-start gap-2 text-xs text-slate-600">
              <input
                type="checkbox"
                checked={withContext}
                onChange={(e) => setWithContext(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                📍 Attach where this happens on the test phone (screen, screenshot and the path you took) and let
                automation learn it. Needs the aktrade Control Center running on this PC with the app open on the phone.
              </span>
            </label>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-100 pt-3">
            <Button
              type="button"
              variant="secondary"
              onClick={() => {
                reset();
                onClose();
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !title.trim() || !area}>
              {busy ? (withContext && house ? "Saving + capturing…" : "Saving…") : "Create bug"}
            </Button>
          </div>
        </form>
      </div>
    </div>
  );
}
