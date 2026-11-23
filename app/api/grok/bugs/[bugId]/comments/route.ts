import { NextResponse } from "next/server";
import { TEXT_MAX, bad, checkGrokKey, db, grokComment, handle, isUuid, readJson, str } from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * POST /api/grok/bugs/{id}/comments {content}: a comment on the bug, live at once. It has no author,
 * starts with "Grok: " and shows as written by Grok; the bug's people are notified as for any comment.
 * -> 201 {comment: {id, content, created_at}}
 */
export const POST = handle(async (req: Request, ctx: { params: Promise<{ bugId: string }> }) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const { bugId } = await ctx.params;
  const body = await readJson(req);
  if (body instanceof NextResponse) return body;
  const content = str(body.content);
  if (!content) return bad("content is required");
  if (content.length > TEXT_MAX) return bad(`content is longer than ${TEXT_MAX} characters`);
  if (!isUuid(bugId)) return bad(`no bug ${bugId}`, 404);
  const { data: bug, error } = await db().from("bugs").select("id").eq("id", bugId).maybeSingle();
  if (error) throw new Error(error.message);
  if (!bug) return bad(`no bug ${bugId}`, 404);
  const comment = await grokComment(bugId, content);
  return NextResponse.json({ comment }, { status: 201 });
});
