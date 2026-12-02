import { NextResponse } from "next/server";
import { serviceRoleClient } from "@/lib/supabase/admin";
import { HOUSE_KEY_RE, hashHouseKey } from "@/lib/house-monitor";

export const runtime = "nodejs";

/**
 * House Monitor push (migration 0083). One call per push, one rpc: house_ingest stores the samples,
 * runs the failure-point rules in Postgres and raises or clears the house's cards.
 *
 * POST {samples: [{taken_at, signals}], meta: {agent_version, mainserver_version, host,
 *       clock_offset_ms, dropped, incidents: [...]}}
 *   -> {ok, accepted, server_time, rules_version}
 * Auth: header x-house-key (the house's own key; only its sha256 is stored). Up to 120 samples.
 * Deliberately does not import the failure-point catalog (10 ms CPU on the free plan).
 */
const MAX_BYTES = 512 * 1024;

export async function POST(req: Request) {
  const key = req.headers.get("x-house-key") ?? "";
  if (!HOUSE_KEY_RE.test(key)) return NextResponse.json({ ok: false, error: "missing or malformed x-house-key" }, { status: 401 });
  const len = Number(req.headers.get("content-length") ?? 0);
  if (len > MAX_BYTES) return NextResponse.json({ ok: false, error: "too large: send at most 50 samples per push" }, { status: 413 });
  const text = await req.text();
  if (text.length > MAX_BYTES) return NextResponse.json({ ok: false, error: "too large: send at most 50 samples per push" }, { status: 413 });
  let body: { samples?: unknown; meta?: unknown };
  try {
    body = JSON.parse(text);
  } catch {
    return NextResponse.json({ ok: false, error: "send JSON" }, { status: 400 });
  }
  const samples = Array.isArray(body?.samples) ? body.samples : [];
  const meta = body?.meta && typeof body.meta === "object" && !Array.isArray(body.meta) ? body.meta : {};

  const received = new Date().toISOString();
  const { data, error } = await serviceRoleClient().rpc("house_ingest", {
    p_key_hash: await hashHouseKey(key),
    p_samples: samples as never,
    p_meta: meta as never,
  });
  if (error) return NextResponse.json({ ok: false, error: "could not store the samples", received_at: received }, { status: 500 });
  const r = (data ?? {}) as { ok?: boolean; error?: string };
  if (!r.ok) return NextResponse.json({ ...r, received_at: received }, { status: r.error === "unknown_key" ? 401 : 400 });
  return NextResponse.json({ ...r, received_at: received });
}
