"use client";

import Link from "next/link";
import { useState } from "react";
import { Badge, Button, Card, Input, Select } from "@/components/ui";
import { fmtDateTime } from "@/lib/format";

export type NetworkCheck = {
  id: string;
  label: string;
  value: number | boolean | null;
  limit: number | boolean | null;
  unit: string;
  ok: boolean;
  level: "fail" | "warn";
};
type Scenario = {
  scenario: string;
  survived?: boolean;
  relogin?: boolean;
  offline_shown?: boolean;
  offline_text?: string | null;
  prices_checked?: boolean;
  prices_back_s?: number | null;
  price_gap_s?: number | null;
  reconnect_s?: number | null;
  reconnect_by?: string | null;
  network_up_s?: number | null;
};
type Background = {
  attributed?: string;
  foreground_kb_per_min?: number;
  background_kb_per_min?: number;
  background_connections?: number;
  background_hosts?: Record<string, { total: number }>;
};
export type NetworkRunRow = {
  id: string;
  run_id: string;
  suite: string;
  verdict: string;
  version: string | null;
  ran_at: string | null;
  test_result: string | null;
  checks: NetworkCheck[];
  metrics: { scenarios?: Scenario[]; background?: Background };
  hosts: { attributed?: boolean; trackers?: string[]; new?: string[] };
  details: { latency?: { matched?: boolean; total_ms?: number }[]; reason?: string | null; error?: string | null; start_gate_skipped?: string | null };
};

const SUITE: Record<string, string> = { market_depth: "Market Depth", recovery: "Bad network", background: "Background data" };
const VERDICT_TONE: Record<string, "green" | "amber" | "red" | "slate"> = { pass: "green", warn: "amber", fail: "red", skipped: "slate" };
const SCENARIO: Record<string, string> = {
  blip: "3 s drop",
  outage: "60 s outage",
  airplane: "Airplane mode",
  handover: "Wi-Fi → mobile",
  wifi_back: "Mobile → Wi-Fi",
};

const val = (v: unknown, unit: string) =>
  v === null || v === undefined ? "never" : v === true ? "yes" : v === false ? "no" : `${v}${unit ? ` ${unit}` : ""}`;
const kb = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(1)} KB`);

/**
 * The project's network-test runs (migration 0080) on its Automation tab: the latest verdict per suite,
 * then each run with its checks against the limits, the bad-network scenarios, background data use and
 * the hosts flagged. A failed check can be filed as a bug (QA/admin), once.
 */
export default function NetworkRuns({
  projectId,
  runs,
  filed,
  canFile,
}: {
  projectId: string;
  runs: NetworkRunRow[];
  filed: Record<string, string>; // automation_key -> bug id
  canFile: boolean;
}) {
  const [open, setOpen] = useState<string | null>(runs[0]?.id ?? null);
  const [bugs, setBugs] = useState(filed);
  const latest = Object.keys(SUITE)
    .map((s) => runs.find((r) => r.suite === s))
    .filter((r): r is NetworkRunRow => !!r);

  return (
    <div id="network" className="scroll-mt-4">
    <Card className="p-4">
      <h2 className="text-sm font-semibold text-slate-700">🌐 Network tests</h2>
      <p className="mt-0.5 text-xs text-slate-500">
        Run on the tester&apos;s phone from the aktrade Control Center (or on a schedule) while its traffic is captured,
        without decrypting anything. <b>Market Depth</b>: tap-to-feed time. <b>Bad network</b>: drops, an outage,
        airplane mode and Wi-Fi/mobile handover. <b>Background data</b>: data used idle and in the background, trackers,
        new hosts. Every number is checked against the runner&apos;s limits; a failed limit also shows in My Queue (App
        health) until a later run passes it.
      </p>
      {runs.length === 0 ? (
        <p className="mt-3 text-sm text-slate-500">No network test for this project yet.</p>
      ) : (
        <>
          <div className="mt-3 flex flex-wrap gap-2">
            {latest.map((r) => (
              <button
                key={r.id}
                type="button"
                onClick={() => setOpen(r.id)}
                className="rounded-md border border-grid-line px-2.5 py-1.5 text-left text-xs hover:bg-grid-head"
              >
                <div className="font-medium text-slate-700">{SUITE[r.suite]}</div>
                <div className="mt-0.5 flex items-center gap-1.5">
                  <Badge tone={VERDICT_TONE[r.verdict] ?? "slate"}>{r.verdict}</Badge>
                  <span className="text-slate-500" suppressHydrationWarning>
                    {fmtDateTime(r.ran_at)}
                  </span>
                </div>
              </button>
            ))}
          </div>
          <div className="mt-3 overflow-x-auto">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="border-b border-grid-line text-left text-xs text-slate-500">
                  <th className="px-2 py-1.5 font-medium">When</th>
                  <th className="px-2 py-1.5 font-medium">Suite</th>
                  <th className="px-2 py-1.5 font-medium">Version</th>
                  <th className="px-2 py-1.5 font-medium">Verdict</th>
                  <th className="px-2 py-1.5 font-medium">Over the limit</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const bad = (r.checks ?? []).filter((c) => !c.ok);
                  const isOpen = open === r.id;
                  return [
                    <tr
                      key={r.id}
                      onClick={() => setOpen(isOpen ? null : r.id)}
                      className="cursor-pointer border-b border-grid-line/60 hover:bg-grid-head/60"
                    >
                      <td className="px-2 py-1.5 text-slate-600" suppressHydrationWarning>
                        {isOpen ? "▾" : "▸"} {fmtDateTime(r.ran_at)}
                      </td>
                      <td className="px-2 py-1.5">{SUITE[r.suite] ?? r.suite}</td>
                      <td className="px-2 py-1.5">{r.version ? `v${r.version}` : "—"}</td>
                      <td className="px-2 py-1.5">
                        <Badge tone={VERDICT_TONE[r.verdict] ?? "slate"}>{r.verdict}</Badge>
                      </td>
                      <td className="px-2 py-1.5 text-xs text-slate-600">
                        {bad.length ? bad.map((c) => c.label).join(", ") : r.details?.reason ? r.details.reason.slice(0, 80) : "—"}
                      </td>
                    </tr>,
                    isOpen && (
                      <tr key={`${r.id}-d`} className="border-b border-grid-line/60 bg-grid-head/30">
                        <td colSpan={5} className="px-3 py-2">
                          <RunDetail
                            projectId={projectId}
                            run={r}
                            bugs={bugs}
                            canFile={canFile}
                            onFiled={(key, id) => setBugs((b) => ({ ...b, [key]: id }))}
                          />
                        </td>
                      </tr>
                    ),
                  ];
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
    </div>
  );
}

function RunDetail({
  projectId,
  run,
  bugs,
  canFile,
  onFiled,
}: {
  projectId: string;
  run: NetworkRunRow;
  bugs: Record<string, string>;
  canFile: boolean;
  onFiled: (key: string, bugId: string) => void;
}) {
  const [filing, setFiling] = useState<string | null>(null);
  const m = run.metrics ?? {};
  const h = run.hosts ?? {};
  const d = run.details ?? {};
  return (
    <div className="space-y-2 text-xs text-slate-700">
      {(run.checks ?? []).length > 0 && (
        <table className="w-full text-xs">
          <thead>
            <tr className="text-left text-slate-500">
              <th className="py-1 pr-2 font-medium">Check</th>
              <th className="py-1 pr-2 font-medium">Measured</th>
              <th className="py-1 pr-2 font-medium">Limit</th>
              <th className="py-1 pr-2 font-medium" />
              <th className="py-1 font-medium" />
            </tr>
          </thead>
          <tbody>
            {run.checks.map((c) => {
              const key = `network:${run.run_id}:${c.id}`;
              return [
                <tr key={c.id}>
                  <td className="py-1 pr-2">{c.label}</td>
                  <td className="py-1 pr-2">{val(c.value, c.unit)}</td>
                  <td className="py-1 pr-2">{val(c.limit, c.unit)}</td>
                  <td className="py-1 pr-2">
                    <Badge tone={c.ok ? "green" : c.level === "fail" ? "red" : "amber"}>
                      {c.ok ? "ok" : c.level === "fail" ? "over" : "warn"}
                    </Badge>
                  </td>
                  <td className="py-1 text-right">
                    {!c.ok &&
                      (bugs[key] ? (
                        <Link href={`/bugs/${bugs[key]}`} className="font-medium text-brand hover:underline">
                          Bug filed →
                        </Link>
                      ) : (
                        canFile && (
                          <button
                            type="button"
                            className="font-medium text-brand hover:underline"
                            onClick={() => setFiling(filing === c.id ? null : c.id)}
                          >
                            File as bug
                          </button>
                        )
                      ))}
                  </td>
                </tr>,
                filing === c.id && (
                  <tr key={`${c.id}-f`}>
                    <td colSpan={5}>
                      <FileBug
                        projectId={projectId}
                        run={run}
                        check={c}
                        onDone={(id) => {
                          onFiled(key, id);
                          setFiling(null);
                        }}
                      />
                    </td>
                  </tr>
                ),
              ];
            })}
          </tbody>
        </table>
      )}
      {(m.scenarios ?? []).map((sc, i) => (
        <div key={i}>
          <b>{SCENARIO[sc.scenario] ?? sc.scenario}</b>:{" "}
          {[
            sc.price_gap_s !== undefined && sc.price_gap_s !== null ? `longest price gap ${sc.price_gap_s} s` : null,
            sc.prices_checked ? `prices back ${val(sc.prices_back_s, "s")}` : sc.scenario !== "handover" ? "prices not checked (market closed)" : null,
            sc.reconnect_s !== undefined ? `reconnected to its servers ${val(sc.reconnect_s, "s")}${sc.reconnect_by ? ` (${sc.reconnect_by})` : ""}` : null,
            sc.network_up_s !== undefined ? `phone online again ${val(sc.network_up_s, "s")}` : null,
            sc.survived === false ? "the app crashed or left the screen" : null,
            sc.relogin ? "had to log in again" : null,
            sc.offline_text ? `showed “${sc.offline_text}”` : sc.offline_shown === false ? "showed no offline message" : null,
          ]
            .filter(Boolean)
            .join(" · ")}
        </div>
      ))}
      {m.background && (
        <div>
          <b>Background data</b> ({m.background.attributed}): in front {m.background.foreground_kb_per_min} KB/min, in the
          background {m.background.background_kb_per_min} KB/min, {m.background.background_connections ?? 0} new
          connections while in the background.
          {m.background.background_hosts && Object.keys(m.background.background_hosts).length > 0 && (
            <>
              {" "}
              Background hosts:{" "}
              {Object.entries(m.background.background_hosts)
                .sort((a, b) => b[1].total - a[1].total)
                .slice(0, 8)
                .map(([host, v]) => `${host} ${kb(v.total)}`)
                .join(", ")}
            </>
          )}
        </div>
      )}
      {(h.trackers ?? []).length > 0 && <div className="text-amber-800">Trackers: {h.trackers!.join(", ")}</div>}
      {(h.new ?? []).length > 0 && <div className="text-amber-800">Hosts never seen before for this app: {h.new!.join(", ")}</div>}
      {h.attributed === false && (
        <div className="text-slate-500">Packets weren&apos;t tagged with their app, so trackers and new hosts weren&apos;t judged.</div>
      )}
      {d.error && <div className="text-red-700">Error: {d.error}</div>}
      {d.start_gate_skipped && <div className="text-slate-500">Start gate skipped on the runner: {d.start_gate_skipped}</div>}
      <div className="text-slate-400">Run {run.run_id} · test {run.test_result ?? "—"}</div>
    </div>
  );
}

function FileBug({
  projectId,
  run,
  check,
  onDone,
}: {
  projectId: string;
  run: NetworkRunRow;
  check: NetworkCheck;
  onDone: (bugId: string) => void;
}) {
  const [title, setTitle] = useState(
    `${SUITE[run.suite] ?? "Network"}: ${check.label} ${val(check.value, check.unit)} (limit ${val(check.limit, check.unit)})`,
  );
  const [severity, setSeverity] = useState(check.id === "app_survived" ? "critical" : "major");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  async function file() {
    setBusy(true);
    setErr(null);
    const description =
      `Found by the network test (${SUITE[run.suite] ?? run.suite}, run ${run.run_id}${run.version ? `, version ${run.version}` : ""}).\n` +
      `${check.label}: measured ${val(check.value, check.unit)}, limit ${val(check.limit, check.unit)}.`;
    const res = await fetch(`/api/projects/${projectId}/network/${run.id}/file-bug`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ check: check.id, title, severity, description }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) return setErr(data.error ?? "Could not file the bug");
    onDone(data.bug_id);
  }
  return (
    <div className="my-1 flex flex-wrap items-center gap-2 rounded-md border border-grid-line bg-white p-2">
      <Input value={title} onChange={(e) => setTitle(e.target.value)} className="min-w-[16rem] flex-1 py-1 text-xs" />
      <Select value={severity} onChange={(e) => setSeverity(e.target.value)} className="py-1 text-xs">
        {["critical", "major", "minor", "trivial"].map((s) => (
          <option key={s} value={s}>
            {s}
          </option>
        ))}
      </Select>
      <Button onClick={file} disabled={busy || !title.trim()}>
        {busy ? "Filing…" : "File bug"}
      </Button>
      {err && <span className="text-red-700">{err}</span>}
    </div>
  );
}
