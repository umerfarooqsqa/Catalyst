"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Badge, Button, Card, EmptyState } from "@/components/ui";
import LocalTime from "@/components/LocalTime";
import { approveHouse, rejectHouse, revokeHouse } from "@/app/(app)/house-health/actions";
import { STATUS_LABEL, houseStatus, reading, type HouseRow, type HouseStatus } from "@/lib/house-monitor";

type HouseCard = { id: string; house_id: string; severity: string; title: string };

const STATUS_TONE: Record<HouseStatus, "slate" | "green" | "amber" | "red" | "violet" | "blue"> = {
  revoked: "slate",
  approval: "amber",
  never: "blue",
  silent: "violet",
  critical: "red",
  warning: "amber",
  ok: "green",
};

/** Houses whose agent asked to be monitored. Approving makes the key the agent made itself the house's key. */
function Approvals({ houses }: { houses: HouseRow[] }) {
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();
  if (!houses.length) return null;
  const act = (fn: (id: string) => Promise<{ error?: string }>, id: string) =>
    start(async () => {
      setError(null);
      const r = await fn(id);
      if (r.error) setError(r.error);
    });
  return (
    <Card className="mb-4 border-amber-300 bg-amber-50 p-3 text-sm">
      <p className="font-semibold text-amber-900">Waiting for approval</p>
      <p className="mt-1 text-xs text-amber-900">
        The House Monitor was installed on these PCs and asked to report. Approve the ones Muhib installed; until then their readings wait on
        the PC. Reject anything you don&apos;t recognise.
      </p>
      <ul className="mt-2 divide-y divide-amber-200">
        {houses.map((h) => (
          <li key={h.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
            <span className="font-medium text-slate-900">{h.name}</span>
            <span className="text-xs text-slate-600">
              {h.enrolled && !h.approved_at ? "new house" : h.last_seen_at ? "reinstalled: replaces its current PC" : "registered house"}
              {h.pending_host ? <> · PC {h.pending_host}</> : null} · asked <LocalTime value={h.pending_at} />
            </span>
            <span className="ml-auto flex gap-2">
              <Button disabled={busy} onClick={() => act(approveHouse, h.id)}>
                Approve
              </Button>
              <Button variant="secondary" disabled={busy} onClick={() => act(rejectHouse, h.id)}>
                Reject
              </Button>
            </span>
          </li>
        ))}
      </ul>
      {error ? <p className="mt-1 text-xs text-red-700">{error}</p> : null}
    </Card>
  );
}

function HouseActions({ h }: { h: HouseRow }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
      {h.revoked_at ? null : confirm ? (
        <>
          <button
            type="button"
            disabled={pending}
            className="font-medium text-red-700 hover:underline disabled:opacity-50"
            onClick={() =>
              start(async () => {
                const r = await revokeHouse(h.id);
                if (r.error) setError(r.error);
                setConfirm(false);
              })
            }
          >
            Confirm revoke
          </button>
          <button type="button" className="text-slate-500 hover:underline" onClick={() => setConfirm(false)}>
            Cancel
          </button>
        </>
      ) : (
        <button type="button" className="font-medium text-red-700 hover:underline" onClick={() => setConfirm(true)}>
          Revoke
        </button>
      )}
      {error ? <span className="text-red-700">{error}</span> : null}
    </div>
  );
}

export default function HouseHealth({
  houses,
  cards,
  canManage,
  hasProject,
  rulesVersion,
  silentMinutes,
}: {
  houses: HouseRow[];
  cards: HouseCard[];
  canManage: boolean;
  hasProject: boolean;
  rulesVersion: string | null;
  silentMinutes: number;
}) {
  const now = Date.now();
  const rows = houses.map((h) => {
    const open = cards.filter((c) => c.house_id === h.id);
    return { h, open, status: houseStatus(h, open, now) };
  });
  const order: HouseStatus[] = ["silent", "critical", "warning", "approval", "never", "ok", "revoked"];
  rows.sort((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.h.name.localeCompare(b.h.name));

  return (
    <div>
      {!hasProject ? (
        <Card className="mb-4 border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          There is no Kinetic MainServer project yet. Create it on <Link href="/failure-points" className="underline">Failure points</Link> first: house cards and bugs go there.
        </Card>
      ) : null}
      {!rulesVersion ? (
        <Card className="mb-4 border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
          The failure-point rules are not loaded, so houses report but nothing is raised. Run supabase/seed/fp_catalog_load.sql in the SQL editor.
        </Card>
      ) : null}
      {canManage ? <Approvals houses={houses.filter((h) => h.pending_at)} /> : null}
      {canManage ? (
        <Card className="mb-4 p-3 text-xs text-slate-600">
          <span className="font-medium text-slate-800">Adding a house:</span> on the house, signed in as the Windows user that runs MainServer, run{" "}
          <code className="rounded bg-slate-100 px-1">Setup-House.ps1 -House &quot;&lt;name&gt;&quot;</code> from kinetic-mainserver{" "}
          <code className="rounded bg-slate-100 px-1">ops\monitor</code>. It appears above for approval within a minute. No key to copy.
        </Card>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title="No houses yet">Install the House Monitor on a house (Setup-House.ps1); it asks to be approved here.</EmptyState>
      ) : (
        <Card className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-sm">
            <thead className="bg-grid-head text-xs text-slate-600">
              <tr>
                <th className="px-3 py-2 font-medium">House</th>
                <th className="px-3 py-2 font-medium">Status</th>
                <th className="px-3 py-2 font-medium">Last push</th>
                <th className="px-3 py-2 font-medium">MainServer</th>
                <th className="px-3 py-2 font-medium">FIX</th>
                <th className="px-3 py-2 font-medium">Branches</th>
                <th className="px-3 py-2 font-medium">DB link</th>
                <th className="px-3 py-2 font-medium">Disk free</th>
                <th className="px-3 py-2 font-medium">Clock</th>
                <th className="px-3 py-2 font-medium">Firewall</th>
                <th className="px-3 py-2 font-medium">Agent</th>
                {canManage ? <th className="px-3 py-2" /> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map(({ h, open, status }) => {
                const s = h.last_state ?? {};
                const fw = s["firewall.blocking"] ? `blocking ${s["firewall.blocking"]}` : reading(s["firewall.changed"], "changed", "ok");
                return (
                  <tr key={h.id} className="border-t border-grid-line align-top">
                    <td className="px-3 py-2">
                      <Link href={`/house-health/${h.id}`} className="font-medium text-brand-fg hover:underline">
                        {h.name}
                      </Link>
                      {h.host ? <div className="text-xs text-slate-500">{h.host}</div> : null}
                    </td>
                    <td className="px-3 py-2">
                      <Badge tone={STATUS_TONE[status]}>{STATUS_LABEL[status]}</Badge>
                      {open.length ? <div className="mt-1 text-xs text-slate-600">{open.length} open</div> : null}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      <LocalTime value={h.last_seen_at} />
                      {status === "silent" ? <div className="text-violet-700">over {silentMinutes} min ago</div> : null}
                    </td>
                    <td className="px-3 py-2 text-xs">{h.mainserver_version ?? "?"}</td>
                    <td className="px-3 py-2 text-xs">{reading(s["fix.connected"])}</td>
                    <td className="px-3 py-2 text-xs">{reading(s["branches.connected"])}</td>
                    <td className="px-3 py-2 text-xs">{reading(s["db.link"])}</td>
                    <td className="px-3 py-2 text-xs">{s["disk.min_free_pct"] == null ? "?" : `${s["disk.min_free_pct"]}%`}</td>
                    <td className="px-3 py-2 text-xs">{h.clock_offset_ms == null ? "?" : `${(h.clock_offset_ms / 1000).toFixed(1)} s`}</td>
                    <td className="px-3 py-2 text-xs">{fw}</td>
                    <td className="px-3 py-2 text-xs">{h.agent_version ?? "?"}</td>
                    {canManage ? (
                      <td className="px-3 py-2">
                        <HouseActions h={h} />
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </Card>
      )}
      <p className="mt-2 text-xs text-slate-500">
        &quot;?&quot; means the agent could not collect it (metrics off, no access), never &quot;healthy&quot;. A house with no internet shows as not
        reporting; what it buffered arrives when it reconnects. Rules as of {rulesVersion ?? "—"}.
      </p>
    </div>
  );
}
