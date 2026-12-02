/**
 * Kinetic MainServer failure points (2026-12-02): the register that cats-infra keeps in
 * reference/failure-points.json, copied here by scripts/sync-failure-points.mjs.
 *
 * Client-safe: the Failure points page classifies a deploy incident file in the browser, and the
 * file-bug routes use the same functions on the server (the server never trusts the browser's text:
 * it re-renders the bug from the catalog and redacts again).
 */

export type FpSeverity = "S1" | "S2" | "S3" | "S4";
export type FpEvidence = { repo: string; ref?: string; file: string; line: number; contains?: string; absent?: string };
export type FpEntry = {
  id: string;
  area: string;
  severity: FpSeverity;
  category: string;
  title: string;
  trigger: string;
  behaviour: string;
  detection: string;
  impact: string;
  recovery: string;
  fix?: string;
  verified: string;
  symptoms?: string[];
  attach?: string[];
  evidence?: FpEvidence[];
};
export type FpCatalog = {
  schema?: number;
  asOf: string;
  versions: Record<string, string>;
  severities: Record<string, string>;
  categories: Record<string, string>;
  entries: FpEntry[];
  ruledOut?: unknown[];
};

/** The catalyst project every failure-point bug is filed in (decided with the user 2026-12-02). */
export const KINETIC_PROJECT_NAME = "Kinetic MainServer";

/**
 * Who sees the Failure points page: everyone whose role isn't bound to one platform
 * (user_platform() null: admins, QA, cross-platform categories), i.e. the people who can see
 * the no-platform Kinetic MainServer project. Android/iOS/Tradecast-only roles don't.
 */
export const canSeeFailurePoints = (userPlatform: string | null) => userPlatform === null;

export const AREA_LABEL: Record<string, string> = {
  mainserver: "MainServer on a house",
  deploy: "Release, QA and deploy",
  "qa-console": "QA Console",
};

/** Register severity -> bug severity. */
export const BUG_SEVERITY: Record<FpSeverity, "critical" | "major" | "minor" | "trivial"> = {
  S1: "critical",
  S2: "major",
  S3: "minor",
  S4: "trivial",
};

/** Register category -> role category key (only used when that key exists in role_categories). */
export const BUG_AREA: Record<string, string | null> = {
  "network-firewall": "devops",
  "windows-host": "devops",
  deploy: "devops",
  "ci-release": "devops",
  database: "database",
  msmq: "database",
  "fix-session": "backend",
  "qa-gate": null,
  tooling: null,
  security: null,
};

const SEV_RANK: Record<string, number> = { S1: 0, S2: 1, S3: 2, S4: 3 };

/* ---------------------------------------------------------------- redaction */

const KEYS =
  "password|passwd|pwd|FixPassword|ControlRouteToken|secret|api[_-]?key|access[_-]?token|auth[_-]?token|client[_-]?secret";

/**
 * Same rules as the QA Console's lib/redact.mjs (FIX logon tags 554/925, tokens, passwords), plus
 * private IPv4 addresses and any IPv4:port, because portal bugs are read by the whole team
 * (handover rule: no credentials, tokens, IPs or RDP details in issues). Versions such as 8.2.4.3
 * are kept: only 10.x, 172.16-31.x, 192.168.x or an address with a port is removed.
 */
const RULES: [RegExp, string][] = [
  [/8=FIX[^\s]*?[\x01|^]35=A[\x01|^][^\s]*/g, "[FIX logon message removed]"],
  [/8=FIX[^\n]*?(?:^|[\x01|^;\s])35=A(?=[\x01|^;\s])[^\n]*/gm, "[FIX logon message removed]"],
  [/(^|[\x01|\s^;,])(554|925)=[^\x01|\s^;,]*/g, "$1$2=[removed]"],
  [/\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g, "[token removed]"],
  [/\bgithub_pat_[A-Za-z0-9_]{20,}\b/g, "[token removed]"],
  [/\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}/g, "[token removed]"],
  [/\bAKIA[0-9A-Z]{16}\b/g, "[token removed]"],
  [/\bxox[abprs]-[A-Za-z0-9-]{10,}/g, "[token removed]"],
  [/\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, "[token removed]"],
  [/(Authorization:\s*(?:Bearer|token|Basic)\s+)\S+/gi, "$1[removed]"],
  [/(\bBearer\s+)[A-Za-z0-9._~+/=-]{16,}/g, "$1[removed]"],
  [new RegExp(`(["'](?:${KEYS})["']\\s*:\\s*)(["'])(?:\\\\.|(?!\\2).)*\\2`, "gi"), "$1$2[removed]$2"],
  [new RegExp(`(<(${KEYS})>)[^<]*(</\\2>)`, "gi"), "$1[removed]$3"],
  [new RegExp(`((?:^|\\s)(?:--?|/)(?:${KEYS})[\\s:=]+)(?!\\[removed\\])("[^"]*"|'[^']*'|\\S+)`, "gim"), "$1[removed]"],
  [new RegExp(`\\b((?:${KEYS})\\s+(?:is|was|=)\\s+)(?!\\[removed\\])\\S+`, "gi"), "$1[removed]"],
  [new RegExp(`\\b((?:${KEYS})\\s*[=:]\\s*)(?!\\(set\\)|\\(EMPTY|\\[removed\\])[^\\s;,"'<]+`, "gi"), "$1[removed]"],
  [/\b\d{1,3}(?:\.\d{1,3}){3}:\d{2,5}\b/g, "[ip removed]"],
  [/\b(?:10(?:\.\d{1,3}){3}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2})\b/g, "[ip removed]"],
];

export function redact(text: unknown): string {
  let t = String(text ?? "");
  for (const [re, rep] of RULES) t = t.replace(re, rep);
  return t;
}

/* ---------------------------------------------------------------- matching */

export type FpHit = { id: string; title: string; severity: FpSeverity; matched: string[]; lines: string[] };

const compiled = new WeakMap<FpEntry, RegExp[]>();
function regexes(e: FpEntry): RegExp[] {
  let r = compiled.get(e);
  if (!r) {
    r = (e.symptoms ?? []).flatMap((s) => {
      try {
        return [new RegExp(s, "i")];
      } catch {
        return [];
      }
    });
    compiled.set(e, r);
  }
  return r;
}

/** Which failure points does this output show? More symptoms matched first, then the more severe. */
export function classify(catalog: FpCatalog, text: string): FpHit[] {
  const lines = String(text || "").split(/\r?\n/);
  const hits: FpHit[] = [];
  for (const e of catalog.entries) {
    const res = regexes(e);
    const matched: string[] = [];
    const found: string[] = [];
    res.forEach((re, i) => {
      const line = lines.find((l) => re.test(l));
      if (line !== undefined) {
        matched.push(e.symptoms![i]);
        found.push(redact(line.trim().slice(0, 300)));
      }
    });
    if (matched.length) hits.push({ id: e.id, title: e.title, severity: e.severity, matched, lines: [...new Set(found)] });
  }
  hits.sort(
    (a, b) => b.matched.length - a.matched.length || SEV_RANK[a.severity] - SEV_RANK[b.severity] || a.id.localeCompare(b.id),
  );
  return hits;
}

export function findEntry(catalog: FpCatalog, id: string): FpEntry | null {
  return catalog.entries.find((e) => e.id === id) ?? null;
}

/* ---------------------------------------------------------------- the bug */

export type FpContext = {
  version?: string;
  house?: string;
  host?: string;
  action?: string;
  time?: string;
  notes?: string;
  output?: string;
};

/** Same key as the QA Console (lib/bugportal.mjs dedupeKey), so both paths find the same bug. */
export function dedupeKey(fpId: string, version?: string, house?: string): string {
  return [fpId, version || "-", house || "-"].map((s) => String(s).trim().toLowerCase()).join("|");
}

export function automationKey(fpId: string, version?: string, house?: string): string {
  return `fp:${dedupeKey(fpId, version, house)}`;
}

/** The bug for one occurrence of a failure point. Every free-text part is redacted. */
export function renderBug(catalog: FpCatalog, e: FpEntry, raw: FpContext = {}) {
  const ctx: FpContext = Object.fromEntries(
    Object.entries(raw).map(([k, v]) => [k, v == null ? v : redact(String(v)).trim()]),
  ) as FpContext;
  const where = [ctx.version && `v${ctx.version}`, ctx.house, ctx.host].filter(Boolean).join(" / ");
  const title = `[${e.id}] ${e.title}${where ? ` | ${where}` : ""}`.slice(0, 300);
  const description = [
    `Failure point ${e.id}: ${e.title}`,
    `Register severity ${e.severity} (${catalog.severities[e.severity] ?? ""}), category ${e.category}, area ${AREA_LABEL[e.area] ?? e.area}.`,
    "",
    `Where: house ${ctx.house || "(not given)"}, host ${ctx.host || "(not given)"}, MainServer ${ctx.version ? "v" + ctx.version : "(version not given)"}${ctx.action ? `, deploy action ${ctx.action}` : ""}${ctx.time ? `, time ${ctx.time}` : ""}.`,
    ctx.notes ? `\nNotes:\n${ctx.notes}` : "",
    ctx.output ? `\nOutput (secrets and IPs removed):\n${ctx.output.slice(-6000)}` : "",
    "",
    `What happens: ${e.behaviour}`,
    `Impact: ${e.impact}`,
    `How it shows: ${e.detection}`,
    `Recovery: ${e.recovery}`,
    `Recommended fix: ${e.fix || "-"}`,
    `Attach: ${(e.attach ?? []).join("; ") || "-"}`,
    "",
    `Reference: cats-infra reference/FAILURE-POINTS.md#${e.id.toLowerCase()} (register as of ${catalog.asOf}).`,
  ]
    .filter((l) => l !== "")
    .join("\n")
    .slice(0, 8000);
  return {
    title,
    description,
    steps_to_reproduce: `Trigger: ${e.trigger}`.slice(0, 4000),
    severity: BUG_SEVERITY[e.severity],
  };
}

/* ---------------------------------------------------------------- incident files */

export type DeployIncident = {
  kind: "cats-deploy-incident";
  host?: string;
  action?: string;
  time?: string;
  fromVersion?: string;
  toVersion?: string;
  result?: string;
  message?: string;
  matched?: string[];
  output?: string;
};

/** Reads an incident-*.json written by Deploy-MainServer.ps1 v3; null when it isn't one. */
export function parseIncident(text: string): DeployIncident | null {
  try {
    const j = JSON.parse(String(text).replace(/^﻿/, ""));
    const inc = j?.kind === "cats-deploy-incident" ? j : j?.incident?.kind === "cats-deploy-incident" ? j.incident : null;
    return inc as DeployIncident | null;
  } catch {
    return null;
  }
}

/** The failure points an incident shows: the script's own matches first, then the portal's. */
export function incidentHits(catalog: FpCatalog, inc: DeployIncident): (FpHit & { fromScript: boolean })[] {
  const fromText = classify(catalog, `${inc.message ?? ""}\n${inc.output ?? ""}`);
  const out: (FpHit & { fromScript: boolean })[] = [];
  for (const id of inc.matched ?? []) {
    const e = findEntry(catalog, id);
    if (!e) continue;
    const h = fromText.find((x) => x.id === id);
    out.push({ id, title: e.title, severity: e.severity, matched: h?.matched ?? [], lines: h?.lines ?? [], fromScript: true });
  }
  for (const h of fromText) if (!out.some((o) => o.id === h.id)) out.push({ ...h, fromScript: false });
  return out.slice(0, 5);
}

/** The version a deploy incident is about: the one being installed, else the one running. */
export function incidentVersion(inc: DeployIncident): string {
  const v = (inc.action === "Check" ? inc.fromVersion : inc.toVersion || inc.fromVersion) || "";
  return /^\d+(?:\.\d+){1,3}$/.test(v) ? v : "";
}
