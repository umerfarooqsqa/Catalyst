/**
 * A house's recent history (House Monitor, 0083) as status strips: one row per reading, one cell per
 * time bucket, coloured by the share of samples in which it was up. Grey = no sample (the house
 * wasn't reporting, or the reading wasn't collected). Hover a cell for its numbers; a table view
 * lists every bucket. Server-rendered SVG: no client code.
 */
export type StripBucket = {
  at: string; // bucket start, ISO
  samples: number;
  values: Record<string, number | null>; // percent up (0-100), or null when not collected
  extra?: Record<string, string>; // shown in the hover text and the table
};
export type StripRow = { key: string; label: string };

const W = 720;
const ROW_H = 18;
const GAP = 6;
const LABEL_W = 120;

function tone(v: number | null | undefined, samples: number) {
  if (!samples || v === null || v === undefined) return "#e5e7eb";
  if (v >= 99) return "#16a34a";
  if (v >= 50) return "#f59e0b";
  return "#dc2626";
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n: number) => String(n).padStart(2, "0");
const fmt = (iso: string) => {
  const d = new Date(iso);
  return `${two(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${two(d.getUTCHours())}:${two(d.getUTCMinutes())} UTC`;
};

export default function HouseTimeline({ rows, buckets, caption }: { rows: StripRow[]; buckets: StripBucket[]; caption: string }) {
  const n = Math.max(buckets.length, 1);
  const cw = (W - LABEL_W) / n;
  const H = rows.length * (ROW_H + GAP) + 16;
  const extraKeys = buckets[0]?.extra ? Object.keys(buckets[0].extra) : [];
  return (
    <div>
      <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={caption}>
        {rows.map((r, ri) => {
          const y = ri * (ROW_H + GAP);
          return (
            <g key={r.key}>
              <text x={0} y={y + ROW_H - 5} fontSize="11" fill="#334155">
                {r.label}
              </text>
              {buckets.map((b, i) => {
                const v = b.values[r.key];
                const extra = b.extra ? Object.entries(b.extra).map(([k, x]) => ` · ${k} ${x}`).join("") : "";
                const what = !b.samples ? "no samples" : v === null || v === undefined ? "not collected" : `${Math.round(v)}% up`;
                return (
                  <rect key={b.at} x={LABEL_W + i * cw} y={y} width={Math.max(cw - 0.5, 0.5)} height={ROW_H} fill={tone(v, b.samples)}>
                    <title>{`${fmt(b.at)} · ${r.label}: ${what} · ${b.samples} samples${extra}`}</title>
                  </rect>
                );
              })}
            </g>
          );
        })}
        {buckets.length ? (
          <>
            <text x={LABEL_W} y={H - 2} fontSize="9" fill="#6b7280">
              {fmt(buckets[0].at)}
            </text>
            <text x={W} y={H - 2} textAnchor="end" fontSize="9" fill="#6b7280">
              {fmt(buckets[buckets.length - 1].at)}
            </text>
          </>
        ) : null}
      </svg>
      <p className="mt-1 flex flex-wrap gap-3 text-xs text-slate-500">
        <span><span className="mr-1 inline-block h-2 w-3 bg-green-600 align-middle" />up</span>
        <span><span className="mr-1 inline-block h-2 w-3 bg-amber-500 align-middle" />up part of the time</span>
        <span><span className="mr-1 inline-block h-2 w-3 bg-red-600 align-middle" />down</span>
        <span><span className="mr-1 inline-block h-2 w-3 bg-gray-200 align-middle" />no sample / not collected</span>
        <span>{caption}</span>
      </p>
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-slate-600">Show as a table</summary>
        <div className="max-h-80 overflow-auto">
          <table className="mt-2 w-full text-left">
            <thead>
              <tr className="text-slate-500">
                <th className="py-1 pr-3 font-medium">From (UTC)</th>
                <th className="py-1 pr-3 font-medium">Samples</th>
                {rows.map((r) => (
                  <th key={r.key} className="py-1 pr-3 font-medium">{r.label}</th>
                ))}
                {extraKeys.map((k) => (
                  <th key={k} className="py-1 pr-3 font-medium">{k}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {[...buckets]
                .reverse()
                .filter((b) => b.samples)
                .map((b) => (
                  <tr key={b.at} className="border-t border-slate-100">
                    <td className="py-0.5 pr-3">{fmt(b.at)}</td>
                    <td className="py-0.5 pr-3">{b.samples}</td>
                    {rows.map((r) => {
                      const v = b.values[r.key];
                      return <td key={r.key} className="py-0.5 pr-3">{v === null || v === undefined ? "?" : `${Math.round(v)}%`}</td>;
                    })}
                    {extraKeys.map((k) => (
                      <td key={k} className="py-0.5 pr-3">{b.extra?.[k]}</td>
                    ))}
                  </tr>
                ))}
            </tbody>
          </table>
        </div>
      </details>
    </div>
  );
}
