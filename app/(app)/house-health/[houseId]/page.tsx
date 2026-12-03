import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { requireProfile, getUserPlatform } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { Badge, Card, PageHeader } from "@/components/ui";
import LocalTime from "@/components/LocalTime";
import AppWarningsSection from "@/components/AppWarningsSection";
import HouseTimeline, { type StripBucket } from "@/components/HouseTimeline";
import { loadWarningCards } from "@/lib/app-warning-cards";
import { canSeeFailurePoints } from "@/lib/failure-points";
import { HOUSE_COLUMNS, STATUS_LABEL, houseStatus, type HouseRow, type HouseStatus } from "@/lib/house-monitor";

export const dynamic = "force-dynamic";

const ROWS = [
  { key: "online", label: "Reporting" },
  { key: "running", label: "MainServer" },
  { key: "fix_up", label: "FIX session" },
  { key: "db_link", label: "DB link (4072)" },
];
const TONE: Record<HouseStatus, "slate" | "green" | "amber" | "red" | "violet" | "blue"> = {
  revoked: "slate",
  approval: "amber",
  never: "blue",
  silent: "violet",
  critical: "red",
  warning: "amber",
  ok: "green",
};
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

/** One house (migration 0083): its open failure points, the last 24 hours, 30 days, and its readings. */
export default async function HousePage({ params }: { params: Promise<{ houseId: string }> }) {
  const { houseId } = await params;
  const { userId } = await requireProfile();
  if (!canSeeFailurePoints(await getUserPlatform())) redirect("/dashboard");
  if (!/^[0-9a-f-]{36}$/i.test(houseId)) notFound();
  const supabase = await createClient();
  const { data } = await supabase.from("houses").select(HOUSE_COLUMNS).eq("id", houseId).maybeSingle();
  if (!data) notFound();
  const h = data as unknown as HouseRow;
  const since30 = new Date(Date.now() - 30 * 86400_000).toISOString();
  const [cards, { data: tl }, { data: hist }] = await Promise.all([
    loadWarningCards(supabase, { userId, sources: [`house:${h.id}`, `house:${h.id}:silent`, `house:${h.id}:deploy`] }),
    supabase.rpc("house_timeline", { p_house: h.id, p_hours: 24, p_bucket_minutes: 10 }),
    supabase.from("house_history").select("*").eq("house_id", h.id).gte("hour", since30).order("hour"),
  ]);
  const status = houseStatus(h, cards.items.filter((w) => w.active));

  // last 24 h in 10-minute buckets, gaps included
  const step = 10 * 60_000;
  const end = Math.floor(Date.now() / step) * step;
  const byAt = new Map((tl ?? []).map((b) => [new Date(b.bucket).getTime(), b]));
  const day: StripBucket[] = [];
  for (let t = end - 143 * step; t <= end; t += step) {
    const b = byAt.get(t);
    day.push({
      at: new Date(t).toISOString(),
      samples: b?.samples ?? 0,
      values: { online: b?.samples ? 100 : null, running: num(b?.running), fix_up: num(b?.fix_up), db_link: num(b?.db_link) },
      extra: {
        branches: b?.branches == null ? "?" : String(b.branches),
        "disk free": b?.disk == null ? "?" : `${b.disk}%`,
        "clock off": b?.offset_ms == null ? "?" : `${(Number(b.offset_ms) / 1000).toFixed(1)} s`,
      },
    });
  }
  // 30 days, one cell per day (UTC): the hourly roll-ups averaged
  const days = new Map<string, { samples: number; hours: number; running: number[]; fix: number[]; db: number[] }>();
  for (const r of hist ?? []) {
    const d = String(r.hour).slice(0, 10);
    const e = days.get(d) ?? { samples: 0, hours: 0, running: [], fix: [], db: [] };
    e.samples += r.samples;
    e.hours += 1;
    if (r.running_pct != null) e.running.push(Number(r.running_pct));
    if (r.fix_up_pct != null) e.fix.push(Number(r.fix_up_pct));
    if (r.db_link_pct != null) e.db.push(Number(r.db_link_pct));
    days.set(d, e);
  }
  const month: StripBucket[] = [];
  for (let i = 29; i >= 0; i--) {
    const d = new Date(Date.now() - i * 86400_000).toISOString().slice(0, 10);
    const e = days.get(d);
    month.push({
      at: `${d}T00:00:00.000Z`,
      samples: e?.samples ?? 0,
      values: { online: e ? (e.hours / 24) * 100 : null, running: avg(e?.running ?? []), fix_up: avg(e?.fix ?? []), db_link: avg(e?.db ?? []) },
    });
  }

  const readings = Object.entries(h.last_state ?? {}).sort(([a], [b]) => a.localeCompare(b));
  return (
    <div>
      <PageHeader
        title={h.name}
        subtitle={`Kinetic house${h.host ? ` · ${h.host}` : ""} · MainServer ${h.mainserver_version ?? "?"} · agent ${h.agent_version ?? "?"}`}
      />
      <p className="mb-4 text-sm">
        <Link href="/house-health" className="text-brand-fg hover:underline">
          ← All houses
        </Link>
      </p>
      <Card className="mb-6 p-4 text-sm">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <Badge tone={TONE[status]}>{STATUS_LABEL[status]}</Badge>
          <span className="text-slate-600">
            Last push <LocalTime value={h.last_seen_at} />
          </span>
          {h.silent_since ? (
            <span className="text-violet-700">
              not reporting since <LocalTime value={h.silent_since} />
            </span>
          ) : null}
          {h.dropped_samples ? <span className="text-amber-700">{h.dropped_samples} samples dropped from a full outbox</span> : null}
          {h.expected_user ? <span className="text-slate-500">runs as {h.expected_user}</span> : null}
          <span className="text-slate-500">key {h.key_prefix}…</span>
        </div>
      </Card>

      {cards.items.length ? (
        <AppWarningsSection items={cards.items} apps={cards.apps} userId={userId} emailPrefs={cards.emailPrefs} scope="houses" />
      ) : (
        <p className="mb-6 text-sm text-slate-600">No failure point open on this house.</p>
      )}

      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Last 24 hours</h2>
        <Card className="p-3">
          <HouseTimeline rows={ROWS} buckets={day} caption="10-minute buckets" />
        </Card>
      </section>
      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Last 30 days</h2>
        <Card className="p-3">
          <HouseTimeline rows={ROWS} buckets={month} caption="one cell per day (UTC); Reporting = share of hours with samples" />
        </Card>
      </section>
      <section className="mb-8">
        <h2 className="mb-2 text-sm font-semibold text-slate-700">Newest readings</h2>
        {readings.length ? (
          <Card className="overflow-x-auto p-3">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-0.5 text-xs sm:grid-cols-[auto_1fr_auto_1fr]">
              {readings.map(([k, v]) => (
                <div key={k} className="contents">
                  <dt className="font-mono text-slate-500">{k}</dt>
                  <dd className="text-slate-800">{v === null ? "? (not collected)" : String(v)}</dd>
                </div>
              ))}
            </dl>
            <p className="mt-2 text-xs text-slate-500">
              Sampled <LocalTime value={h.last_sample_at} /> (house clock). Reading names: cats-infra reference/failure-points.json, monitorSignals.
            </p>
          </Card>
        ) : (
          <p className="text-sm text-slate-600">Nothing received yet.</p>
        )}
      </section>
    </div>
  );
}
