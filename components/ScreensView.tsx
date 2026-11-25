"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { createClient } from "@/lib/supabase/client";
import { Badge, Button, PageHeader, cx } from "@/components/ui";
import { SEVERITY_LABELS } from "@/lib/severity";
import { titleCase } from "@/lib/format";
import { isManager } from "@/lib/permissions";
import { useDesktop } from "@/lib/phone-helper-available";
import { capturePhone, listPhones } from "@/lib/phone-screenshot";
import { createScreen, referenceUrls, SCREEN_BUCKET, uploadReference } from "@/lib/screens-client";
import { copyScreensFrom } from "@/app/(app)/projects/actions";
import type { ScreenOption } from "@/lib/bug-screen";
import type { RoleLevel, Severity } from "@/lib/types/models";

export type ScreenRow = ScreenOption & { reference_updated_at: string | null; source: string };
export type ScreenBug = {
  id: string;
  title: string;
  status: string;
  severity: Severity;
  screen_id: string | null;
  screen_hint: string | null;
  created_at: string;
  version: string | null;
  /** The bug's first screenshot (attachments bucket path), if it has one. */
  shot: string | null;
};

const OPEN = (s: string) => s !== "closed";
const sevTone = (s: Severity) => (s === "critical" ? "red" : s === "major" ? "amber" : "slate");

/**
 * The Screens tab (migration 0079): every screen of the project with its reference shot and its
 * bugs, each with the bug's own screenshot; "Not set" holds the bugs not classified yet. QA/admin
 * add, edit, reorder, merge and delete screens, set reference shots (upload, paste, or the test
 * phone) and copy another project's screens. Everyone else reads.
 */
export default function ScreensView({
  projectId,
  projectName,
  house,
  role,
  userId,
  screens,
  bugs,
  copyFrom,
}: {
  projectId: string;
  projectName: string;
  house: string | null;
  role: RoleLevel;
  userId: string;
  screens: ScreenRow[];
  bugs: ScreenBug[];
  copyFrom: { id: string; name: string; count: number }[];
}) {
  const router = useRouter();
  const params = useSearchParams();
  const canEdit = isManager(role);
  const desktop = useDesktop();
  const selected = params.get("screen"); // a screen id, "none" (Not set), or null (all screens)
  const [urls, setUrls] = useState<Map<string, string>>(new Map());
  const [shotUrls, setShotUrls] = useState<Map<string, string>>(new Map());
  const [err, setErr] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [newName, setNewName] = useState("");
  const [showClosed, setShowClosed] = useState(false);
  const [big, setBig] = useState<string | null>(null);

  const refresh = useCallback(() => router.refresh(), [router]);
  const go = (screen: string | null) => {
    const next = new URLSearchParams(params.toString());
    if (screen) next.set("screen", screen);
    else next.delete("screen");
    router.replace(`/projects/${projectId}/screens${next.size ? `?${next}` : ""}`, { scroll: false });
  };

  // signed URLs: reference shots and every bug screenshot shown
  const refPaths = useMemo(() => screens.map((s) => s.reference_path).filter((p): p is string => !!p), [screens]);
  useEffect(() => {
    referenceUrls(createClient(), refPaths).then(setUrls);
  }, [refPaths]);
  const visibleBugs = useMemo(() => {
    const on = selected === "none" ? bugs.filter((b) => !b.screen_id) : selected ? bugs.filter((b) => b.screen_id === selected) : [];
    return showClosed ? on : on.filter((b) => OPEN(b.status));
  }, [bugs, selected, showClosed]);
  useEffect(() => {
    const paths = [...new Set(visibleBugs.map((b) => b.shot).filter((p): p is string => !!p))].filter((p) => !shotUrls.has(p));
    if (!paths.length) return;
    createClient()
      .storage.from("attachments")
      .createSignedUrls(paths, 3600)
      .then(({ data }) =>
        setShotUrls((m) => {
          const n = new Map(m);
          for (const d of data ?? []) if (d.path && d.signedUrl) n.set(d.path, d.signedUrl);
          return n;
        }),
      );
  }, [visibleBugs, shotUrls]);

  const stats = useMemo(() => {
    const m = new Map<string, { open: number; total: number; critical: number; major: number }>();
    for (const b of bugs) {
      const k = b.screen_id ?? "none";
      const s = m.get(k) ?? { open: 0, total: 0, critical: 0, major: 0 };
      s.total++;
      if (OPEN(b.status)) {
        s.open++;
        if (b.severity === "critical") s.critical++;
        if (b.severity === "major") s.major++;
      }
      m.set(k, s);
    }
    return m;
  }, [bugs]);

  const screen = selected && selected !== "none" ? screens.find((s) => s.id === selected) ?? null : null;

  async function run(label: string, fn: () => Promise<string | null | void>) {
    setErr(null);
    setMsg(null);
    setBusy(label);
    try {
      const e = await fn();
      if (e) setErr(e);
      refresh();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(null);
    }
  }

  async function add() {
    if (!newName.trim()) return;
    await run("add", async () => {
      const { screen: s, error } = await createScreen(createClient(), projectId, newName, { created_by: userId });
      if (error) return error;
      setAdding(false);
      setNewName("");
      if (s) go(s.id);
    });
  }

  async function copy(from: string) {
    await run("copy", async () => {
      const r = await copyScreensFrom(projectId, from);
      if (r.error) return r.error;
      setMsg(`Copied ${r.copied} screen(s)${r.skipped ? `; ${r.skipped} this project already had` : ""}.`);
    });
  }

  return (
    <div>
      <PageHeader
        title="Screens"
        subtitle={
          <>
            The screens of {projectName}&apos;s app, each with its reference screenshot and the bugs that happen on it.
            {canEdit && " Set a bug's screen on the Bugs tab, in the bug, or with Screens: classify."}
          </>
        }
        actions={
          canEdit ? (
            <>
              {copyFrom.length > 0 && (
                <select
                  defaultValue=""
                  disabled={busy !== null}
                  onChange={(e) => {
                    const v = e.target.value;
                    e.target.value = "";
                    if (v && confirm(`Copy the screens of ${copyFrom.find((p) => p.id === v)?.name} into ${projectName}?`)) copy(v);
                  }}
                  className="max-w-[16rem] rounded-md border border-slate-300 px-2 py-1.5 text-[13px]"
                  title="Start from another app's screens (names, keywords, phone ids, reference shots)"
                >
                  <option value="">Copy screens from…</option>
                  {copyFrom.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.count})
                    </option>
                  ))}
                </select>
              )}
              <Button onClick={() => setAdding(true)}>+ Add screen</Button>
            </>
          ) : null
        }
      />

      {adding && (
        <div className="mb-3 flex flex-wrap items-center gap-2 rounded-md border border-grid-line bg-white p-3 shadow-card">
          <input
            autoFocus
            value={newName}
            onChange={(e) => setNewName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") add();
              if (e.key === "Escape") setAdding(false);
            }}
            maxLength={120}
            placeholder="Screen name, e.g. Symbol detail - Market Depth"
            className="min-w-0 flex-1 rounded-md border border-slate-300 px-3 py-1.5 text-sm"
          />
          <Button onClick={add} disabled={busy !== null || !newName.trim()}>
            {busy === "add" ? "Adding…" : "Add"}
          </Button>
          <button type="button" onClick={() => setAdding(false)} className="text-sm text-slate-500 hover:underline">
            Cancel
          </button>
        </div>
      )}
      {err && <p className="mb-3 rounded-md bg-red-50 px-3 py-2 text-sm text-red-700">{err}</p>}
      {msg && <p className="mb-3 rounded-md bg-brand-soft px-3 py-2 text-sm text-brand-fg">{msg}</p>}

      {!selected ? (
        <Grid
          screens={screens}
          stats={stats}
          urls={urls}
          onOpen={go}
          canEdit={canEdit}
          house={house}
        />
      ) : (
        <div>
          <button type="button" onClick={() => go(null)} className="mb-3 text-sm font-medium text-brand hover:underline">
            ← All screens
          </button>
          {screen ? (
            <ScreenDetail
              key={screen.id}
              projectId={projectId}
              screen={screen}
              screens={screens}
              refUrl={screen.reference_path ? urls.get(screen.reference_path) ?? null : null}
              canEdit={canEdit}
              desktop={desktop}
              busy={busy}
              run={run}
              onGone={() => go(null)}
              onBig={setBig}
            />
          ) : selected === "none" ? (
            <h2 className="mb-2 text-base font-semibold text-slate-800">Not set: bugs without a screen</h2>
          ) : (
            <p className="text-sm text-slate-500">That screen no longer exists.</p>
          )}
          {(screen || selected === "none") && (
            <section className="mt-4">
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-700">
                  {showClosed ? "All bugs" : "Open bugs"} ({visibleBugs.length})
                </h3>
                <label className="flex items-center gap-1.5 text-xs text-slate-600">
                  <input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} />
                  Show closed bugs
                </label>
              </div>
              {visibleBugs.length === 0 ? (
                <p className="rounded-md border border-dashed border-grid-line p-4 text-center text-xs text-slate-500">
                  {showClosed ? "No bugs here." : "No open bugs here."}
                </p>
              ) : (
                <ul className="grid gap-2.5 sm:grid-cols-2 xl:grid-cols-3">
                  {visibleBugs.map((b) => {
                    const url = b.shot ? shotUrls.get(b.shot) : null;
                    return (
                      <li key={b.id} className="flex gap-3 rounded-md border border-grid-line bg-white p-2.5 shadow-card">
                        {url ? (
                          <button type="button" onClick={() => setBig(url)} className="shrink-0" title="View the screenshot">
                            {/* eslint-disable-next-line @next/next/no-img-element */}
                            <img src={url} alt="" className="h-24 w-14 rounded border border-grid-line object-cover object-top" />
                          </button>
                        ) : (
                          <span className="flex h-24 w-14 shrink-0 items-center justify-center rounded border border-dashed border-grid-line text-center text-[10px] leading-tight text-slate-400">
                            no shot
                          </span>
                        )}
                        <div className="min-w-0 flex-1">
                          <Link href={`/bugs/${b.id}`} className="line-clamp-3 text-sm font-medium text-slate-800 hover:text-brand-fg hover:underline">
                            {b.title}
                          </Link>
                          <div className="mt-1.5 flex flex-wrap gap-1">
                            <Badge tone={sevTone(b.severity)}>{SEVERITY_LABELS[b.severity]}</Badge>
                            <Badge tone="blue">{titleCase(b.status)}</Badge>
                            {b.version && <Badge tone="slate">v{b.version}</Badge>}
                          </div>
                          {!b.screen_id && b.screen_hint && (
                            <p className="mt-1 text-[11px] text-slate-500">captured on {b.screen_hint}</p>
                          )}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </section>
          )}
        </div>
      )}

      {big && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/80 p-4" onClick={() => setBig(null)}>
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={big} alt="" className="max-h-full max-w-full rounded shadow-xl" />
        </div>
      )}
    </div>
  );
}

function Grid({
  screens,
  stats,
  urls,
  onOpen,
  canEdit,
  house,
}: {
  screens: ScreenRow[];
  stats: Map<string, { open: number; total: number; critical: number; major: number }>;
  urls: Map<string, string>;
  onOpen: (id: string) => void;
  canEdit: boolean;
  house: string | null;
}) {
  const none = stats.get("none");
  return (
    <>
      {screens.length === 0 && (
        <p className="mb-3 rounded-md border border-dashed border-grid-line p-4 text-sm text-slate-600">
          No screens yet.{" "}
          {canEdit
            ? `Add them with "+ Add screen", copy another app's with "Copy screens from…"${house ? ", or let automation fill them: the runner sends its screen map with every portal sync" : ""}.`
            : "QA adds them."}
        </p>
      )}
      <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6">
        {screens.map((s) => {
          const st = stats.get(s.id);
          const url = s.reference_path ? urls.get(s.reference_path) : null;
          return (
            <li key={s.id}>
              <button
                type="button"
                onClick={() => onOpen(s.id)}
                className="flex h-full w-full flex-col overflow-hidden rounded-md border border-grid-line bg-white text-left shadow-card hover:border-slate-400"
              >
                <span className="relative block aspect-[9/16] w-full bg-grid-head">
                  {url ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={url} alt="" className="absolute inset-0 h-full w-full object-cover object-top" />
                  ) : (
                    <span className="absolute inset-0 flex items-center justify-center p-2 text-center text-xs text-slate-400">
                      no reference shot
                    </span>
                  )}
                  {st?.open ? (
                    <span
                      className={cx(
                        "absolute right-1.5 top-1.5 rounded-full px-2 py-0.5 text-[11px] font-semibold text-white shadow",
                        st.critical ? "bg-red-600" : st.major ? "bg-amber-500" : "bg-slate-600",
                      )}
                      title={`${st.open} open bug(s)${st.critical ? `, ${st.critical} critical` : ""}${st.major ? `, ${st.major} major` : ""}`}
                    >
                      {st.open}
                    </span>
                  ) : null}
                </span>
                <span className="block p-2">
                  <span className="line-clamp-2 text-[13px] font-medium leading-snug text-slate-800">{s.name}</span>
                  <span className="mt-0.5 block text-[11px] text-slate-500">
                    {st?.open ?? 0} open · {st?.total ?? 0} total
                  </span>
                </span>
              </button>
            </li>
          );
        })}
        <li>
          <button
            type="button"
            onClick={() => onOpen("none")}
            className="flex h-full w-full flex-col overflow-hidden rounded-md border border-dashed border-slate-300 bg-white text-left hover:border-slate-400"
          >
            <span className="relative flex aspect-[9/16] w-full items-center justify-center bg-white p-2 text-center text-xs text-slate-400">
              bugs without a screen
            </span>
            <span className="block p-2">
              <span className="text-[13px] font-medium text-slate-700">Not set</span>
              <span className="mt-0.5 block text-[11px] text-slate-500">
                {none?.open ?? 0} open · {none?.total ?? 0} total
              </span>
            </span>
          </button>
        </li>
      </ul>
    </>
  );
}

function ScreenDetail({
  projectId,
  screen,
  screens,
  refUrl,
  canEdit,
  desktop,
  busy,
  run,
  onGone,
  onBig,
}: {
  projectId: string;
  screen: ScreenRow;
  screens: ScreenRow[];
  refUrl: string | null;
  canEdit: boolean;
  desktop: boolean;
  busy: string | null;
  run: (label: string, fn: () => Promise<string | null | void>) => Promise<void>;
  onGone: () => void;
  onBig: (url: string) => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(screen.name);
  const [description, setDescription] = useState(screen.description ?? "");
  const [keywords, setKeywords] = useState(screen.keywords.join(", "));
  const [matchIds, setMatchIds] = useState(screen.match_ids.join("\n"));
  const index = screens.findIndex((s) => s.id === screen.id);
  const list = (v: string, sep: RegExp) => [...new Set(v.split(sep).map((x) => x.trim()).filter(Boolean))];

  const setReference = (file: Blob) =>
    run("shot", () => uploadReference(createClient(), projectId, screen, file));

  // a screenshot pasted while the screen is open becomes its reference shot (QA/admin)
  useEffect(() => {
    if (!canEdit) return;
    function onPaste(e: ClipboardEvent) {
      const img = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (!img) return;
      e.preventDefault();
      setReference(img);
    }
    document.addEventListener("paste", onPaste);
    return () => document.removeEventListener("paste", onPaste);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canEdit, screen.id, screen.reference_path]);

  async function save() {
    await run("save", async () => {
      const { error } = await createClient()
        .from("screens")
        .update({
          name: name.trim().replace(/\s+/g, " "),
          description: description.trim() || null,
          keywords: list(keywords, /[,\n]/),
          match_ids: list(matchIds, /\n/),
        })
        .eq("id", screen.id);
      if (error) return error.code === "23505" ? "This project already has a screen with that name: merge them instead." : error.message;
      setEditing(false);
    });
  }

  async function move(dir: -1 | 1) {
    const order = [...screens];
    const j = index + dir;
    if (j < 0 || j >= order.length) return;
    [order[index], order[j]] = [order[j], order[index]];
    await run("move", async () => {
      const supabase = createClient();
      for (const [i, s] of order.entries()) {
        if (s.sort_order === i + 1) continue;
        const { error } = await supabase.from("screens").update({ sort_order: i + 1 }).eq("id", s.id);
        if (error) return error.message;
      }
    });
  }

  async function phoneShot() {
    await run("shot", async () => {
      const phones = await listPhones();
      const file = await capturePhone(phones[0].serial, screen.id);
      return uploadReference(createClient(), projectId, screen, file);
    });
  }

  async function merge(intoId: string) {
    const into = screens.find((s) => s.id === intoId);
    if (!into) return;
    if (!confirm(`Move every bug of "${screen.name}" to "${into.name}" and delete "${screen.name}"?`)) return;
    await run("merge", async () => {
      const supabase = createClient();
      const { error: e1 } = await supabase.from("bugs").update({ screen_id: into.id }).eq("screen_id", screen.id);
      if (e1) return e1.message;
      const patch: { keywords: string[]; match_ids: string[]; reference_path?: string; reference_updated_at?: string } = {
        keywords: [...new Set([...into.keywords, ...screen.keywords])],
        match_ids: [...new Set([...into.match_ids, ...screen.match_ids])].slice(0, 20),
      };
      const keepShot = !into.reference_path && screen.reference_path;
      if (keepShot && screen.reference_path) {
        patch.reference_path = screen.reference_path;
        patch.reference_updated_at = new Date().toISOString();
      }
      const { error: e2 } = await supabase.from("screens").update(patch).eq("id", into.id);
      if (e2) return e2.message;
      const { error: e3 } = await supabase.from("screens").delete().eq("id", screen.id);
      if (e3) return e3.message;
      if (screen.reference_path && !keepShot) await supabase.storage.from(SCREEN_BUCKET).remove([screen.reference_path]);
      onGone();
    });
  }

  async function remove() {
    if (!confirm(`Delete the screen "${screen.name}"? Its bugs stay, with no screen set.`)) return;
    await run("delete", async () => {
      const supabase = createClient();
      const { error } = await supabase.from("screens").delete().eq("id", screen.id);
      if (error) return error.message;
      if (screen.reference_path) await supabase.storage.from(SCREEN_BUCKET).remove([screen.reference_path]);
      onGone();
    });
  }

  return (
    <div className="flex flex-col gap-4 sm:flex-row">
      <div className="w-full shrink-0 sm:w-56">
        <div className="relative aspect-[9/16] w-full overflow-hidden rounded-md border border-grid-line bg-grid-head">
          {refUrl ? (
            <button type="button" onClick={() => onBig(refUrl)} className="absolute inset-0" title="View full size">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={refUrl} alt={`${screen.name} reference`} className="h-full w-full object-cover object-top" />
            </button>
          ) : (
            <span className="absolute inset-0 flex items-center justify-center p-3 text-center text-xs text-slate-400">
              No reference shot yet.{canEdit ? " Upload one, paste one (Ctrl+V), or take it from the phone." : ""}
            </span>
          )}
        </div>
        {canEdit && (
          <div className="mt-2 flex flex-wrap gap-2 text-xs">
            <label className="cursor-pointer rounded-md border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50">
              {busy === "shot" ? "Saving…" : refUrl ? "Replace shot" : "Upload shot"}
              <input
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  e.target.value = "";
                  if (f) setReference(f);
                }}
              />
            </label>
            {desktop && (
              <button
                type="button"
                onClick={phoneShot}
                disabled={busy !== null}
                className="rounded-md border border-slate-300 bg-white px-2 py-1 font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50"
                title="The test phone's screen, through the aktrade Control Center on this PC"
              >
                📱 From phone
              </button>
            )}
          </div>
        )}
      </div>

      <div className="min-w-0 flex-1">
        {!editing ? (
          <>
            <h2 className="text-base font-semibold text-slate-800">{screen.name}</h2>
            {screen.description && <p className="mt-1 whitespace-pre-line text-sm text-slate-600">{screen.description}</p>}
            <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
              <dt className="text-slate-500">Keywords</dt>
              <dd className="text-slate-700">{screen.keywords.length ? screen.keywords.join(", ") : "—"}</dd>
              <dt className="text-slate-500">Phone ids</dt>
              <dd className="break-all text-slate-700">{screen.match_ids.length ? screen.match_ids.join(", ") : "—"}</dd>
              <dt className="text-slate-500">Added by</dt>
              <dd className="text-slate-700">
                {screen.source === "automation" ? "automation (screen map)" : screen.source === "capture" ? "a phone capture" : "a person"}
              </dd>
            </dl>
            {canEdit && (
              <div className="mt-3 flex flex-wrap items-center gap-2 text-xs">
                <Button variant="secondary" onClick={() => setEditing(true)}>
                  Edit
                </Button>
                <button type="button" onClick={() => move(-1)} disabled={index <= 0 || busy !== null} className="rounded-md border border-slate-300 bg-white px-2 py-1 disabled:opacity-40">
                  ← Earlier
                </button>
                <button type="button" onClick={() => move(1)} disabled={index >= screens.length - 1 || busy !== null} className="rounded-md border border-slate-300 bg-white px-2 py-1 disabled:opacity-40">
                  Later →
                </button>
                {screens.length > 1 && (
                  <select
                    defaultValue=""
                    disabled={busy !== null}
                    onChange={(e) => {
                      const v = e.target.value;
                      e.target.value = "";
                      if (v) merge(v);
                    }}
                    className="max-w-[14rem] rounded-md border border-slate-300 bg-white px-2 py-1"
                    title="The same screen under two names: move its bugs to the other and delete this one"
                  >
                    <option value="">Merge into…</option>
                    {screens
                      .filter((s) => s.id !== screen.id)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                  </select>
                )}
                <button type="button" onClick={remove} disabled={busy !== null} className="ml-auto text-red-600 hover:underline disabled:opacity-50">
                  Delete screen
                </button>
              </div>
            )}
          </>
        ) : (
          <div className="space-y-2 text-sm">
            <label className="block">
              <span className="mb-0.5 block text-xs font-medium text-slate-600">Name</span>
              <input value={name} onChange={(e) => setName(e.target.value)} maxLength={120} className="w-full rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-xs font-medium text-slate-600">Description</span>
              <textarea value={description} onChange={(e) => setDescription(e.target.value)} rows={2} className="w-full rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-xs font-medium text-slate-600">
                Keywords <span className="font-normal text-slate-400">(comma-separated; words in a bug that point to this screen)</span>
              </span>
              <input value={keywords} onChange={(e) => setKeywords(e.target.value)} className="w-full rounded-md border border-slate-300 px-2 py-1.5" />
            </label>
            <label className="block">
              <span className="mb-0.5 block text-xs font-medium text-slate-600">
                Phone ids <span className="font-normal text-slate-400">(one per line: the activity or iPhone title the phone reports here)</span>
              </span>
              <textarea value={matchIds} onChange={(e) => setMatchIds(e.target.value)} rows={2} className="w-full rounded-md border border-slate-300 px-2 py-1.5 font-mono text-xs" />
            </label>
            <div className="flex gap-2">
              <Button onClick={save} disabled={busy !== null || !name.trim()}>
                {busy === "save" ? "Saving…" : "Save"}
              </Button>
              <Button variant="secondary" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
