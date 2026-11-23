import "server-only";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { accessToken, explainGoogleError, FIREBASE_SCOPES, gcall, GoogleError, type ServiceAccountKey } from "@/lib/monitor/google";
import { crashlyticsWarnings, crashTime, type CrashlyticsGroup } from "@/lib/monitor/crashlytics-rules";

/**
 * Firebase Crashlytics in the app monitor (migration 0073, decided with the user 2026-11-19).
 *
 * Google publishes no read API for Crashlytics. This uses the one Firebase's own CLI calls
 * (firebase-tools src/crashlytics: firebasecrashlytics.googleapis.com/v1alpha, reports/topIssues),
 * so it may change without notice; when it does, the check fails with Google's message (a
 * monitor_crashlytics note, then "Crashlytics checks have stopped") and no card is cleared.
 *
 * The key's service account needs the "Firebase Crashlytics Viewer" role in each Firebase
 * project. Its apps are listed daily through the Firebase Management API and linked to
 * projects by package (Android) or bundle id (iOS) in SQL (crashlytics_match).
 */

const FB = "https://firebase.googleapis.com/v1beta1";
const CRASH = "https://firebasecrashlytics.googleapis.com/v1alpha";
/**
 * Firebase projects listed per key and run: one searchApps request each (Cloudflare allows ~50
 * requests per run; the run also makes ~10 others). The catalyst account has 29 (2026-11-19).
 */
const PROJECTS_PER_KEY = 36;
/** A listing that found no app is tried again after this long, not a day (the owner may grant access any time). */
const EMPTY_RETRY_MS = 3600_000;
/**
 * Requests per check spent finding crash times from each issue's events (events?filter.issue.id=),
 * inside Cloudflare's ~50 per run; the check makes ~12 others. The issue itself (issues/<id>)
 * answered without firstSeenTime / lastSeenTime on the live apps (2026-11-23), so the times come
 * from the events: the newest event is the latest crash, the oldest kept (Crashlytics keeps 90
 * days) is when the issue was posted. A search that runs out of requests carries on next check.
 */
const EVENT_REQUESTS_PER_RUN = 25;
/** Only the times of each event: a full event carries its stack traces and threads. */
const EVENT_FIELDS = "events(eventTime,receivedTime),nextPageToken";

const db = () => serviceRoleClient();
type Done = { project: string; check: string; ok: boolean; note: string | null };
type Claim = { project_id: string; project_name: string; package: string; current_version: string | null };
type Config = { new_crash_min_users: number; crashlytics_days: number };

const keyCache = new Map<string, ServiceAccountKey>();
async function keyJson(id: string): Promise<ServiceAccountKey> {
  const hit = keyCache.get(id);
  if (hit) return hit;
  const { data, error } = await db().rpc("crashlytics_key_secret", { p_id: id });
  if (error || !data) throw new Error(`reading the Crashlytics key from Vault: ${error?.message ?? "missing"}`);
  const key = data as unknown as ServiceAccountKey;
  keyCache.set(id, key);
  return key;
}

// ── which apps each key reaches ─────────────────────────────────────────────────────────────

/** projects.searchApps: every app of a project in one call; namespace = package (Android) or bundle id (iOS). */
type FbApp = { appId?: string; platform?: string; namespace?: string; displayName?: string; state?: string };

/** Lists the Firebase apps of one key whose list is missing or a day old; its own Worker run. */
export async function refreshDueCrashlyticsKey(): Promise<Done | null> {
  const supabase = db();
  const dayAgo = new Date(Date.now() - 24 * 3600_000).toISOString();
  const { data: due } = await supabase
    .from("crashlytics_keys")
    .select("id, name, gcp_project")
    .or(`apps_checked_at.is.null,apps_checked_at.lt.${dayAgo}`)
    .order("apps_checked_at", { ascending: true, nullsFirst: true })
    .limit(1);
  const key = due?.[0];
  if (!key) return null;
  // claim it first, so parallel runs list different keys
  const { data: claimed } = await supabase
    .from("crashlytics_keys")
    .update({ apps_checked_at: new Date().toISOString() })
    .eq("id", key.id)
    .or(`apps_checked_at.is.null,apps_checked_at.lt.${dayAgo}`)
    .select("id");
  if (!claimed?.length) return null;

  try {
    const token = await accessToken(await keyJson(key.id), FIREBASE_SCOPES);
    // the Firebase projects the service account was given a role in
    const projects: { projectId: string; projectNumber?: string }[] = [];
    try {
      const res = await gcall<{ results?: { projectId: string; projectNumber?: string }[] }>(token, `${FB}/projects?pageSize=100`);
      projects.push(...(res.results ?? []));
    } catch (e) {
      if (!key.gcp_project) throw e;
    }
    // the key's own project, when listing found nothing or failed
    if (key.gcp_project && !projects.some((p) => p.projectId === key.gcp_project)) projects.push({ projectId: key.gcp_project });
    // once per project (a listing can name one twice)
    const seenProjects = new Set<string>();
    for (let i = projects.length - 1; i >= 0; i--) {
      if (seenProjects.has(projects[i].projectId)) projects.splice(i, 1);
      else seenProjects.add(projects[i].projectId);
    }

    const rows: {
      app_id: string; key_id: string; firebase_project: string; project_number: string;
      platform: "android" | "ios"; bundle: string; display_name: string | null; seen_at: string;
    }[] = [];
    const errors: string[] = [];
    if (projects.length > PROJECTS_PER_KEY) errors.push(`${projects.length - PROJECTS_PER_KEY} Firebase projects not listed (over ${PROJECTS_PER_KEY} per key)`);
    for (const p of projects.slice(0, PROJECTS_PER_KEY)) {
      try {
        const res = await gcall<{ apps?: FbApp[] }>(token, `${FB}/projects/${encodeURIComponent(p.projectId)}:searchApps?pageSize=100`);
        for (const a of res.apps ?? []) {
          const platform = a.platform === "ANDROID" ? "android" : a.platform === "IOS" ? "ios" : null;
          if (!platform || !a.appId || !a.namespace || a.state === "DELETED") continue;
          // one row per app: an upsert can't touch the same row twice
          if (rows.some((r) => r.app_id === a.appId)) continue;
          rows.push({
            app_id: a.appId, key_id: key.id, firebase_project: p.projectId,
            project_number: p.projectNumber ?? a.appId.split(":")[1] ?? "", platform, bundle: a.namespace,
            display_name: a.displayName ?? null, seen_at: new Date().toISOString(),
          });
        }
      } catch (e) {
        errors.push(`${p.projectId}: ${explainGoogleError(e)}`);
      }
    }
    if (!rows.length && errors.length) throw new Error(errors.slice(0, 5).join("; ") + (errors.length > 5 ? ` (+${errors.length - 5} more)` : ""));
    if (rows.length) {
      const { error } = await supabase.from("crashlytics_apps").upsert(rows, { onConflict: "app_id" });
      if (error) throw new Error(`saving the apps: ${error.message}`);
    }
    // drop the apps this key no longer reaches (only when the listing was complete)
    if (!errors.length) {
      const seen = rows.map((r) => r.app_id);
      const { data: had } = await supabase.from("crashlytics_apps").select("app_id").eq("key_id", key.id);
      const gone = (had ?? []).map((r) => r.app_id).filter((id) => !seen.includes(id));
      if (gone.length) await supabase.from("crashlytics_apps").delete().in("app_id", gone);
    }
    await supabase.rpc("crashlytics_match");
    const note = errors.length ? errors.slice(0, 5).join("; ") + (errors.length > 5 ? ` (+${errors.length - 5} more)` : "") : null;
    await supabase
      .from("crashlytics_keys")
      .update({
        last_ok_at: new Date().toISOString(),
        last_error: rows.length ? note : note ?? "The key reaches no Firebase app yet: give its service account the Firebase Crashlytics Viewer role in each Firebase project.",
        // nothing found yet: look again in an hour, not a day
        ...(rows.length ? {} : { apps_checked_at: new Date(Date.now() - 24 * 3600_000 + EMPTY_RETRY_MS).toISOString() }),
      })
      .eq("id", key.id);
    return { project: `Crashlytics key ${key.name}`, check: "list apps", ok: true, note: `${rows.length} apps${note ? `; ${note}` : ""}` };
  } catch (e) {
    const note = explainGoogleError(e);
    // retried in an hour (the usual cause is access not granted yet)
    await supabase
      .from("crashlytics_keys")
      .update({ last_error: note, apps_checked_at: new Date(Date.now() - 24 * 3600_000 + EMPTY_RETRY_MS).toISOString() })
      .eq("id", key.id);
    return { project: `Crashlytics key ${key.name}`, check: "list apps", ok: false, note };
  }
}

// ── the 'crashlytics' check ─────────────────────────────────────────────────────────────────

async function sync(projectId: string, source: string, items: unknown[], clear = true) {
  const { error } = await db().rpc("app_warnings_sync", {
    p_project: projectId,
    p_source: source,
    p_items: items as never,
    p_clear: clear,
  });
  if (error) throw new Error(`saving ${source} warnings: ${error.message}`);
}

type Report = { groups?: CrashlyticsGroup[] };

export async function checkCrashlytics(c: Claim, cfg: Config): Promise<{ ok: boolean; note: string | null }> {
  const supabase = db();
  const { data: apps } = await supabase
    .from("crashlytics_apps")
    .select("app_id, key_id, firebase_project, project_number, platform, bundle")
    .eq("project_id", c.project_id)
    .order("seen_at", { ascending: false })
    .limit(1);
  const app = apps?.[0];
  if (!app) return { ok: true, note: "No Crashlytics app is linked to this project any more." };

  const fail = async (problem: string) => {
    await sync(c.project_id, "monitor_crashlytics", [{
      kind: "crashlytics_error", severity: "critical", fingerprint: "monitor:crashlytics_error",
      title: "Reading this app's crashes from Firebase Crashlytics failed", detail: problem, action_url: "/admin/google-play#crashlytics",
    }]);
    return { ok: false, note: problem };
  };

  let token: string;
  try {
    token = await accessToken(await keyJson(app.key_id), FIREBASE_SCOPES);
  } catch (e) {
    return fail(explainGoogleError(e));
  }

  const days = Math.min(Math.max(cfg.crashlytics_days || 7, 1), 89);
  const end = new Date();
  const start = new Date(end.getTime() - days * 86_400_000);
  const base =
    `${CRASH}/projects/${app.project_number}/apps/${encodeURIComponent(app.app_id)}/reports/topIssues` +
    `?page_size=50&filter.interval.start_time=${encodeURIComponent(start.toISOString())}` +
    `&filter.interval.end_time=${encodeURIComponent(end.toISOString())}`;

  // one report per error type, so a flood of non-fatals can't push the crashes off the page
  const types = app.platform === "android" ? ["FATAL", "ANR", "NON_FATAL"] : ["FATAL", "NON_FATAL"];
  const groups: CrashlyticsGroup[] = [];
  const notes: string[] = [];
  let read = 0;
  for (const t of types) {
    try {
      const res = await gcall<Report>(token, `${base}&filter.issue.error_types=${t}`);
      groups.push(...(res.groups ?? []).map((g) => ({ ...g, issue: g.issue ? { errorType: t, ...g.issue } : g.issue })));
      read++;
    } catch (e) {
      // the alpha API refused the type filter: read once without it, the issues carry their type
      if (e instanceof GoogleError && e.status === 400 && read === 0) {
        try {
          const res = await gcall<Report>(token, base);
          groups.push(...(res.groups ?? []));
          read = types.length;
          break;
        } catch (e2) {
          notes.push(explainGoogleError(e2));
          break;
        }
      }
      notes.push(`${t.toLowerCase()}: ${explainGoogleError(e)}`);
      if (e instanceof GoogleError && (e.status === 401 || e.status === 403 || e.status === 404)) break;
    }
  }
  if (!read) return fail(notes.join("; "));

  const { data: pv } = await supabase.from("play_versions").select("live_version").eq("project_id", c.project_id).maybeSingle();
  const consoleUrl = (issueId: string) =>
    `https://console.firebase.google.com/project/${app.firebase_project}/crashlytics/app/${app.platform}:${app.bundle}/issues/${issueId}`;
  const rules = () =>
    crashlyticsWarnings({
      groups,
      tested: c.current_version,
      live: pv?.live_version ?? null,
      liveMinUsers: cfg.new_crash_min_users,
      days,
      consoleUrl,
    });

  // When each issue was posted on Crashlytics: the report has no times, and the issue itself
  // answers without them, so they are read from the issue's events. Times already stored are
  // kept (app_warnings_sync replaces data); the latest crash is read again only after new events.
  const { data: had } = await supabase
    .from("app_warnings")
    .select("data")
    .eq("project_id", c.project_id)
    .eq("source", "crashlytics");
  type Range = { lo: number; hi: number };
  const known = new Map<string, { first: string | null; last: string | null; events: number; search: Range | null }>();
  for (const r of had ?? []) {
    const d = (r.data ?? {}) as Record<string, unknown>;
    const s = d.crashlytics_first_search as { lo?: unknown; hi?: unknown } | undefined;
    const lo = Date.parse(String(s?.lo ?? ""));
    const hi = Date.parse(String(s?.hi ?? ""));
    if (typeof d.issue_id === "string")
      known.set(d.issue_id, {
        first: crashTime(d.crashlytics_first_seen as string | undefined),
        last: crashTime(d.crashlytics_last_seen as string | undefined),
        events: Number(d.events) || 0,
        search: Number.isFinite(lo) && Number.isFinite(hi) && lo < hi ? { lo, hi } : null,
      });
  }
  // every copy of an issue (Google may list one under two types): the card is built from the first
  const byId = new Map<string, NonNullable<CrashlyticsGroup["issue"]>[]>();
  for (const g of groups) if (g.issue?.id) byId.set(g.issue.id, [...(byId.get(g.issue.id) ?? []), g.issue]);
  const cards = rules();

  const now = Date.now();
  const kept = now - 89 * 86_400_000; // Crashlytics keeps events 90 days
  const iso = (t: number) => new Date(t).toISOString();
  let left = EVENT_REQUESTS_PER_RUN;
  let withFields = true;
  type EventsRes = { events?: { eventTime?: string; receivedTime?: string }[]; nextPageToken?: string };
  /** One page of an issue's event times in [from, to]: sorted, whether it is all of them, and Google's order. */
  const eventPage = async (id: string, from: number, to: number) => {
    const url =
      `${CRASH}/projects/${app.project_number}/apps/${encodeURIComponent(app.app_id)}/events` +
      `?filter.issue.id=${encodeURIComponent(id)}` +
      `&filter.interval.start_time=${encodeURIComponent(iso(from))}&filter.interval.end_time=${encodeURIComponent(iso(to))}`;
    let res: EventsRes | null = null;
    if (withFields) {
      left--;
      try {
        res = await gcall<EventsRes>(token, `${url}&page_size=100&fields=${encodeURIComponent(EVENT_FIELDS)}`);
      } catch (e) {
        // no partial answers on this API: whole events, two at a time (enough to see the order)
        if (!(e instanceof GoogleError && e.status === 400)) throw e;
        withFields = false;
      }
    }
    if (!res) {
      left--;
      res = await gcall<EventsRes>(token, `${url}&page_size=2`);
    }
    const raw = (res.events ?? []).map((e) => Date.parse(e.eventTime ?? e.receivedTime ?? "")).filter(Number.isFinite);
    const order = raw.length > 1 && raw[0] !== raw[raw.length - 1] ? (raw[0] > raw[raw.length - 1] ? "desc" : "asc") : null;
    return { times: [...raw].sort((a, b) => a - b), complete: !res.nextPageToken, order };
  };

  /**
   * The search for an issue's oldest ("first") or newest ("last") event, exact: the window
   * [lo, hi] always holds it. A page that is all of a window's events, or that starts at the
   * wanted end (Google's order), gives it at once; otherwise the window is halved.
   */
  type Hunt = { id: string; want: "first" | "last"; lo: number; hi: number; whole: boolean; done?: number | null };
  const found = { first: new Map<string, string>(), last: new Map<string, string>() };
  const step = async (h: Hunt) => {
    const mid = Math.floor(h.lo + (h.hi - h.lo) / 2);
    const [a, b] = h.whole ? [h.lo, h.hi] : h.want === "first" ? [h.lo, mid] : [mid, h.hi];
    const p = await eventPage(h.id, a, b);
    const n = p.times.length;
    // a look at the whole window can give the other end too
    if (h.whole && n && (p.complete || p.order === "desc") && !found.last.has(h.id)) found.last.set(h.id, iso(p.times[n - 1]));
    if (h.whole && n && h.lo <= kept && (p.complete || p.order === "asc") && !found.first.has(h.id)) found.first.set(h.id, iso(p.times[0]));
    if (!n) {
      if (h.whole) h.done = null; // no events in the window at all
      else if (h.want === "first") h.lo = mid;
      else h.hi = mid;
    } else if (p.complete || p.order === (h.want === "first" ? "asc" : "desc")) {
      h.done = h.want === "first" ? p.times[0] : p.times[n - 1];
    } else if (h.want === "first") h.hi = p.times[0];
    else h.lo = p.times[n - 1];
    h.whole = false;
    if (h.done === undefined && h.hi - h.lo <= 1) h.done = h.want === "first" ? h.hi : h.lo;
    if (h.done != null) found[h.want].set(h.id, iso(h.done));
  };

  const hunts: Hunt[] = [];
  for (const w of cards) {
    const id = String(w.data?.issue_id ?? "");
    if (!id) continue;
    const k = known.get(id);
    if (!k?.first) {
      // carry on a search the last check started (its newest end must still be kept)
      const s = k?.search && k.search.hi > kept ? k.search : null;
      hunts.push(
        s ? { id, want: "first", lo: Math.max(s.lo, kept), hi: s.hi, whole: false } : { id, want: "first", lo: kept, hi: now, whole: true },
      );
    }
    // the latest crash: unknown yet, or new events since it was read
    if (!k?.last || Number(w.data?.events ?? 0) > k.events) {
      const from = Math.max(k?.last ? Date.parse(k.last) : kept, kept);
      hunts.push({ id, want: "last", lo: from, hi: now, whole: true });
    }
  }
  // one step for each in turn, so every card gets its first look before any search goes deep
  let timeErrors = 0;
  const queue = [...hunts];
  while (queue.length && left > 0) {
    const h = queue.shift()!;
    if (found[h.want].has(h.id)) {
      h.done ??= null; // another search's page already gave it
      continue;
    }
    try {
      await step(h);
      if (h.done === undefined) queue.push(h);
    } catch (e) {
      timeErrors++;
      // access or the API itself: the rest would fail the same way
      if (e instanceof GoogleError && [400, 401, 403, 404, 429].includes(e.status)) {
        notes.push(`reading crash times: ${explainGoogleError(e)}`);
        break;
      }
    }
  }
  if (timeErrors && !notes.some((n) => n.startsWith("reading crash times"))) notes.push(`${timeErrors} crash time read(s) failed`);

  for (const [id, copies] of byId) {
    const k = known.get(id);
    for (const issue of copies) {
      issue.firstSeenTime = found.first.get(id) ?? issue.firstSeenTime ?? k?.first ?? undefined;
      issue.lastSeenTime = found.last.get(id) ?? issue.lastSeenTime ?? k?.last ?? undefined;
    }
  }
  // a first-time search not finished yet: where it got to, for the next check
  const searching = new Map<string, Range>();
  for (const h of hunts)
    if (h.want === "first" && !h.whole && h.done === undefined && !found.first.has(h.id)) searching.set(h.id, { lo: h.lo, hi: h.hi });
  const warnings = rules().map((w) => {
    const s = searching.get(String(w.data?.issue_id ?? ""));
    return s ? { ...w, data: { ...w.data, crashlytics_first_search: { lo: iso(s.lo), hi: iso(s.hi) } } } : w;
  });
  // a type that couldn't be read keeps its cards as they were
  await sync(c.project_id, "crashlytics", warnings, read === types.length);
  await sync(c.project_id, "monitor_crashlytics", []);
  const extra = c.current_version ? [] : ["the project has no current version, so no crash counts as new"];
  const note = [...notes, ...extra].join("; ");
  return { ok: true, note: note || null };
}
