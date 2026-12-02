"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { Badge, Button, Card, EmptyState, Input, Label } from "@/components/ui";
import LocalTime from "@/components/LocalTime";
import { addHouse, rekeyHouse, revokeHouse } from "@/app/(app)/house-health/actions";
import { STATUS_LABEL, houseStatus, reading, type HouseRow, type HouseStatus } from "@/lib/house-monitor";

type HouseCard = { id: string; house_id: string; severity: string; title: string };

const STATUS_TONE: Record<HouseStatus, "slate" | "green" | "amber" | "red" | "violet" | "blue"> = {
  revoked: "slate",
  never: "blue",
  silent: "violet",
  critical: "red",
  warning: "amber",
  ok: "green",
};

/** The key, once, with what to run on the house. */
function KeyReveal({ name, keyText, onDone }: { name: string; keyText: string; onDone: () => void }) {
  const [copied, setCopied] = useState(false);
  return (
    <Card className="mb-4 border-amber-300 bg-amber-50 p-4 text-sm">
      <p className="font-semibold text-amber-900">Key for {name}: shown once</p>
      <p className="mt-1 text-amber-900">
        Copy it now. Catalyst keeps only its fingerprint, so it can&apos;t be shown again (make a new key if it is lost).
        It can only send readings for this house.
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-2">
        <code className="break-all rounded border border-amber-300 bg-white px-2 py-1 text-xs">{keyText}</code>
        <Button
          variant="secondary"
          onClick={() => {
            navigator.clipboard.writeText(keyText).then(() => setCopied(true), () => setCopied(false));
          }}
        >
          {copied ? "Copied" : "Copy key"}
        </Button>
      </div>
      <p className="mt-3 font-medium text-amber-900">On the house, signed in as the Windows user that runs MainServer:</p>
      <pre className="mt-1 overflow-x-auto rounded border border-amber-200 bg-white p-2 text-xs">{`cd <MainServer repo>\\ops\\monitor
powershell -ExecutionPolicy Bypass -File .\\Install-HouseMonitor.ps1 -SaveKey    # paste the key when asked
powershell -ExecutionPolicy Bypass -File .\\Install-HouseMonitor.ps1 -Test       # one sample, nothing sent
powershell -ExecutionPolicy Bypass -File .\\Install-HouseMonitor.ps1 -Install`}</pre>
      <p className="mt-2 text-xs text-amber-900">
        Needs outbound HTTPS (443) to catalyst, and MetricsHttpEnabled=true in PipelineConfig.txt for the FIX, branch and MSMQ readings.
        Runbook: cats-infra runbooks/add-a-house-to-monitoring.md.
      </p>
      <div className="mt-3">
        <Button variant="secondary" onClick={onDone}>
          I&apos;ve saved it
        </Button>
      </div>
    </Card>
  );
}

function AddHouse({ onKey }: { onKey: (name: string, key: string) => void }) {
  const [name, setName] = useState("");
  const [user, setUser] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <form
      className="flex flex-wrap items-end gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        setError(null);
        start(async () => {
          const r = await addHouse(name, user);
          if (r.error || !r.key) setError(r.error ?? "Could not add the house.");
          else {
            onKey(name.trim(), r.key);
            setName("");
            setUser("");
          }
        });
      }}
    >
      <div>
        <Label htmlFor="house-name">House</Label>
        <Input id="house-name" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. QA box" maxLength={80} required />
      </div>
      <div>
        <Label htmlFor="house-user">Windows user that runs MainServer (optional)</Label>
        <Input id="house-user" value={user} onChange={(e) => setUser(e.target.value)} placeholder="checked against the process owner" maxLength={80} />
      </div>
      <Button type="submit" disabled={pending || !name.trim()}>
        {pending ? "Adding…" : "Add house"}
      </Button>
      {error ? <p className="w-full text-sm text-red-700">{error}</p> : null}
    </form>
  );
}

function HouseActions({ h, onKey }: { h: HouseRow; onKey: (name: string, key: string) => void }) {
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-wrap items-center justify-end gap-2 text-xs">
      <button
        type="button"
        disabled={pending}
        className="font-medium text-slate-600 hover:underline disabled:opacity-50"
        onClick={() =>
          start(async () => {
            const r = await rekeyHouse(h.id);
            if (r.error || !r.key) setError(r.error ?? "Could not make a key.");
            else onKey(h.name, r.key);
          })
        }
      >
        New key
      </button>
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
  const [shown, setShown] = useState<{ name: string; key: string } | null>(null);
  const now = Date.now();
  const rows = houses.map((h) => {
    const open = cards.filter((c) => c.house_id === h.id);
    return { h, open, status: houseStatus(h, open, now) };
  });
  const order: HouseStatus[] = ["silent", "critical", "warning", "never", "ok", "revoked"];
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
      {shown ? <KeyReveal name={shown.name} keyText={shown.key} onDone={() => setShown(null)} /> : null}
      {canManage && hasProject ? (
        <Card className="mb-4 p-3">
          <AddHouse onKey={(name, key) => setShown({ name, key })} />
        </Card>
      ) : null}

      {rows.length === 0 ? (
        <EmptyState title="No houses yet">Add a house, then install the House Monitor on it with the key it gets.</EmptyState>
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
                        <HouseActions h={h} onKey={(name, key) => setShown({ name, key })} />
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
