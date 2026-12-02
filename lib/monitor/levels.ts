/**
 * How an open app warning is filed in My Queue (2026-10-27, asked by the user), and since
 * 2026-10-28 (the user's list, migration 0062) which ones are emailed:
 *  - critical: only these kinds of problem, red and still true at the last check. They (with
 *    live_bugs below) are the only warnings that ring the bell and are emailed
 *    (app_warning_is_critical in SQL holds EMAILED_KINDS; keep the two in step):
 *      A. Play policy / suspension: the app is suspended, or a serious Play Console email;
 *      B. target API compliance: Play rejects updates / hides the app on newer Android;
 *      C. crash or ANR rate over Google's limit, overall or on a phone model;
 *      D. a new crash or ANR in the live build, hitting enough users;
 *  - new_crashes (own tab since 2026-10-28, asked by the user; still emailed): D. a new crash or
 *    ANR in the live build, hitting enough users;
 *  - crashlytics (own tab since 2026-11-20, asked by the user; emailed, filed as bugs, 0075): a crash
 *    or ANR from Firebase Crashlytics new in the version QA is testing or the live one (0073);
 *  - rates (own tab since 2026-10-28, asked by the user; still emailed): C. crash or ANR rate
 *    over Google's limit, overall or on a phone model;
 *  - live_bugs (own tab since 2026-10-28, asked by the user; still emailed): F. critical bugs
 *    still open on the live version. They come from catalyst's own bugs, not from Google Play,
 *    and the card lists them;
 *  - not_critical: everything else that is still true: amber warnings, and other red ones
 *    (untested live build, version mismatch, rejected or halted release, wake locks, "checks
 *    have stopped");
 *  - negligible: nothing to act on now: the condition has cleared by itself (the card waits
 *    for someone to close it), or it is a note about the checker rather than the app (no
 *    access, Reporting API off, a release name it couldn't read).
 */
import { androidName } from "@/lib/monitor/rules";

export type WarningLevel = "critical" | "new_crashes" | "crashlytics" | "rates" | "live_bugs" | "houses" | "houses_other" | "not_critical" | "negligible";

/** emailDefault: emailed (and belled) until the person switches it (0063 app_warning_emails_on). */
export const LEVELS: { key: WarningLevel; label: string; hint: string; emailDefault: boolean }[] = [
  { key: "critical", label: "Critical", hint: "App suspended or Play policy, target API compliance.", emailDefault: true },
  { key: "new_crashes", label: "New crashes in live build", hint: "A crash or ANR first seen in the build users have now, hitting enough of them (Android vitals).", emailDefault: true },
  { key: "crashlytics", label: "Firebase Crashlytics", hint: "A crash or ANR from Firebase Crashlytics first seen in the version QA is testing (any user) or in the live version (enough users), or one that came back. Non-fatal errors are under Not critical.", emailDefault: true },
  { key: "rates", label: "Crash & ANR rates", hint: "Crash or ANR rate over Google's limit, overall or on a phone model (Android vitals, last 28 days).", emailDefault: true },
  { key: "live_bugs", label: "Critical bugs on live", hint: "Critical bugs logged in catalyst that are still open on the version users have now.", emailDefault: true },
  { key: "houses", label: "Houses", hint: "Kinetic MainServer on a client house: an S1 or S2 failure point the House Monitor sees now (FIX down, DB link lost, firewall changed, house not reporting). S1 also files a bug (0083).", emailDefault: true },
  { key: "houses_other", label: "Houses (minor)", hint: "S3 and S4 failure points on a house: worth a look, not urgent.", emailDefault: false },
  { key: "not_critical", label: "Not critical", hint: "Getting close, or worth a look.", emailDefault: false },
  { key: "negligible", label: "Negligible", hint: "Already cleared, or a note about the checker itself.", emailDefault: false },
];

/** The kinds that ring and are emailed (A-F above: Critical + Critical bugs on live); SQL: app_warning_is_critical (0062). */
export const EMAILED_KINDS = new Set([
  "app_suspended", "play_email", // A
  "target_api", // B
  "crash_rate", "anr_rate", "crash_rate_device", "anr_rate_device", // C
  "new_crash", // D
  "critical_bugs_live", // F
]);

export const isEmailedKind = (kind: string, severity: string) => severity === "critical" && EMAILED_KINDS.has(kind);

/** C: rates over Google's limit get their own tab (amber ones stay Not critical). */
const RATE_KINDS = new Set(["crash_rate", "anr_rate", "crash_rate_device", "anr_rate_device"]);

const CHECKER_KINDS = new Set(["release_name", "reporting_api_disabled"]);

export function warningLevel(w: { severity: string; active: boolean; source: string; kind: string }): WarningLevel {
  if (!w.active) return "negligible";
  // House Monitor cards (0083): source house:<id>, house:<id>:silent, house:<id>:deploy
  if (w.source.startsWith("house:")) return w.kind === "house_s1" || w.kind === "house_s2" ? "houses" : "houses_other";
  // monitor_play / monitor_vitals: the checker's own problems; monitor_stale_*: the app isn't watched any more
  if (w.source.startsWith("monitor") && !w.source.startsWith("monitor_stale")) return "negligible";
  if (CHECKER_KINDS.has(w.kind)) return "negligible";
  if (w.kind === "critical_bugs_live") return "live_bugs";
  if (RATE_KINDS.has(w.kind) && isEmailedKind(w.kind, w.severity)) return "rates";
  // SQL twin: app_warning_category (0075)
  if (w.kind === "new_crash" && w.source === "crashlytics" && isEmailedKind(w.kind, w.severity)) return "crashlytics";
  if (w.kind === "new_crash" && isEmailedKind(w.kind, w.severity)) return "new_crashes";
  return isEmailedKind(w.kind, w.severity) ? "critical" : "not_critical";
}

/** Labels for the facts a warning stores in app_warnings.data (lib/monitor/rules.ts, run.ts). */
const DATA_LABELS: Record<string, string> = {
  fp_id: "Failure point",
  fp_severity: "Failure-point severity",
  house: "House",
  host: "Host",
  signals: "Readings",
  last_seen: "Last push",
  incident: "Incident file",
  version: "Version",
  play_version: "Version on Play",
  play_code: "Build (version code)",
  tested: "Version QA is testing",
  status: "Release status",
  fraction: "Rollout",
  target: "Target SDK",
  required: "Required target SDK",
  since: "Rule in force since",
  from: "Deadline",
  extended_to: "Extended to",
  rate: "Rate",
  limit: "Google's limit",
  count: "Count",
  date: "Email date",
  from_address: "From",
  error_type: "Type",
  events: "Events",
  users: "Users affected",
  first_seen_version: "First seen in",
  last_seen_version: "Last seen in",
  issue_id: "Crashlytics issue",
  crashlytics_first_seen: "Posted on Crashlytics",
  crashlytics_last_seen: "Latest crash on Crashlytics",
};

/** Facts that are timestamps: the card shows them in the viewer's time zone (LocalTime). */
const TIME_KEYS = new Set(["crashlytics_first_seen", "crashlytics_last_seen", "last_seen"]);

/** When Crashlytics first recorded the issue (data.crashlytics_first_seen), or null. */
export function crashlyticsPosted(data: unknown): string | null {
  const v = data && typeof data === "object" ? (data as Record<string, unknown>).crashlytics_first_seen : null;
  return typeof v === "string" && !Number.isNaN(new Date(v).getTime()) ? v : null;
}

const pct = (x: number) => `${(x * 100).toFixed(x < 0.001 ? 3 : 2)}%`;

/** The warning's stored facts as label/value rows, in a readable form. Unknown keys are kept. */
export function warningFacts(data: unknown): { label: string; value: string; time?: boolean }[] {
  if (!data || typeof data !== "object" || Array.isArray(data)) return [];
  const rows: { label: string; value: string; time?: boolean }[] = [];
  for (const [k, v] of Object.entries(data as Record<string, unknown>)) {
    if (v === null || v === undefined || v === "") continue;
    if (k === "house_id") continue; // House Monitor cards link to the house instead
    // a mail's sender is stored as "from", which elsewhere means a deadline date
    const key = k === "from" && typeof v === "string" && v.includes("@") ? "from_address" : k;
    let value: string;
    if ((key === "rate" || key === "limit" || key === "fraction") && typeof v === "number") value = pct(v);
    else if ((key === "target" || key === "required") && typeof v === "number") value = androidName(v);
    else if (typeof v === "object") value = JSON.stringify(v);
    else value = String(v);
    rows.push({
      label: DATA_LABELS[key] ?? key.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()),
      value,
      ...(TIME_KEYS.has(key) ? { time: true } : {}),
    });
  }
  return rows;
}
