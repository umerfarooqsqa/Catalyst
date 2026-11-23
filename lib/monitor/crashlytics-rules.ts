import { sameVersion, type Warning } from "@/lib/monitor/rules";

/**
 * Which Crashlytics issues become warnings (migration 0073, decided with the user 2026-11-19):
 *  - a FATAL crash or ANR first seen in the version QA is testing (any number of users: QA's own
 *    phones count), or in the live version with at least liveMinUsers users, or one Crashlytics
 *    flags as regressed (closed, then back) in either version: kind new_crash, critical. That is
 *    the "New crashes" tab, emailed, and filed as a bug (0066, area app_health);
 *  - a NON_FATAL issue first seen in either version: kind crashlytics_nonfatal, warning, listed
 *    in Not critical only (no bug, no email);
 *  - muted or closed issues, and older issues, are left out.
 * Fingerprints are the Crashlytics issue id, so each issue is one card and one bug.
 *
 * Times (2026-11-23, asked by the user: "log it by the date and time it was posted on
 * Crashlytics"): the report's issues carry no times (nor does issues/<id> on the live apps), so
 * lib/monitor/crashlytics.ts finds each card's oldest and newest event (events?filter.issue.id=)
 * and passes them in on the issue as firstSeenTime / lastSeenTime.
 * They are stored as data.crashlytics_first_seen / crashlytics_last_seen: the card is ordered by
 * the first, and the bug filed from it is logged at that time (app_warning_file_bug, 0076).
 */

export type CrashlyticsGroup = {
  issue?: {
    id?: string;
    title?: string;
    subtitle?: string;
    errorType?: string;
    uri?: string;
    firstSeenVersion?: string;
    lastSeenVersion?: string;
    state?: string;
    signals?: unknown;
    firstSeenTime?: string;
    lastSeenTime?: string;
  };
  metrics?: { eventsCount?: string | number; impactedUsersCount?: string | number }[];
};

/** "1.0.15 (115)" -> "1.0.15": Crashlytics shows the version name with the build in brackets. */
export const crashVersion = (v: string | null | undefined) => (v ?? "").replace(/\s*\([^)]*\)\s*$/, "").trim() || null;

const n = (v: unknown) => {
  const x = Number(v);
  return Number.isFinite(x) ? x : 0;
};
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/** A Crashlytics timestamp as an ISO string, or null when missing or unreadable. */
export const crashTime = (v: string | null | undefined) => {
  const t = v ? new Date(v) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString() : null;
};

/** "19 Nov 2026, 14:32 PKT": the team's time zone, for the card's and the bug's text. */
export const pkt = (iso: string) =>
  `${new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Karachi", day: "2-digit", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).format(new Date(iso))} PKT`;

export function crashlyticsWarnings(input: {
  groups: CrashlyticsGroup[];
  tested: string | null;
  live: string | null;
  liveMinUsers: number;
  days: number;
  consoleUrl: (issueId: string) => string;
}): Warning[] {
  const { tested, live } = input;
  const out: Warning[] = [];
  const seen = new Set<string>();
  const which = (v: string | null) =>
    !v ? null : tested && sameVersion(v, tested) ? "tested" : live && sameVersion(v, live) ? "live" : null;

  for (const g of input.groups) {
    const i = g.issue;
    if (!i?.id || seen.has(i.id)) continue;
    const state = (i.state ?? "OPEN").toUpperCase();
    if (state === "MUTED" || state === "CLOSED") continue;
    const type = (i.errorType ?? "").toUpperCase();
    const fatal = type === "FATAL" || type === "ANR";
    const events = (g.metrics ?? []).reduce((s, m) => s + n(m.eventsCount), 0);
    const users = (g.metrics ?? []).reduce((s, m) => s + n(m.impactedUsersCount), 0);
    const first = crashVersion(i.firstSeenVersion);
    const last = crashVersion(i.lastSeenVersion);
    const regressed = JSON.stringify(i.signals ?? "").includes("REGRESSED");
    const posted = crashTime(i.firstSeenTime);
    const lastCrash = crashTime(i.lastSeenTime);

    let where = which(first);
    let version = first;
    let cameBack = false;
    if (!where && fatal && regressed && which(last)) {
      where = which(last);
      version = last;
      cameBack = true;
    }
    if (!where || !version) continue;
    if (fatal && where === "live" && !cameBack && users < input.liveMinUsers) continue;
    seen.add(i.id);

    const what = type === "ANR" ? "ANR" : fatal ? "crash" : "non-fatal error";
    const label = where === "tested" ? "the version QA is testing" : "the live version";
    const headline = [i.title, i.subtitle].filter(Boolean).join(": ") || "unknown cause";
    const url = i.uri && /^https?:/.test(i.uri) ? i.uri : input.consoleUrl(i.id);
    out.push({
      kind: fatal ? "new_crash" : "crashlytics_nonfatal",
      severity: fatal ? "critical" : "warning",
      fingerprint: `crashlytics:${i.id}`,
      title: cut(`${cameBack ? `${what[0].toUpperCase()}${what.slice(1)} came back` : `New ${what}`} in version ${version} (Crashlytics): ${headline}`, 240),
      detail: cut(
        [
          posted ? `Posted on Crashlytics ${pkt(posted)}.` : "",
          `${events} event${events === 1 ? "" : "s"}, ${users} user${users === 1 ? "" : "s"} in the last ${input.days} days.`,
          cameBack
            ? `Crashlytics flags it as regressed: it was closed and happened again in ${version} (${label}).`
            : `First seen in ${i.firstSeenVersion ?? version} (${label}).`,
          i.lastSeenVersion && i.lastSeenVersion !== i.firstSeenVersion ? `Last seen in ${i.lastSeenVersion}.` : "",
          lastCrash && lastCrash !== posted ? `Latest crash ${pkt(lastCrash)}.` : "",
        ]
          .filter(Boolean)
          .join(" "),
        2000,
      ),
      action_url: url,
      data: {
        version,
        error_type: type || null,
        events,
        users,
        first_seen_version: i.firstSeenVersion ?? null,
        last_seen_version: i.lastSeenVersion ?? null,
        issue_id: i.id,
        crashlytics_first_seen: posted,
        crashlytics_last_seen: lastCrash,
      },
    });
  }
  // the worst first; at most 20 crash cards and 10 non-fatal ones per check
  const fatalCards = out.filter((w) => w.kind === "new_crash").sort((a, b) => n(b.data?.users) - n(a.data?.users)).slice(0, 20);
  const others = out.filter((w) => w.kind !== "new_crash").sort((a, b) => n(b.data?.users) - n(a.data?.users)).slice(0, 10);
  return [...fatalCards, ...others];
}
