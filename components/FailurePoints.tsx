"use client";

import Link from "next/link";
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Badge, Button, Card, EmptyState, Input, Select, Textarea } from "@/components/ui";
import {
  AREA_LABEL,
  automationKey,
  incidentHits,
  incidentVersion,
  parseIncident,
  redact,
  renderBug,
  type DeployIncident,
  type FpCatalog,
  type FpEntry,
  type FpSeverity,
} from "@/lib/failure-points";
import { createKineticProject } from "@/app/(app)/failure-points/actions";

const SEV_TONE: Record<FpSeverity, "red" | "amber" | "blue" | "slate"> = { S1: "red", S2: "amber", S3: "blue", S4: "slate" };
const FILED_DONE = ["fixed", "ready_for_retest", "closed"];

type Filed = { key: string; id: string; status: string };
type Ctx = { version: string; house: string; host: string; notes: string; output: string; action: string; time: string };
const EMPTY_CTX: Ctx = { version: "", house: "", host: "", notes: "", output: "", action: "", time: "" };

export default function FailurePoints({
  catalog,
  project,
  versions,
  filed,
  canFile,
  canCreateProject,
  live = {},
}: {
  catalog: FpCatalog;
  project: { id: string; name: string } | null;
  versions: string[];
  filed: Filed[];
  canFile: boolean;
  canCreateProject: boolean;
  /** House Monitor (0083): failure point id -> houses where it is open and still true now */
  live?: Record<string, number>;
}) {
  const [q, setQ] = useState("");
  const [area, setArea] = useState("");
  const [sev, setSev] = useState("");
  const [selected, setSelected] = useState<string | null>(null);
  const [prefill, setPrefill] = useState<Ctx>(EMPTY_CTX);
  const [incident, setIncident] = useState<{ name: string; inc: DeployIncident } | null>(null);
  const [incidentError, setIncidentError] = useState("");

  const filedFor = (id: string) => filed.filter((f) => f.key.startsWith(`fp:${id.toLowerCase()}|`));

  const list = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    return catalog.entries.filter((e) => {
      if (area && e.area !== area) return false;
      if (sev && e.severity !== sev) return false;
      if (!words.length) return true;
      const hay = `${e.id} ${e.title} ${e.trigger} ${e.behaviour} ${e.detection} ${e.category}`.toLowerCase();
      return words.every((w) => hay.includes(w));
    });
  }, [catalog, q, area, sev]);

  const counts = useMemo(() => {
    const c: Record<string, number> = { S1: 0, S2: 0, S3: 0, S4: 0 };
    for (const e of catalog.entries) c[e.severity]++;
    return c;
  }, [catalog]);

  const entry = selected ? catalog.entries.find((e) => e.id === selected) ?? null : null;

  const open = (id: string, ctx: Ctx = EMPTY_CTX) => {
    setSelected(id);
    setPrefill(ctx);
    setTimeout(() => document.getElementById("fp-detail")?.scrollIntoView({ behavior: "smooth", block: "start" }), 0);
  };

  const onIncidentFile = async (file: File | undefined) => {
    setIncidentError("");
    setIncident(null);
    if (!file) return;
    if (file.size > 2_000_000) return setIncidentError("That file is too big to be an incident file.");
    const inc = parseIncident(await file.text());
    if (!inc) return setIncidentError("Not an incident file: expected the incident-*.json that Deploy-MainServer.ps1 writes in _deploy.");
    setIncident({ name: file.name, inc });
  };

  return (
    <div className="space-y-4">
      <ProjectBar project={project} filedCount={filed.length} canCreate={canCreateProject} />

      <div className="flex flex-wrap gap-2 text-xs text-slate-600">
        {(["S1", "S2", "S3", "S4"] as FpSeverity[]).map((s) => (
          <button
            key={s}
            onClick={() => setSev(sev === s ? "" : s)}
            className={`rounded-md border px-2 py-1 ${sev === s ? "border-brand bg-brand-soft" : "border-grid-line bg-white"}`}
            title={catalog.severities[s]}
          >
            <Badge tone={SEV_TONE[s]}>{s}</Badge> {counts[s]}
          </button>
        ))}
        <span className="self-center">{catalog.entries.length} failure points. S1 = trading stops or orders are lost without anyone seeing it.</span>
      </div>

      <Card className="p-3">
        <details>
          <summary className="cursor-pointer text-[13px] font-medium text-slate-700">Import a deploy incident file</summary>
          <p className="mt-2 text-xs text-slate-500">
            When a deploy step fails on a house, Deploy-MainServer.ps1 (v3) writes <code>_deploy\incident-&lt;time&gt;-&lt;action&gt;.json</code>.
            Copy it off the house and choose it here. It is read in your browser; secrets and IPs are removed from anything filed.
          </p>
          <input
            type="file"
            accept=".json,application/json"
            className="mt-2 block text-xs"
            onChange={(e) => onIncidentFile(e.target.files?.[0])}
          />
          {incidentError && <p className="mt-2 text-xs text-red-700">{incidentError}</p>}
          {incident && <IncidentView catalog={catalog} name={incident.name} inc={incident.inc} onOpen={open} />}
        </details>
      </Card>

      <div className="flex flex-wrap gap-2">
        <Input placeholder="Search: firewall, 4072, token, SHA256…" value={q} onChange={(e) => setQ(e.target.value)} className="w-full sm:w-72" />
        <Select value={area} onChange={(e) => setArea(e.target.value)} className="w-full sm:w-56">
          <option value="">All areas</option>
          {Object.entries(AREA_LABEL).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <Select value={sev} onChange={(e) => setSev(e.target.value)} className="w-full sm:w-40">
          <option value="">All severities</option>
          {["S1", "S2", "S3", "S4"].map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </Select>
      </div>

      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,1.1fr)]">
        <Card className="overflow-hidden">
          {list.length === 0 ? (
            <EmptyState title="Nothing matches" />
          ) : (
            <ul className="max-h-[70vh] divide-y divide-slate-100 overflow-y-auto">
              {list.map((e) => {
                const f = filedFor(e.id);
                const openBugs = f.filter((b) => !FILED_DONE.includes(b.status)).length;
                return (
                  <li key={e.id}>
                    <button
                      onClick={() => open(e.id)}
                      className={`flex w-full items-start gap-2 px-3 py-2 text-left text-[13px] hover:bg-slate-50 ${selected === e.id ? "bg-brand-soft" : ""}`}
                    >
                      <Badge tone={SEV_TONE[e.severity]}>{e.severity}</Badge>
                      <span className="min-w-0 flex-1">
                        <span className="font-mono text-[11px] text-slate-500">{e.id}</span>{" "}
                        <span className="text-slate-800">{e.title}</span>
                        <span className="block text-[11px] text-slate-400">
                          {AREA_LABEL[e.area] ?? e.area} · {e.category}
                        </span>
                      </span>
                      {live[e.id] ? (
                        <Badge tone="red" className="shrink-0">
                          Live on {live[e.id]} house{live[e.id] > 1 ? "s" : ""}
                        </Badge>
                      ) : null}
                      {f.length > 0 && <Badge tone={openBugs ? "amber" : "green"}>{openBugs ? `${openBugs} open bug${openBugs > 1 ? "s" : ""}` : "filed"}</Badge>}
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>

        <div id="fp-detail" className="scroll-mt-4">
          {entry ? (
            <Detail
              key={`${entry.id}:${JSON.stringify(prefill)}`}
              catalog={catalog}
              entry={entry}
              prefill={prefill}
              versions={versions}
              filed={filedFor(entry.id)}
              canFile={canFile && !!project}
              noProject={!project}
            />
          ) : (
            <Card className="p-4 text-[13px] text-slate-500">Pick a failure point to see what happens, how to recover, and to file it as a bug.</Card>
          )}
        </div>
      </div>
    </div>
  );
}

function ProjectBar({ project, filedCount, canCreate }: { project: { id: string; name: string } | null; filedCount: number; canCreate: boolean }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [err, setErr] = useState("");
  if (project) {
    return (
      <p className="text-[13px] text-slate-600">
        Bugs are filed in{" "}
        <Link href={`/projects/${project.id}/bugs`} className="font-medium text-brand-fg hover:underline">
          {project.name}
        </Link>{" "}
        ({filedCount} filed from this register).
      </p>
    );
  }
  return (
    <Card className="flex flex-wrap items-center gap-3 border-amber-200 bg-amber-50 p-3 text-[13px] text-amber-900">
      <span>There is no &quot;Kinetic MainServer&quot; project yet, so nothing can be filed.</span>
      {canCreate ? (
        <Button
          disabled={pending}
          onClick={() =>
            start(async () => {
              const r = await createKineticProject();
              if (r.error) setErr(r.error);
              else router.refresh();
            })
          }
        >
          {pending ? "Creating…" : "Create the project"}
        </Button>
      ) : (
        <span>Ask QA or an admin to open this page and create it.</span>
      )}
      {err && <span className="text-red-700">{err}</span>}
    </Card>
  );
}

function IncidentView({
  catalog,
  name,
  inc,
  onOpen,
}: {
  catalog: FpCatalog;
  name: string;
  inc: DeployIncident;
  onOpen: (id: string, ctx: Ctx) => void;
}) {
  const hits = incidentHits(catalog, inc);
  const ctx: Ctx = {
    version: incidentVersion(inc),
    house: "",
    host: redact(inc.host ?? ""),
    notes: `Deploy-MainServer.ps1 ${inc.action ?? ""}: ${inc.result ?? ""}. ${redact(inc.message ?? "")}`.trim(),
    output: redact(inc.output ?? ""),
    action: inc.action ?? "",
    time: inc.time ?? "",
  };
  return (
    <div className="mt-3 space-y-2 text-[13px]">
      <p className="text-slate-700">
        <span className="font-medium">{name}</span>: {inc.action} on {redact(inc.host ?? "?")} at {inc.time}, <span className="font-medium">{inc.result}</span>
        {inc.fromVersion || inc.toVersion ? ` (from ${inc.fromVersion || "?"} to ${inc.toVersion || "?"})` : ""}.
      </p>
      {inc.message && <p className="rounded bg-slate-50 p-2 font-mono text-[11px] text-slate-600">{redact(inc.message)}</p>}
      {hits.length === 0 ? (
        <p className="text-slate-500">No known failure point matches. Search the list below, or file it by hand.</p>
      ) : (
        <ul className="space-y-1">
          {hits.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={SEV_TONE[h.severity]}>{h.severity}</Badge>
              <span className="font-mono text-[11px]">{h.id}</span>
              <span>{h.title}</span>
              <span className="text-[11px] text-slate-400">{h.fromScript ? "matched by the script" : "matched here"}</span>
              <Button variant="secondary" onClick={() => onOpen(h.id, ctx)}>
                Open and file
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Detail({
  catalog,
  entry: e,
  prefill,
  versions,
  filed,
  canFile,
  noProject,
}: {
  catalog: FpCatalog;
  entry: FpEntry;
  prefill: Ctx;
  versions: string[];
  filed: Filed[];
  canFile: boolean;
  noProject: boolean;
}) {
  const router = useRouter();
  const [ctx, setCtx] = useState<Ctx>(prefill);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string; href?: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const set = (k: keyof Ctx) => (ev: { target: { value: string } }) => setCtx((c) => ({ ...c, [k]: ev.target.value }));

  const key = automationKey(e.id, ctx.version, ctx.house);
  const already = filed.find((f) => f.key === key);

  const file = async () => {
    setBusy(true);
    setResult(null);
    try {
      const r = await fetch("/api/failure-points/file-bug", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ fp_id: e.id, ...ctx }),
      });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) setResult({ ok: false, text: j.error || `Failed (${r.status})` });
      else {
        setResult({ ok: true, text: j.created ? "Bug filed." : "Already filed for this version and house: opened the existing bug.", href: j.url_path });
        router.refresh();
      }
    } catch (err) {
      setResult({ ok: false, text: `Could not reach the portal: ${(err as Error).message}` });
    } finally {
      setBusy(false);
    }
  };

  const copy = async () => {
    const b = renderBug(catalog, e, ctx);
    await navigator.clipboard.writeText(`${b.title}\n\n${b.description}\n\n${b.steps_to_reproduce}`);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const Field = ({ label, children }: { label: string; children: React.ReactNode }) => (
    <div>
      <dt className="text-[11px] font-semibold uppercase tracking-wide text-slate-400">{label}</dt>
      <dd className="mt-0.5 whitespace-pre-wrap text-[13px] text-slate-700">{children}</dd>
    </div>
  );

  return (
    <Card className="space-y-4 p-4">
      <div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={SEV_TONE[e.severity]}>{e.severity}</Badge>
          <span className="font-mono text-xs text-slate-500">{e.id}</span>
          <Badge>{AREA_LABEL[e.area] ?? e.area}</Badge>
          <Badge tone="violet">{e.category}</Badge>
        </div>
        <h2 className="mt-1 text-base font-semibold text-slate-900">{e.title}</h2>
        <p className="text-[11px] text-slate-500">{catalog.severities[e.severity]}</p>
      </div>

      <dl className="space-y-3">
        <Field label="When">{e.trigger}</Field>
        <Field label="What happens">{e.behaviour}</Field>
        <Field label="How it shows">{e.detection}</Field>
        <Field label="Impact">{e.impact}</Field>
        <Field label="Recovery">{e.recovery}</Field>
        <Field label="Recommended fix">{e.fix || "-"}</Field>
        <Field label="Attach to the bug">{(e.attach ?? []).join("; ") || "-"}</Field>
        <Field label="Verified">{e.verified}</Field>
        {!!e.evidence?.length && (
          <Field label="Evidence in source">
            <ul className="space-y-0.5 font-mono text-[11px]">
              {e.evidence.map((ev, i) => (
                <li key={i}>
                  {ev.repo}
                  {ev.ref ? `@${ev.ref}` : ""}: {ev.file}:{ev.line}
                </li>
              ))}
            </ul>
          </Field>
        )}
      </dl>

      <div className="border-t border-grid-line pt-3">
        <h3 className="text-[13px] font-semibold text-slate-800">File as bug</h3>
        {filed.length > 0 && (
          <p className="mt-1 text-xs text-slate-500">
            Already filed:{" "}
            {filed.map((f, i) => (
              <span key={f.id}>
                {i > 0 && ", "}
                <Link href={`/bugs/${f.id}`} className="text-brand-fg hover:underline">
                  {f.key.split("|").slice(1).join(" / ")} ({f.status.replace(/_/g, " ")})
                </Link>
              </span>
            ))}
          </p>
        )}
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <label className="text-xs text-slate-600">
            MainServer version
            <Input list="fp-versions" placeholder="8.2.4.3" value={ctx.version} onChange={set("version")} />
            <datalist id="fp-versions">
              {versions.map((v) => (
                <option key={v} value={v} />
              ))}
            </datalist>
          </label>
          <label className="text-xs text-slate-600">
            House
            <Input placeholder="house name" value={ctx.house} onChange={set("house")} />
          </label>
          <label className="text-xs text-slate-600">
            Host
            <Input placeholder="computer name, not an IP" value={ctx.host} onChange={set("host")} />
          </label>
        </div>
        <label className="mt-2 block text-xs text-slate-600">
          What you did, what you saw
          <Textarea rows={3} value={ctx.notes} onChange={set("notes")} />
        </label>
        <label className="mt-2 block text-xs text-slate-600">
          Output (optional; FIX logon fields, passwords, tokens and IPs are removed before filing)
          <Textarea rows={4} className="font-mono text-[11px]" value={ctx.output} onChange={set("output")} />
        </label>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {canFile && (
            <Button onClick={file} disabled={busy}>
              {busy ? "Filing…" : already ? "Open the filed bug" : "File as bug"}
            </Button>
          )}
          <Button variant="secondary" onClick={copy}>
            {copied ? "Copied" : "Copy bug text"}
          </Button>
          {!canFile && (
            <span className="text-xs text-slate-500">
              {noProject ? "Create the Kinetic MainServer project first." : "Only QA or an admin can file bugs; copy the text instead."}
            </span>
          )}
        </div>
        {result && (
          <p className={`mt-2 text-xs ${result.ok ? "text-brand-fg" : "text-red-700"}`}>
            {result.text}{" "}
            {result.href && (
              <Link href={result.href} className="font-medium underline">
                Open the bug
              </Link>
            )}
          </p>
        )}
        <p className="mt-2 text-[11px] text-slate-400">
          One bug per failure point, version and house: filing the same three again opens the existing bug. Severity {e.severity} files as{" "}
          {renderBug(catalog, e).severity}.
        </p>
      </div>
    </Card>
  );
}
