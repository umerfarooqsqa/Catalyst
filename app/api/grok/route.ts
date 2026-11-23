import { NextResponse } from "next/server";
import { LIBRARY_COLLECTIONS, LIBRARY_PLATFORMS, PRIORITIES, SEVERITIES, STATUSES, areaKeys, checkGrokKey, db, handle } from "@/lib/grok-api";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * GET /api/grok: a key check plus the API's own description and the values its fields accept, so Grok
 * can find its way without a separate document (the full guide is docs/grok-api.md).
 */
export const GET = handle(async (req: Request) => {
  const authError = checkGrokKey(req);
  if (authError) return authError;
  const { data: cats } = await db().from("bug_categories").select("name").order("name");
  return NextResponse.json({
    ok: true,
    api: "catalyst Grok API v1",
    auth: "header X-Api-Key: <key> (or Authorization: Bearer <key>)",
    endpoints: {
      "GET /api/grok/projects": "every project with its versions and bug counts (?platform=android|ios|tradecast)",
      "GET /api/grok/projects/{id}": "one project (id, exact name or house) with its versions and all its bugs",
      "GET /api/grok/bugs": "bugs, filtered: ?project= &platform= &status=a,b &severity= &source= &q= &updated_since= &limit= &offset=",
      "GET /api/grok/bugs/{id}": "one bug with its comments",
      "POST /api/grok/bugs": "file a bug: {project, title, description?, steps_to_reproduce?, severity?, priority?, area?, category?, version?, library_entry_id?, key?, platform?}",
      "PATCH /api/grok/bugs/{id}": "change a bug: {status?, severity?, priority?, title?, description?, steps_to_reproduce?, area?, category?, version?, note?}",
      "POST /api/grok/bugs/{id}/comments": "comment on a bug: {content}",
      "GET /api/grok/library": "Master Bug Library: ?platform=android|ios|generic|tradecast &collection=java_to_flutter|none &severity= &q= &updated_since= &limit= &offset=",
      "POST /api/grok/library": "add a library entry: {title, platform, description?, steps_to_reproduce?, severity?, category?, area?, tags?, collection?, force?}",
    },
    values: {
      status: STATUSES,
      severity: SEVERITIES,
      priority: PRIORITIES,
      area: await areaKeys(),
      category: (cats ?? []).map((c) => c.name),
      library_platform: LIBRARY_PLATFORMS,
      library_collection: LIBRARY_COLLECTIONS,
    },
  });
});
