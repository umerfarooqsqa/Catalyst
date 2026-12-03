/**
 * House Monitor (migration 0083, 2026-12-02): each Kinetic house runs
 * kinetic-mainserver ops/monitor/House-Monitor.ps1, which pushes samples to POST /api/automation/house
 * with its own send-only key. Since 0084 (2026-12-03) the agent makes that key itself and enrols with only
 * its sha256 (POST /api/automation/house/enrol); QA or an admin approves the house on House health.
 * No person ever sees or copies a key.
 * Keep this file free of the failure-point catalog: the ingest route must stay under the Workers
 * free plan's 10 ms CPU, and the rules run in Postgres (house_ingest).
 */

/** hm_ + 32 random bytes, base64url (43 characters). */
export const HOUSE_KEY_RE = /^hm_[A-Za-z0-9_-]{43}$/;

export async function hashHouseKey(key: string): Promise<string> {
  const d = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key));
  return Array.from(new Uint8Array(d), (x) => x.toString(16).padStart(2, "0")).join("");
}

/** How often the agent samples and pushes; the portal calls a house silent after silent_minutes (6). */
export const HOUSE_CADENCE = { sampleSeconds: 60, pushSeconds: 120, batchMax: 50 } as const;

/** The newest readings a house sent (houses.last_state), keyed as the agent names them. */
export type HouseSignals = Record<string, string | number | boolean | null>;

export type HouseRow = {
  id: string;
  name: string;
  key_prefix: string;
  expected_user: string | null;
  created_at: string;
  revoked_at: string | null;
  last_seen_at: string | null;
  last_sample_at: string | null;
  last_state: HouseSignals;
  agent_version: string | null;
  mainserver_version: string | null;
  host: string | null;
  clock_offset_ms: number | null;
  dropped_samples: number;
  silent_since: string | null;
  /** 0084: an agent asked to be approved with a new key (shown on House health with Approve / Reject). */
  pending_key_prefix: string | null;
  pending_host: string | null;
  pending_at: string | null;
  enrolled: boolean;
  approved_at: string | null;
};

export const HOUSE_COLUMNS =
  "id, name, key_prefix, expected_user, created_at, revoked_at, last_seen_at, last_sample_at, last_state, agent_version, mainserver_version, host, clock_offset_ms, dropped_samples, silent_since, pending_key_prefix, pending_host, pending_at, enrolled, approved_at";

/** Same as house_monitor_config.silent_minutes (default 6): the sweep raises FP-MS-19 after it. */
export const SILENT_MINUTES = 6;

export type HouseStatus = "revoked" | "approval" | "never" | "silent" | "critical" | "warning" | "ok";

export function houseStatus(h: HouseRow, cards: { severity: string }[], now = Date.now()): HouseStatus {
  if (h.pending_at && (h.revoked_at || !h.last_seen_at)) return "approval";
  if (h.revoked_at) return "revoked";
  if (!h.last_seen_at) return "never";
  if (h.silent_since || now - new Date(h.last_seen_at).getTime() > SILENT_MINUTES * 60_000) return "silent";
  if (cards.some((c) => c.severity === "critical")) return "critical";
  if (cards.length) return "warning";
  return "ok";
}

export const STATUS_LABEL: Record<HouseStatus, string> = {
  revoked: "Revoked",
  approval: "Waiting for approval",
  never: "Not installed yet",
  silent: "Not reporting",
  critical: "Critical",
  warning: "Warning",
  ok: "OK",
};

/** A reading as a short text: "up" / "DOWN" for booleans, "?" when the agent couldn't collect it. */
export function reading(v: unknown, yes = "up", no = "DOWN"): string {
  if (v === true) return yes;
  if (v === false) return no;
  if (v === null || v === undefined || v === "") return "?";
  return String(v);
}
