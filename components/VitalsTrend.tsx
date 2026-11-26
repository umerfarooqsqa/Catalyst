/**
 * Google Play crash and ANR rates over time (app_vitals_history, 0081), one small chart per rate
 * (two measures, two charts: never one chart with two scales). Each draws the daily
 * user-perceived 28-day rate against Google's bad-behaviour threshold, which is a labelled
 * reference line. Hovering a day shows its value and users; a table view lists every day.
 * Server-rendered SVG: no client code.
 */
export type TrendPoint = { day: string; rate: number; users: number | null };
export type TrendSeries = { metric: string; label: string; limit: number; points: TrendPoint[] };

const W = 360;
const H = 150;
const PAD = { l: 44, r: 12, t: 14, b: 22 };
const pct = (v: number, d = 2) => `${(v * 100).toFixed(d)}%`;
const shortDay = (d: string) => {
  const [, m, day] = d.split("-");
  return `${Number(day)} ${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][Number(m) - 1]}`;
};

function Chart({ s }: { s: TrendSeries }) {
  const pts = [...s.points].sort((a, b) => a.day.localeCompare(b.day));
  if (pts.length === 0) {
    return (
      <div className="flex h-[150px] items-center justify-center rounded-md border border-dashed border-slate-300 text-xs text-slate-500">
        No {s.label.toLowerCase()} history yet
      </div>
    );
  }
  const top = Math.max(s.limit * 1.25, ...pts.map((p) => p.rate)) || 0.01;
  const x = (i: number) => PAD.l + (pts.length === 1 ? (W - PAD.l - PAD.r) / 2 : (i / (pts.length - 1)) * (W - PAD.l - PAD.r));
  const y = (v: number) => PAD.t + (1 - v / top) * (H - PAD.t - PAD.b);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.rate).toFixed(1)}`).join(" ");
  const last = pts[pts.length - 1];
  const over = last.rate >= s.limit;
  const ticks = [0, top / 2, top];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full" role="img" aria-label={`${s.label}, last ${pts.length} days`}>
      {ticks.map((t) => (
        <g key={t}>
          <line x1={PAD.l} x2={W - PAD.r} y1={y(t)} y2={y(t)} stroke="#e5e7eb" strokeWidth="1" />
          <text x={PAD.l - 6} y={y(t) + 3} textAnchor="end" fontSize="9" fill="#6b7280">
            {pct(t, 1)}
          </text>
        </g>
      ))}
      {/* Google's threshold: the reference this chart is read against */}
      <line x1={PAD.l} x2={W - PAD.r} y1={y(s.limit)} y2={y(s.limit)} stroke="#dc2626" strokeWidth="1.5" strokeDasharray="5 4" />
      <text x={W - PAD.r} y={y(s.limit) - 4} textAnchor="end" fontSize="9" fill="#b91c1c">
        Google limit {pct(s.limit)}
      </text>
      <path d={line} fill="none" stroke="#2563eb" strokeWidth="2" strokeLinejoin="round" strokeLinecap="round" />
      {pts.map((p, i) => (
        <g key={p.day}>
          {/* wide invisible hit target per day, with its value */}
          <rect x={x(i) - 6} y={PAD.t} width="12" height={H - PAD.t - PAD.b} fill="transparent">
            <title>{`${shortDay(p.day)}: ${pct(p.rate, 3)}${p.users ? ` · ${p.users.toLocaleString()} users` : ""}`}</title>
          </rect>
        </g>
      ))}
      <circle cx={x(pts.length - 1)} cy={y(last.rate)} r="4" fill={over ? "#dc2626" : "#2563eb"} stroke="#fff" strokeWidth="2" />
      <text x={PAD.l} y={H - 6} fontSize="9" fill="#6b7280">
        {shortDay(pts[0].day)}
      </text>
      <text x={W - PAD.r} y={H - 6} textAnchor="end" fontSize="9" fill="#6b7280">
        {shortDay(last.day)}
      </text>
    </svg>
  );
}

export default function VitalsTrend({ series, note }: { series: TrendSeries[]; note?: string }) {
  return (
    <div>
      <div className="grid gap-4 sm:grid-cols-2">
        {series.map((s) => {
          const pts = [...s.points].sort((a, b) => a.day.localeCompare(b.day));
          const last = pts[pts.length - 1];
          const over = last && last.rate >= s.limit;
          return (
            <div key={s.metric}>
              <div className="mb-1 flex items-baseline justify-between gap-2">
                <h3 className="text-sm font-semibold text-slate-800">{s.label}</h3>
                {last && (
                  <span className="text-sm text-slate-700">
                    {pct(last.rate)}{" "}
                    <span className={over ? "font-medium text-red-700" : "text-slate-500"}>
                      {over ? "⚠ over the limit" : "✓ under the limit"}
                    </span>
                  </span>
                )}
              </div>
              <Chart s={s} />
            </div>
          );
        })}
      </div>
      {note && <p className="mt-1 text-xs text-slate-500">{note}</p>}
      <details className="mt-2 text-xs">
        <summary className="cursor-pointer text-slate-600">Show as a table</summary>
        <table className="mt-2 w-full max-w-md text-left">
          <thead>
            <tr className="text-slate-500">
              <th className="py-1 pr-3 font-medium">Day</th>
              {series.map((s) => (
                <th key={s.metric} className="py-1 pr-3 font-medium">
                  {s.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {[...new Set(series.flatMap((s) => s.points.map((p) => p.day)))]
              .sort()
              .reverse()
              .map((d) => (
                <tr key={d} className="border-t border-slate-100">
                  <td className="py-0.5 pr-3">{d}</td>
                  {series.map((s) => {
                    const p = s.points.find((x) => x.day === d);
                    return (
                      <td key={s.metric} className="py-0.5 pr-3">
                        {p ? pct(p.rate, 3) : "—"}
                      </td>
                    );
                  })}
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </div>
  );
}
