import { NextResponse } from "next/server";
import { serviceRoleClient } from "@/lib/supabase/admin";

export const runtime = "nodejs";

/**
 * A house agent asks to be monitored (migration 0084). No secret is needed: the agent made its own key
 * and sends only its sha256. The house then waits on House health until QA or an admin approves it;
 * until then its pushes are refused and its samples wait in its outbox.
 *
 * POST {house, key_hash, key_prefix, host}
 *   -> {status: "pending" | "active" | "revoked" | "key_in_use" | "busy" | "bad", known?}
 */
const HASH_RE = /^[0-9a-f]{64}$/;

export async function POST(req: Request) {
  if (Number(req.headers.get("content-length") ?? 0) > 4096) return NextResponse.json({ status: "bad" }, { status: 413 });
  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ status: "bad", error: "send JSON" }, { status: 400 });
  }
  const house = typeof body.house === "string" ? body.house.trim() : "";
  const keyHash = typeof body.key_hash === "string" ? body.key_hash.toLowerCase() : "";
  if (!house || house.length > 80 || !HASH_RE.test(keyHash)) {
    return NextResponse.json({ status: "bad", error: "house (1-80 characters) and key_hash (sha256 hex) are required" }, { status: 400 });
  }
  const str = (v: unknown, n: number) => (typeof v === "string" ? v.slice(0, n) : "");
  const { data, error } = await serviceRoleClient().rpc("house_enrol", {
    p_name: house,
    p_key_hash: keyHash,
    p_key_prefix: str(body.key_prefix, 12),
    p_host: str(body.host, 64),
  });
  if (error) return NextResponse.json({ status: "error", error: "could not record the request" }, { status: 500 });
  const r = (data ?? {}) as { status?: string };
  const code = r.status === "busy" ? 429 : r.status === "bad" || r.status === "key_in_use" ? 400 : 200;
  return NextResponse.json(r, { status: code });
}
