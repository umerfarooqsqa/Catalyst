# CLAUDE.md — Catalyst IT Solutions

This file is project memory for Claude (via Claude Code or claude.ai) when working on this
codebase. Read this in full before making changes. Keep it updated as decisions change —
treat it as the source of truth for *why* things are built the way they are, not just *what*
exists in the code.

## What this is

An internal task-management and bug-tracking web app for Catalyst IT Solutions. Built for a
team of 10–50 people testing and developing multiple apps. Combines requirement traceability,
QA bug tracking, and developer task management in one system, with a reusable "master bug
library" so testers don't retype bugs they've already documented on other apps.

Not a generic project-management clone — the two things that make this system specific to how
this team works are:
1. **The master bug library.** A shared, cross-project, searchable table of bugs. When a
   tester finds a bug similar to one seen before, they pull it from the library and it copies
   in as a new, independent, editable row (no live link back to the master entry — see
   "Master library reuse behavior" below).
2. **Requirement → Test Case → Bug traceability.** QA writes requirements, writes test cases
   against them, and bugs can link back to the requirement they violate.

## Tech stack

Why this stack: one codebase for frontend+backend, Postgres for the relational
requirement→test case→bug traceability, and Supabase gives auth/storage/RLS/realtime out of
the box instead of hand-building each. Firebase/Firestore was considered and rejected — the
data model here is relational, not document-shaped.

## Supabase project

- Project ref: `axlvyftdvwpxmlnglsvs` (region `ap-south-1`) — this is the project actually
  holding all app data. **Note:** an earlier project (`jdzgctelcsrqocwmpngu`) was created first
  during initial scaffolding on 2026-09-09 and is referenced by its old name in some git
  history, but real development shifted to `axlvyftdvwpxmlnglsvs` within the same day and that
  old project is now paused/inactive. If `.env.local` or this file ever drift back to the old
  ref, every Supabase call will fail outright (looks like a generic "Failed to fetch" in the
  browser) because the old project is suspended — always verify the ref against
  `NEXT_PUBLIC_SUPABASE_URL` before debugging further.
- Project URL: `https://axlvyftdvwpxmlnglsvs.supabase.co`
- Anon/publishable key (safe to expose client-side — RLS gates all actual data access):
  ```
  eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF4bHZ5ZnRkdndweG1sbmdsc3ZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg5MzgwNzgsImV4cCI6MjEwNDUxNDA3OH0.BHQrPyT8MauUc4lXIGiPC9EW-EYV4TuUOILKYRe2VzM
  ```
- Publishable key (newer format, same purpose): `sb_publishable_IRbQfpZI6zRpySWEO0Rz0A_SlyHFWEF`
- These belong in `.env.local` (gitignored — don't commit the file itself, even though the
  values above are safe to read) as:
  ```
  NEXT_PUBLIC_SUPABASE_URL=https://axlvyftdvwpxmlnglsvs.supabase.co
  NEXT_PUBLIC_SUPABASE_ANON_KEY=eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6ImF4bHZ5ZnRkdndweG1sbmdsc3ZzIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODg5MzgwNzgsImV4cCI6MjEwNDUxNDA3OH0.BHQrPyT8MauUc4lXIGiPC9EW-EYV4TuUOILKYRe2VzM
  ```
- **service_role key is now configured and in use.** It lives only in `.env.local` under
  `SUPABASE_SERVICE_ROLE_KEY` (no `NEXT_PUBLIC_` prefix, so it's never bundled client-side) —
  never write the value into this file or any committed file. It's consumed exclusively via
  `getAdminClient()` in `lib/supabase/admin.ts`, which re-checks the caller is an admin before
  returning the privileged client, and is used by the admin-only user-management server
  actions in `app/(app)/admin/actions.ts` (`createUser`, `setUserPassword`, `deleteUser`) to
  call the GoTrue admin API and bypass RLS. If this env var is ever missing, those three
  actions throw immediately and the failure surfaces as a generic uncaught Server Component
  error — check `.env.local` first before debugging further.
- Schema was created via a single SQL script run in the Supabase SQL Editor (see
  `/supabase/schema.sql` in this repo for the canonical copy — keep it in sync with the live
  DB; any future schema change should be added as a new migration file, not by editing that
  file in place, once migrations are set up).

## Roles & permissions model

| Role | Summary |
|---|---|
| `admin` | Full control: manage users, projects, requirements, SLA settings, all sheets |
| `qa` | Create requirements/test cases, log bugs, reuse from master library, assign tasks |
| `dev_app` | App-specialty developer — sees/updates bugs & tasks assigned to them |
| `dev_web` | Web-specialty developer — same as above, different specialty tag |
| `viewer` | Read-only (e.g. stakeholder/client) |

Role lives on `profiles.role`. `specialty` (`app` / `web`) is only meaningful for dev roles and
is used to route bug/task assignment to the right kind of developer. `project_members` allows
a per-project role override if someone needs different permissions on a specific project.

**RLS status:** enabled on every table, but only baseline policies exist so far (profiles are
readable by any authenticated user; users can edit their own profile). Full role-based
policies per table (who can insert/update/delete bugs, tasks, requirements, etc. based on
`profiles.role` and `project_members`) are a known TODO — do not assume they exist yet, and
flag this to the user before treating any environment as production-ready.

**⚠ Note (2026-09-12): the table above and the two paragraphs after it are stale.** The fixed
`qa`/`dev_app`/`dev_web`/`viewer` role enum and `specialty` column described here were replaced
by migration `0011_roles_table.sql` with a configurable `roles` table (admins can add roles
like "Android"/"iOS"/"Backoffice") carrying a permission **level**: `admin` / `manager` /
`contributor` / `viewer` (`lib/permissions.ts`, `lib/types/models.ts` `RoleLevel`). Full
role-based RLS now exists per table (see `supabase/migrations/0002_helpers_and_rls.sql` and
`0011_roles_table.sql`) — the "known TODO" above is also stale. This note is left in place
rather than rewriting the section above so the history stays visible; treat `lib/permissions.ts`
+ the migrations as the source of truth over the stale text above until someone does that
rewrite.

### Platform visibility, developer rights on bugs, comments (2026-09-29, migration 0034; applied 2026-09-29 via the Management API and deployed as `00db2094-2ea6-4832-a887-f4fcfa5c5108`)
- **Platform per role:** `roles.platform` is `android`, `ios` or null. The seeded `android`/`ios` roles have it set, and admins choose it on Admin → Roles ("Sees projects").
- **What a platform-bound user sees:** only that platform's projects and everything in them (bugs, releases, tasks, requirements, test cases, attachments and their files, comments, automation runs/jobs/folders), plus that platform's Bug Library entries. Projects with no platform are hidden from them. Roles with no platform (admin, QA, backoffice, viewer) are unchanged.
- **Enforcement:** RLS, via `user_platform()`, `can_see_project()`, `can_see_bug()` and `can_see_task()`, all SECURITY DEFINER. Pages need no change: the project layout already 404s a project RLS hides.
- **Developers (contributor level) on bugs:** they can view, comment, attach files, and move a bug they can see to **In progress** or **Fixed** (open/reopened → in progress/fixed, in progress → fixed). "Mark fixed" takes an optional note for QA, posted as a comment.
  - They cannot edit fields, close, reopen, set ready for retest, assign, change the version, delete or bulk-edit, and they can't touch a closed bug.
  - The UI hides these controls instead of disabling them. Text shows read-only, the status picker lists only the allowed statuses, the bulk toolbar and the `a`/`d` shortcuts are manager-only, and RetestList's Close is manager-only.
  - The rule is enforced by `bugs_update` (staff on visible projects) plus the `trg_bugs_developer_rights` BEFORE UPDATE trigger (only `status` may change, to in_progress/fixed). Service-role calls (automation API) and QA/admin are exempt.
  - `canEditBug` is now manager-only; `developerStatusTargets()` is in `lib/permissions.ts`.
  - Bug Library: "Copy to project…" is shown only to QA/admin (`canCreateBugs`); adding library bugs to projects isn't a developer's job. `bugs_qa_insert` RLS already refused it.
- **Comments** (`components/BugComments.tsx`):
  - Live updates (comments are added to the `supabase_realtime` publication).
  - Authors edit or delete their own; admins delete any. `comments.edited_at` is set by the `trg_comments_on_edit` trigger, which also allows only the text to change, and the comment shows "edited". Since migration 0068 (2026-11-02) the author may also become NULL, which is what deleting the author's account does; before, that trigger made Admin → Users → delete fail for anyone who had ever commented. The page now asks before deleting and shows why a delete failed.
  - Author role badge, and Ctrl+Enter to post. The insert policy also requires that the commenter can see the bug.
- **Not covered:** the requirement-documents storage bucket read policy is not platform-filtered, and task comments/drawer still use the old UI.

### Tradecast, a separate area (2026-10-28, migration 0064, decided with the user)
- **What:** Tradecast has its own projects list (`/tradecast`), its own Bug Library (`/tradecast/library`) and its own sidebar section ("Tradecast": Bug Library, its projects, "+" for a new Tradecast project). The main Projects list, sidebar Projects and Bug Library don't show Tradecast.
- **How:** a third value of `projects.platform`, `base_page.platform` and `roles.platform` ('tradecast'), so the 0034/0043 visibility rules apply unchanged: the seeded **Tradecast** role (contributor) sees only Tradecast (its sidebar shows only the Tradecast section; `/projects` and `/master-library` redirect it there); Android/iOS developers never see it; admins, QA and cross-platform categories (backend, DBA) see everything. `lib/tradecast.ts` holds the helpers; `getUserPlatform()` (`lib/auth.ts`) reads `user_platform()`.
- **Where it shows:** `MasterLibrary area="tradecast"` (one list, no Android/iOS tabs or WhatsApp button, copies only into Tradecast projects, Excel import goes to Tradecast), `ProjectsView area="tradecast"` (shared with `/projects`), project Settings → Platform and Admin → Roles offer Tradecast, a Tradecast project's new-bug suggestions come from the Tradecast library only. Automation stays Android/iOS.
- **Tradecast tab in the main Bug Library (2026-11-12, decided with the user, no migration):** `/master-library` also shows a **Tradecast** tab (after Generic Bugs) to anyone who can see Tradecast (`seesTradecast`: admins, QA, cross-platform categories); Android/iOS developers don't get it. It's the same list as `/tradecast/library`: entries copy only into Tradecast projects (the page now passes Tradecast projects to those users), and New entry / Excel import on that tab go to Tradecast. Generic Bugs no longer offer Tradecast projects in "Copy to project…" (`projectMatchesEntry`). The separate `/tradecast/library` page and the Tradecast role's redirect are unchanged.
- **Tested** on PGlite with the real visibility functions (13 checks): old check refuses Tradecast before 0064; one platform check per table after, unknown platforms still refused; admin/QA see it, an Android developer doesn't, a Tradecast developer sees only it.

### Web Tradecast, a second separate area (2026-11-23, migrations 0077 + 0078, asked by the user: "a separate project type named web tradecast where i can add projects"; both applied 2026-11-23 in the SQL editor and verified; deployed `9fa7cc96`)
- **What:** its own projects list (`/web-tradecast`, `app/(app)/web-tradecast/page.tsx` → `ProjectsView area="web_tradecast"`) and sidebar section ("Web Tradecast", "+" for a new project, its projects, "All Web Tradecast projects"). The main Projects list, sidebar Projects, the Tradecast list and the Bug Library's "Copy to project…" pickers don't show it.
- **How:** a fourth value of `projects.platform` and `roles.platform`, `web_tradecast`, so 0034/0043 visibility applies unchanged (checked: `can_see_project` etc. compare by equality). The seeded **Web Tradecast** role (contributor) sees only it; its team is sent from `/projects` and `/master-library` to `/web-tradecast` (`areaHome`). Admins, QA and cross-platform categories see everything. Helpers in `lib/tradecast.ts` (`WEB_TRADECAST`, `SEPARATE_AREAS`, `isSeparateArea`, `seesWebTradecast`, `areaHome`). Settings → Platform and Admin → Roles offer it; Grok's `GET projects?platform=` accepts it.
- **Web Tradecast Bug Library (migration 0078, asked for the same day):** `base_page.platform` also allows `web_tradecast`. `/web-tradecast/library` (`MasterLibrary area="web_tradecast"`, linked in the sidebar section) lists its entries; the main Bug Library shows a **Web Tradecast** tab to those who see it (`showWebTradecast`), like the Tradecast tab. Entries copy only into Web Tradecast projects (Generic Bugs never do), new entries and Excel imports on that page/tab go into it, and a Web Tradecast project's new-bug suggestions come from it. The Web Tradecast team is sent from `/master-library` to it. `MasterLibrary` now handles both separate areas through `ownArea` / `fixedArea` (was `tradecastArea` / `onTradecast`). Grok's library API accepts `web_tradecast`.
- **Tested:** tsc; 0077 + 0078 on PGlite (apply twice, values allowed, unknown refused, role seeded once); the new main-list filter returns the same 82 live projects as before (read-only).
- **Deploy order:** apply 0077 then 0078 first. Until then the pages and sidebar work, but creating a Web Tradecast project or library entry fails on the platform check.

### Crashlytics / Automation Testing / Manual Testing sections (2026-11-26, migration 0081, decided with the user)
- **What:** the user asked for "separate projects for crashlytics combining firebase and google, and separate for automation testing and separate for manual testing". Decided: **three sidebar sections** (group "Testing"), each listing every Android/iOS app; an app's page there shows only that kind of bug. **Bugs stay in the house's one project** (routing, developers, versions, emails unchanged), and the project's Bugs page still shows them all. Definitions: `lib/test-sections.ts`.
- **Crashlytics** (`/crashlytics`, `/crashlytics/[projectId]`): Firebase Crashlytics + Google Play vitals together.
  - **Front page:** per app, critical and open crash cards (`app_warnings` sources `crashlytics`/`vitals`), open crash bugs, the latest crash and ANR rate against Google's limit, and which monitors watch it (Firebase / Google Play).
  - **App page:** the 30-day crash and ANR rate trend (`components/VitalsTrend.tsx`, two small charts with Google's limit as a reference line, hover per day, table view; Android only), every open crash card through My Queue's `AppWarningsSection` (now loaded by the shared `lib/app-warning-cards.ts::loadWarningCards`, which My Queue uses too), and the bugs those cards were filed as (`app_warnings.bug_id`).
  - **History (0081):** `app_vitals_history` (project, day, `crash_rate`/`anr_rate`, rate, users). The vitals check (`lib/monitor/run.ts::saveRateHistory`) upserts the last 30 days of each rate on every run (one extra Google request per rate); best effort, so the check carries on without the table. Read like the crash cards: not developers, only visible projects.
- **Automation Testing** (`/automation-testing`): bugs with `source = 'automation'` and the runner's latest runs (`automation_runs` via `releases`).
- **Manual Testing** (`/manual-testing`): bugs with `source` `manual` or `whatsapp` (QA's own and the WhatsApp imports). "New bug" works only here; the other two hide it (`BugBoard`'s new `scope` prop: title, note, `allowNew`).
- **Who sees them:** Crashlytics and Automation Testing follow the database's rules for developers (contributor level). Crashlytics: QA/admin and **App health** members, developers included (crash cards since 0058; the rate history since 0082). Automation Testing: no developers (0036). Manual Testing: everyone. `canSeeSection(key, {level, skills})`; the sidebar gets `skills` through `AppShell`. Only in the main area (not Tradecast / Web Tradecast).
- **Found by testing (2026-11-26):** the first version hid Crashlytics from every developer and gave the history 0056's older rule, so App health developers (who read the cards since 0058) lost the section. Fixed in code; 0082 applied 2026-12-02 in the SQL editor (read back) and the fix deployed in `5daff6af`.
- **Shared loader:** `lib/project-bugs.ts::loadBugBoard(projectId, {sources | ids})` builds BugBoard's props for the project Bugs page and all three sections.
- **Counts:** `bug_section_counts(sources)` (0081, SECURITY INVOKER, so bugs' RLS applies) returns one row per app and status instead of every bug, which also stays under the API's 1,000-row cap.
- **Live (2026-11-26):** 0080 + 0081 applied in the SQL editor, deployed `0a0ac8ec`. Apply 0081 before deploying an older checkout: the two front pages count through `bug_section_counts`.

### Failure points: Kinetic MainServer register (2026-12-02, no migration, decided with the user; deployed `5daff6af`)
- **What:** the user asked to put the failure-point work (cats-infra `reference/failure-points.json`: 80 ways the CATS Kinetic MainServer, its release/deploy pipeline and the QA Console can fail, each with an ID like `FP-DP-H3`) into the portal "as a part of the bug tracking portal". `/failure-points` (sidebar → Testing → Failure points) lists them with search, area and severity filters, and a detail panel showing what happens, how it shows, recovery, recommended fix and source evidence.
- **Filing:** "File as bug" (QA/admin) files into the **Kinetic MainServer** project (no platform; created from the page by QA/admin on first use). `automation_key` `fp:<id>|<version>|<house>`, so the same failure on the same version and house is one bug, and filing it again opens the existing bug. The version becomes a release of the project if it doesn't exist. The bug text is rendered on the server from the bundled catalog. Everything the browser sends is redacted (FIX logon tags 554/925, passwords, tokens, private IPs / IP:port; versions like 8.2.4.3 are kept). Mapping:
  - severity: S1 → critical, S2 → major, S3 → minor, S4 → trivial;
  - category → role category: devops / database / backend, only when that key exists;
  - `source` is `manual`.
- **Deploy incident import:** `Deploy-MainServer.ps1` v3 (kinetic-mainserver PR #6) writes `_deploy\incident-*.json` on a house when a step fails. The page reads it in the browser, shows the matching failure points (the script's own matches first), and opens each prefilled for filing. The house itself never contacts the portal.
- **QA Console:** `GET/POST /api/automation/failure-points` (shared secret `AUTOMATION_INGEST_SECRET`, service role, no `created_by`) uses the same filing code (`lib/failure-points-server.ts::fileFailurePointBug`), so a bug filed from Umer's QA Console and one filed from the page dedupe together.
- **Who sees it:** everyone with `user_platform()` null (`canSeeFailurePoints`), the same people who see a no-platform project. Android/iOS/Tradecast-only roles are redirected to the dashboard and don't get the link.
- **Catalog:** `lib/failure-points/catalog.json` is a copy. After cats-infra changes, run `node scripts/sync-failure-points.mjs <cats-infra>/reference/failure-points.json`, then rebuild and deploy. The script validates IDs, severities, categories and symptom regexes, and drops `repos` (local paths).
- **Tested (2026-12-02):**
  - tsc and `next build` pass.
  - 32 unit checks on `lib/failure-points.ts`: redaction, classification of the three real incident files from scratch deploy tests, dedupe key equal to the QA Console's, and rendering of all 80 entries.
  - `next start` locally:
    - the page and file-bug route redirect signed-out visitors to `/login`;
    - the automation route answers 401 without or with a wrong secret, 400 for an unknown ID or a bad version, and 409 while the project doesn't exist (nothing written).
  - **Not checked signed in or by eye** (no portal login on the build PC).

### House Monitor: live failure points from each Kinetic house (2026-12-02, migration 0083 and the seed applied 2026-12-02 in the SQL editor: 84 entries, 34 rules, cron job scheduled; deployed `da76d3d0`)
- **What:** the user asked to monitor "firewall, disconnections on clients machine and all failure points that needs constant monitoring just like crashalytics does". Each house runs kinetic-mainserver `ops/monitor/House-Monitor.ps1`: a Scheduled Task every minute, pushing every 2 minutes. It sends readings (the `monitorSignals` in the catalog) to `POST /api/automation/house` with its own key, in header `x-house-key`. Only the key's sha256 is stored in `houses.key_hash`.
- **Keys: nobody handles one (migration 0084, 2026-12-03, the user asked to remove the key system; applied 2026-12-03, deployed `8e887901`).**
  - The agent makes its own key on its first run (DPAPI on the house) and sends only its sha256, with the house name, to `POST /api/automation/house/enrol` (`house_enrol`, service_role). The hash waits in `houses.pending_key_hash`.
  - QA or an admin presses **Approve** on House health (`house_approve`: the pending hash becomes `key_hash`) or **Reject** (`house_reject`: a never-approved new house is deleted; on a known house the request is dropped).
  - Until approval, pushes get 401 and the agent keeps its samples, retrying every 5 minutes.
  - A stranger can only add a pending entry (30 an hour, 50 unapproved houses at most).
  - The 17 keys made on 2026-12-02 by the old Add house / New key buttons were retired when 0084 was applied (2026-12-03). The UI for making keys is gone. `house_create`/`house_rekey` remain in the database but are unused.
  - 0084 tests run at the end of `supabase/tests/0083_house_monitor.test.mjs`: 87/87 on 2026-12-03.
- **Rules run in Postgres** (`house_ingest`), not in the Worker. The route must not import the catalog (10 ms CPU on the free plan). The catalog's `monitor` rules live in `house_rules` / `fp_catalog`, loaded by `supabase/seed/fp_catalog_load.sql`. `scripts/sync-failure-points.mjs` writes that file: **run it in the SQL editor after 0083 and after every catalog change.**
  - A null reading means "not collected": the rule keeps its state.
  - `house.*` signals are worked out by the server, never taken from the agent.
- **Cards** go through `app_warnings_sync`, with sources `house:<id>`, `house:<id>:silent` and `house:<id>:deploy`, and kinds `house_s1`..`house_s4`.
  - Fingerprint `fp:<FP>:<house id>`.
  - S1 is red and waits for a person; S2–S4 are amber and close themselves.
  - Levels `houses` (S1/S2, bell and email) and `houses_other` (S3/S4) are in `lib/monitor/levels.ts` and `app_warning_category`; **keep the two in step**.
  - `app_warning_notify` sends house cards to **QA/admin** (role level admin or manager, platform null), not App health, and links them to `/house-health/<id>`.
- **S1 files a bug** (`house_file_bug`, from the 0065/0066 trigger, which now checks for a house branch first). It uses the Failure points page's key `fp:<id>|<version>|<house>`, so the page, the QA Console and the monitor share one bug, and a comeback reopens it.
- **Silence:** pg_cron `catalyst-house-monitor` runs every 2 minutes (`house_monitor_sweep`). No push for `silent_minutes` (6) raises FP-MS-19: S1 in market hours if FIX was last seen down, S2 in market hours, S3 outside. The sweep also rolls samples into `house_history` (hourly, kept 90 days) and deletes `house_samples` older than 48 h.
  - Market hours live in `house_monitor_config`. The default is Mon–Fri 09:00–16:00 Asia/Karachi, **NOT VERIFIED**.
- **UI:**
  - `/house-health`: list, Waiting for approval (Approve / Reject), Revoke.
  - `/house-health/[houseId]`: cards, 24 h and 30-day strips (`components/HouseTimeline.tsx`), newest readings.
  - Sidebar → Testing → House health.
  - My Queue shows house cards to QA/admin: `loadWarningCards` with `houses: "only" | "exclude"`, and the `AppWarningsSection` `scope` prop.
  - Failure points shows "Live on N houses".
  - Who sees it: `canSeeFailurePoints` (`user_platform()` null), the same as RLS on `houses`. `houses.key_hash` is never granted to `authenticated`.
- **Agent routes:** `GET /api/automation/house/rules` gives the ErrorLogs signatures. The agent counts them on the house; log text never leaves the house.
- **Tested (2026-12-02):**
  - `supabase/tests/0083_house_monitor.test.mjs` passes 66 checks on PGlite, using the real 0060/0062/0075 functions and the real catalog.
  - tsc and `next build` pass.
  - The agent was run against a fake MainServer and a fake portal: the allowlist held, the backlog went in batches of 50, an incident was sent once, and the dialog was detected.
  - Live: routes answer 401 as expected; warm push CPU 6–11 ms, which is at the free plan's 10 ms edge (deploy log). **Not done:** and the QA-box pilot. Docs: cats-infra `decisions/2026-12-02-house-monitor-pushes-to-catalyst.md`, `runbooks/add-a-house-to-monitoring.md`.

### Project developer + My Queue actions (2026-09-29, migration 0035; applied and deployed as `80ca7b9a-418c-41e9-9cba-8ed653c51efa`, rollback `npx wrangler rollback 00db2094-2ea6-4832-a887-f4fcfa5c5108`)
- **"Project developer"** bar on the Bugs page (QA/admin pick one; others see the name). It calls `assign_project_developer(project, developer)`, a SECURITY INVOKER function that is QA/admin only. It:
  - sets `projects.assigned_developer_id`;
  - assigns every open, **unassigned** bug to that developer (bugs already assigned keep their assignee);
  - makes `trg_bugs_default_assignee` give every new unassigned bug in the project to them, from the UI, the library or automation.
- **Platform check:** `trg_projects_check_developer` refuses a developer whose role platform differs from the project's. Assignee pickers now offer only people who can see the project (role platform none or equal), and the developer list shows contributor-level roles.
- **My Queue:**
  - Bugs have **Start** / **Mark fixed** (the developer transitions from 0034); fixed bugs show "waiting for QA".
  - Tasks have **Start** / **Mark done → approval**, which sets `pending_approval`. An admin's "Mark done" goes straight to done, since done still needs admin approval (0017).
  - Components: `components/QueueActions.tsx`.
- **Tested** in a rolled-back transaction as a real admin and developers: 4 open bugs assigned, a new bug auto-assigned, an Android developer on an iOS project refused, a developer calling the function refused.

### Automation hidden from developers (2026-09-29, migration 0036; deployed `1827c7ff-990d-4d18-94df-74b900c43003`, rollback `npx wrangler rollback 80ca7b9a-418c-41e9-9cba-8ed653c51efa`)
- **Hidden for contributor-level roles (developers):** the sidebar's Automation link, each project's Automation tab (runner folder, stats, jobs) and both pages. The pages redirect: `/automation` goes to the dashboard, a project's automation page to the project. This uses `canSeeAutomation` in `lib/permissions.ts`.
- **In the database:** `project_automation`, `automation_runners` and `test_jobs` select policies exclude `is_contributor()`. Verified: an Android developer reads 0 folders, 0 runners and 0 jobs; an admin reads 16, 1 and 13.
- **Unchanged:** automation writes use the service role. The bug drawer's Automation box was already manager-only.

### App versions written by QA + confirming a version's bugs (2026-09-30, migration 0037; applied 2026-10-01, deployed `438d9f04-b4f4-4866-af61-f9f4b8f4c5f0`)
- **App versions panel** (`components/VersionsPanel.tsx`, top of the Bugs page):
  - **Everyone** (developers included) sees each version (release), which one is current, and its bug count with how many are confirmed. Clicking a version filters the board.
  - **QA/admin** add a version with "+ Add version" (`addAppVersion` in `app/(app)/projects/actions.ts`, RLS `releases_qa_insert`), optionally making it the project's current version. That is the default for new bugs. Automation still waits for that version's release notes.
- **Confirming:** "Review & confirm" lists the version's unconfirmed bugs, ticked. QA unticks any that belong elsewhere and confirms the rest. The drawer has "Confirm vX" / "undo" per bug.
  - **Columns:** `bugs.version_confirmed_at` / `version_confirmed_by`.
  - **Trigger `trg_bugs_version_confirmation`** stamps the time and `auth.uid()` (never the client's values), clears the confirmation whenever `release_id` changes (including automation re-pointing), and refuses to confirm a bug with no version.
  - **Developers** can't change either column (0034's developer-rights trigger).
- **Shown everywhere:** `components/VersionChip.tsx` ("v1.0.7 ✓" = confirmed, grey = not confirmed yet, amber "no version") appears on the Bugs sheet and cards, My Queue, the Retest list and the drawer ("✓ confirmed by X, date" / "not confirmed by QA yet"). The Excel export has a "Version Confirmed" column.
- **Deploy order:** apply 0037 **before** deploying. The Bugs and Retest pages join `profiles!bugs_version_confirmed_by_fkey`, which fails until the column exists.

### "Marked fixed" alerts the tester and every admin (2026-09-30, migration 0038; applied 2026-10-01)
- **What changed:** `public.bugs_notify()` (0003) is replaced. A move to `fixed`, by anyone, sends one `retest_ready` notification to the bug's tester (`created_by`), every user whose role level is `admin`, and the assignee if someone else marked it. The person who marked it is never notified. The message says who marked it fixed and in which version: 'Bug "X" was marked fixed by Ali in v1.0.7. Please retest it.'
- **No duplicates:** it replaces the generic "moved to fixed" ping. Other status changes, assignment and ready-for-retest pings are unchanged.
- **Automation bugs** have no `created_by`, so only the admins (and the assignee) hear about them.
- **Opening the bug from a notification (2026-09-30):**
  - **Link:** every bug notification (bell and Notifications page) links to `/bugs/<id>` (`app/(app)/bugs/[bugId]/page.tsx`). That route looks the bug up under the viewer's session (RLS) and redirects to `/projects/<project>/bugs?focus=<id>`, where the drawer opens; a bug the viewer can't see is a 404. Before, links went to `/my-queue?bug=`, which ignores the parameter and lists only the viewer's own bugs, so an admin never reached the bug.
  - **Bugs page:** `BugBoard` also opens the drawer when `?focus=` changes on an already open page. Closing the drawer removes the parameter, so a later link to the same bug opens it again. Clicking a notification marks it read.
  - **Tasks, the same way:** task notifications link to `/tasks/<id>` (`app/(app)/tasks/[taskId]/page.tsx`), which redirects to `/projects/<project>/tasks?focus=<id>`; `TaskBoard` opens that task's drawer, where an admin approves or sends it back. RLS applies: a developer only reaches tasks they may see (0017). Web Push already used `?focus=` for tasks, which the Tasks page ignored until now.
- **Instant in the app:** the bell is live over realtime (0016) for anyone with the portal open.
- **Push to closed apps (switched on 2026-10-27):** the 0016 webhook needs `private.settings` rows `push_dispatch_url` / `push_dispatch_secret` and the same value as the worker secret `PUSH_DISPATCH_SECRET`. Until 2026-10-27 none existed, so no push was ever sent and only email reached anyone with the portal closed (found by the 2026-10-27 test run). Never put the secret in `.env.local` (it would be baked into the bundle and override the worker secret).
- **Push fixes (2026-10-27):** "Send test" files a real notification (the whole trigger → pg_net → dispatch path; before it pushed directly and passed while the real path was off). Subscriptions are saved through `/api/push/subscribe` (moves an endpoint to whoever is signed in; the service worker renews a rotated subscription itself on `pushsubscriptionchange`, with no page open); the bell re-saves the device's subscription on every load; sign-out forgets the device; the toggle shows "on" only when the server has the row. Pushes live 4 days (TTL) and each notification is its own entry (no longer replaced per bug). The bell and Notifications page reload on reconnect / tab focus (missed realtime events aren't replayed).
- **Emails (2026-10-27, migration 0060):** task notifications are emailed (only bugs were); bug assignments and comments are instant, other bug changes batch with a 30-minute fallback (`project_email_settings.fallback_minutes`, was 4 hours). Admin → Users warns about people with no "Bug emails go to" address (they get no email at all).

### Lead and junior developers (2026-10-01, migration 0040; applied 2026-10-01 via the Management API, deployed `438d9f04-b4f4-4866-af61-f9f4b8f4c5f0`, rollback `npx wrangler rollback 99d3b7ea-a59d-43c7-85a4-9250b43dcfc5`)
- **Rank:** `profiles.dev_rank` is `lead`, `junior` or null (a regular developer). An admin sets it on Admin → Users, next to the role. It is saved only for contributor-level (developer) roles, and cleared otherwise (`updateUser`).
- **Handing on:** a lead developer can hand a bug or task **assigned to them** to a junior developer who can see the project (same platform rule as `can_see_project`). They can then move it to another junior or take it back. Any junior on the platform qualifies; there are no fixed teams.
  - **Where:** My Queue (`DelegateSelect` in `components/QueueActions.tsx`): "Hand to junior…" on the lead's own cards, plus a "Handed to junior developers" section with "Reassign…" / "↩ Take it back". The junior's cards show "from <lead>".
  - **Tracking:** `bugs.delegated_by` / `tasks.delegated_by` hold the lead. Only the triggers set them. A QA/admin or automation reassignment clears them, since the item is no longer the lead's to hand on.
  - **Rights:** the junior works the item with the usual developer rights (0034 bugs, 0017 tasks). On a handed-on task the lead may only reassign or take it back. The lead keeps seeing it: `tasks_select`, `tasks_update` and `task_audit_log_select` all gained `delegated_by = auth.uid()`.
  - **Enforcement:** `delegation_target()`, called from `bugs_enforce_developer_rights` (0034, extended) and the new `trg_tasks_enforce_delegation`. A non-lead developer still can't reassign anything.
- **Role changes are admin-only now:** `profiles_update_self` (0002) let any user update their own row, `role` included, so anyone could make themselves an admin through the API. `trg_profiles_protect_admin_fields` refuses `role`/`dev_rank` changes unless the caller is an admin (or the service role).
- **Not covered:** the lead isn't notified when the junior marks the item fixed or done; the bug/task drawers don't show "handed on by".
- **Tested** before applying, in one rolled-back transaction with 0037–0040 and synthetic users: 32 checks, 0 failures. Covered: hand on / move to junior 2 / take back (bugs and tasks), refusals (iOS junior, unranked developer, someone else's bug, editing a handed-on item, a junior reassigning or clearing `delegated_by`), the lead still seeing the task and its history, QA reassignment clearing `delegated_by`, and self-promotion to admin or lead refused.
- **Deploy order:** apply 0040 **before** deploying. My Queue joins `profiles!bugs_delegated_by_fkey`, which fails until the column exists.

### Frontend / backend bugs (2026-10-01, migration 0041; applied 2026-10-01 after a 23-check rolled-back test, deployed `81f2f167-b1fc-4b53-8f6b-827582b4079b`, rollback `npx wrangler rollback 438d9f04-b4f4-4866-af61-f9f4b8f4c5f0`)
- **What it means (decided with the user):** frontend = the app UI (screens, layout, navigation); backend = the trading server/API (wrong data, failed orders, feed, login service). `bugs.area` and `base_page.area` are `frontend`, `backend` or null ("not set").
- **Suggested, never forced:** `lib/bug-area.ts::suggestArea` scores whole-word hints (built-in, plus each category's `keyword_hints` toward its `bug_categories.default_area`, plus 2 for the chosen category's area); a tie gives no suggestion. Admin → Categories sets each category's "Usually".
- **Who sets it:** QA/admin. It is required in "Log a bug" (pre-filled by the suggestion). Developers can't change it: 0040's developer-rights trigger already refuses every column but status.
- **Where it shows:**
  - Bugs page: Area column (editable, sortable), "Area" filter (incl. "Not set"), card badge, bulk "Set area…", export column, and "Classify N bugs" (`components/ClassifyAreaDialog.tsx`: every open not-set bug with its suggestion pre-picked).
  - Drawer: area select with the suggestion and "Use it"; "Copy to iOS/Android" copies it.
  - Bug Library: filter, per-entry select, new-entry field, import column (`area`/`layer` headers, else suggested), export; copying to a project or platform carries it.
  - My Queue, Retest and the project overview ("Open bugs by area"). `components/AreaChip.tsx` is the badge.
- **A developer per area:** `projects.frontend_developer_id` / `backend_developer_id`; `assigned_developer_id` (0035) is now the developer for bugs with no area and the fallback. The Bugs page bar has three pickers. `assign_project_developer(project, developer, area)` sets one and assigns that area's open, unassigned bugs; `trg_bugs_default_assignee` routes a new bug by its area.
  - **Moving with the area:** `areaPatch()` moves an open bug to the new area's developer only when it is unassigned or still with the developer its old area routed it to. A bug assigned by hand, or handed to a junior, keeps its assignee. The drawer and bulk/classify have a checkbox for it; the sheet cell always applies it.
  - The new columns started as a copy of `assigned_developer_id`, so routing was unchanged until QA picked someone.
- **Automation:** the aktrade runner sends `area` per failure (conftest `_test_area`: API-only test = backend, else frontend) and in "Export to catalyst". Without it, `areaFromTestKey` derives it from the test path (`akdapiautomation/` = backend, `tests/` = frontend). An existing bug's area is never overwritten by automation. The auto-test "File as bug" form has an area select.
- **Deploy order:** apply 0041 **before** deploying (the pages read the new columns).
- **Four areas + skills (2026-10-01, migration 0042; tested in a rolled-back transaction, 15 checks; applied and deployed `87a0ab75-b44c-4f08-977b-78f94dfaf14e`, rollback `npx wrangler rollback 81f2f167-b1fc-4b53-8f6b-827582b4079b`):**
  - **Areas:** also `database` (DBA: queries, missing/duplicate records, deadlocks) and `devops` (servers, deployments, downtime, SSL, gateways), on bugs, the library and category defaults. The suggestion has hints for both; a phrase hint counts 2, a word 1.
  - **A developer per area:** `projects.database_developer_id` / `devops_developer_id`, same platform check, routing and `assign_project_developer` support. They start empty, so those bugs go to the no-area developer until QA picks someone. The Bugs page bar has five pickers.
  - **Skills:** `profiles.skills text[]`, any combination of the four (decided with the user: one person can have several). Admin → Users has a tick box per skill; only an admin can change them (`trg_profiles_protect_admin_fields`).
  - **What skills do:** an area's developer picker lists the developers with that skill (`peopleForArea`; everyone while nobody has it yet). A bug's assignee lists show people with the bug's area skill first (`components/AssigneeOptions.tsx`).
- **Role categories (2026-10-01, migration 0043; tested in a rolled-back transaction, 34 checks; applied and deployed `fa009755-21b5-4906-8f3b-61d8aeca513b`. Don't roll back to an earlier build: they read the project columns 0043 dropped):** the fixed four areas became an admin-managed list, and tasks use it too (decided with the user).
  - **Admin → Role categories** (`app/(app)/admin/role-categories/page.tsx`, actions in `app/(app)/admin/actions.ts`):
    - add, rename, recolour, reorder or delete a category; each has keywords for the suggestion;
    - add or remove people (their `profiles.skills`), and see each person's open work and who is "next up".
    - **Keys never change.** Deleting a category clears it from bugs, tasks, library entries, bug-category defaults and people, and drops its project people.
  - **`role_categories`** (key, label, short_label, description, keywords, color, sort_order) replaces the hard-coded lists and check constraints. `bugs.area`, `tasks.area`, `base_page.area` and `bug_categories.default_area` reference its key. `profiles.skills` is checked by `trg_profiles_validate_skills`. Readable by anyone (anon too, like bug categories); admin-only writes; audited.
  - **`project_area_developers`** (project, area, developer) replaces `projects.frontend/backend/database/devops_developer_id`, which were copied over and dropped. `assign_project_developer(project, developer, area)` writes it.
  - **Auto-assignment:**
    - **Tasks:** a task with a category and no assignee goes to the least busy person in it who can see the project (`least_busy_in_category`: fewest open tasks + open bugs, ties by name, assignable roles only). The assignee is notified (`trg_tasks_notify_insert`; `tasks_notify` only fires on update).
    - **Bugs:** a bug with a category goes to the project's person for it, else the least busy person in it, else `assigned_developer_id`.
  - **Categories that span Android and iOS (`role_categories.all_platforms`; decided with the user: backend and DBA work isn't platform-specific).** Seeded on for backend and database; a tick box on the admin page.
    - **Assignment:** people in such a category can be a project's person for it and be auto-assigned its work on any platform's project. `least_busy_in_category` and `project_area_developers_check` skip the platform rule for it.
    - **Visibility:** `user_platform()` (0034, replaced) is NULL for them, so they see every platform's projects and everything in them.
    - **Unchanged:** a platform-specific category (frontend) still follows the role's own platform (`profile_platform()`, unchanged). The Bugs page pickers offer cross-platform people only for cross-platform categories.
    - **Tested:** 8 more checks (34 total), including an iOS-role backend person getting, and seeing, an Android backend task while being refused as its frontend person.
  - **App:** `getRoleCategories()` (`lib/data.ts`, cached, tag `role-categories`) is loaded once by the app layout into `RoleCategoriesProvider` (`components/RoleCategories.tsx`). Components read it with `useRoleCategories()`. `lib/bug-area.ts` is now data-driven (`suggestArea(text, roleCats, bugCats, bugCategoryId)`, `categoryOf`, `isArea`, `shortLabel`, colours by name). Automation routes validate an `area` against the table.
  - **Tasks page:** Category column, filter, badge and export. "New task" suggests the category and offers "Auto: least busy in …" as the assignee.
  - **Deploy order:** apply 0043 and deploy **together**. 0043 drops the four project columns that the previous build's Bugs page reads, and the new build reads `project_area_developers`.
- **Admin verify queue (2026-10-01, deployed `87a0ab75`):** My Queue shows admins "Fixed: waiting for you to verify": every fixed / ready-for-retest bug across projects, latest first (2026-10-22, by request), with who marked it fixed and when (from `audit_log`), and Close / Reopen (`VerifyFixActions` in `components/QueueActions.tsx`). No migration.
- **"Logged" time on bugs (2026-10-02, no migration, deployed `ae9375d8`):** `bugs.created_at` shows as a sortable "Logged" column on the Bugs sheet, on cards, in the drawer, on My Queue bug cards and as "Logged At" in the export. `components/LocalTime.tsx` renders it after mount in the viewer's time zone (the server renders in UTC, and a mismatched hydration would keep the server's text).

### Team activity heatmap (2026-10-07, migration 0053; applied, deployed `37fae780`)
- **Where:** "Team activity: assigned and completed" on the Dashboard, QA/admin only (`components/TeamActivityHeatmap.tsx`). One row per person, one column per day (Asia/Karachi), with two heatmaps: Assigned and Completed. Switches: 14/28/90 days, Bugs + tasks / Bugs / Tasks, Heatmap / Table.
- **Data:** `team_activity(p_days)` (SECURITY DEFINER, QA/admin) reads `audit_log`. Assigned = created with or changed to an assignee. Completed = bug open/in progress/reopened → fixed/ready for retest/closed, or task → pending_approval/done, credited to the assignee at that moment. Completing an unassigned item counts for nobody, and deleted items are left out. The history starts 2026-09-17.
- **Colour:** one blue ramp (steps 250/350/450/550/700, passed the dataviz ordinal validator on white), shared by both panels; empty days are grey `#f0efec`.
- **Not yet checked by eye** in a browser (sign-in needed).
- **Team workload (2026-10-07, no migration, deployed `ecd4ab88`):** the Dashboard's team section is now two tabs, "Team workload" (default) and "Activity over time" (the heatmap above). Files: `components/TeamSection.tsx`, `components/TeamWorkload.tsx`.
  - **Data:** loaded server-side in `dashboard/page.tsx` (`loadTeamWork`, user session; RLS lets QA/admin see all bugs and tasks). Each person's bugs and tasks are counted by their CURRENT status, credited to the current assignee.
  - **Stages:**
    - Done: bug closed / task done.
    - Waiting for QA / approval: bug fixed or ready for retest / task pending_approval.
    - In progress.
    - Not started: bug open or reopened / task todo or blocked.
    - "Completed" = done + waiting.
  - **Per person:** a bar whose length is that person's total (scaled to the busiest person), split into the four stages. Counts are shown as text, never colour alone (white on blue 450 is only 4.42:1). Clicking the row lists the person's open items, overdue first, linking to `/bugs/<id>` / `/tasks/<id>`; waiting items are listed separately.
  - **Unassigned:** the last row shows open items with nobody assigned.
  - **Controls:** Bugs + tasks / Bugs / Tasks, project, sort, Bars / Table.
  - **Colours:** blue 700/450/250 (dataviz ordinal check passed) + neutral `#c3c2b7` for not started.

### Import from WhatsApp (2026-10-02, migration 0046; applied, deployed `ac1c1430-64dc-4e7f-9a94-44591da00a65`)
Decided with the user: Grok (xAI) watches the client WhatsApp groups and keeps a "Catalyst import" sheet, one row per item with a stable `item_id` (it updates last_seen/status/notes on repeats). Grok never gets database access: QA uploads the sheet on `/import/whatsapp` ("Import from WhatsApp" on Projects), reviews, then imports.
- **One function decides** (`whatsapp_import(rows, create_projects, dry_run)`, runs as the caller, QA/admin only): the preview is its dry run, so it shows exactly what Import does. Bugs → the project's Bugs (source `whatsapp`, `automation_key` `whatsapp:<item_id>`, current version's release), tasks → Tasks; support/fyi/duplicate rows, `internal` (TEAM NXG), rows skipped in the preview and items already imported are skipped. `whatsapp_items` records every imported item_id, so "still open" repeats are never filed twice.
- **Project of a row:** chosen in the preview, else by house (iOS rows to the house's iOS project when it exists), else by name (`project_keys`: name, name without "(iOS)" or any brackets, the bracket abbreviation, house slug, slug without "nxg"; the row's platform first, then Android). Several equally good matches → held back for QA to choose.
- **Unknown projects (the user's request):** with "Create a project for apps that aren't in catalyst yet" (on by default), a row whose `app_name` matches nothing creates that project once (Android, or "<name> (iOS)" for iOS rows), described as created by the import. No duplicates: rows naming the same app share one creation, imports run one at a time (advisory lock), and `projects.name_key` (generated) has a unique index per platform, so no path can create two projects with the same name on one platform (checked: none existed).
- **Privacy:** digit runs that look like AnyDesk IDs or phone numbers become `[removed]` (`whatsapp_redact`).
- **Fully automatic for known projects (migration 0048, decided with the user 2026-10-02, replacing "QA reviews every row"; deployed `36f8d68e-c16f-4faf-b8e1-4bcba8c1f429`):** after each send, `/api/intake/whatsapp` runs `whatsapp_auto_import()`, which files every waiting bug/task row whose project is found (by house or name) at once, with no creator (Grok) and never creates a project. Only rows that would need a new project, match several projects, or name no app wait on `/import/whatsapp` ("From Grok: N rows need a project"), where QA chooses or creates the project. The logic lives in `whatsapp_import_core()` (owner/service role only); `whatsapp_import()` is now its QA-only wrapper. The response to Grok adds `auto_imported: {bugs, tasks, rows}`. Tests: `supabase/tests/0048_whatsapp_auto_import.sql` (12 checks; 61 live in the script). Grok's first 3 rows were filed this way on 2026-10-02.
- **Short names and multi-app rows (migration 0049, decided with the user 2026-10-05; applied 2026-10-05, deployed `4d7ef547`):** Grok's `app_name` "D-Trade / Wiqaya" (house unknown) was held as 'no project for "D-Trade / Wiqaya"' although both projects exist, because 0046 only compared the whole name's key. When house and whole name find nothing, `whatsapp_find_project` now splits the name on `/ , & + |` and "and", and matches each part by the project keys or by any run of whole words in a project's name (`project_short_keys`: "Wiqaya" → MRA Wiqaya; runs under 4 characters and generic words like Trade/Securities/Limited are ignored). Every part must point to the same single project. Otherwise the row is `ambiguous` and waits for QA, never guessed: a word in several names ("Habib") is ambiguous too. `whatsapp_import`/`whatsapp_auto_import` replace the reason with what each part matched ('more than one project matches ("D-Trade" -> MRA D-Trade; "Wiqaya" -> MRA Wiqaya): send one row per house, or choose one'). An issue in two apps is still two rows, one per house. Tests: `supabase/tests/0049_whatsapp_short_names.sql` (in `scripts/whatsapp-import-test.mjs`); the 15 matching checks passed on PGlite with a stub schema. The auto-import, QA-preview and permission checks run only live.
- **A house per WhatsApp group, from the Bug Library (migration 0050, decided with the user 2026-10-05; applied 2026-10-05, deployed `4d7ef547`):** "💬 WhatsApp from Grok" on the Bug Library (QA/admin, with the waiting count; `components/WhatsAppGroupsDialog.tsx`) lists Grok's waiting messages by WhatsApp group. Grok pushes rows to catalyst; nothing is fetched from Grok.
  - **Per group:** QA picks the group's house (project), or "mixed" for a group covering several houses, via `whatsapp_set_group()` (QA/admin; the `whatsapp_groups` table has select-only RLS, keyed by `project_name_key(group)`).
  - **It is remembered:** `whatsapp_apply_groups()` runs before the core in both `whatsapp_import` and `whatsapp_auto_import`, so Grok's later rows from that group are filed automatically.
  - **Order:** QA's choice for the message, then the row's own house, then the group's house (iOS rows go to the house's iOS sibling), then the name (0049). Such rows show `how = 'group'` ("group's house").
  - **Per message:** QA can override any message or skip it (dismissed, as on `/import/whatsapp`). Import files bugs/tasks in the house's project with `p_create_projects = false`; new projects are still made on `/import/whatsapp`. Messages do not become Bug Library entries (decided).
  - **Tests:** `supabase/tests/0050_whatsapp_group_houses.sql` (in `scripts/whatsapp-import-test.mjs`). The routing (group's house, iOS sibling, own house wins, mixed/unset rows wait, QA's choice wins, clearing) was checked on PGlite with a stand-in core. The full file runs only live.
- **Ask Grok to scan all groups (migration 0051, decided with the user 2026-10-05; applied 2026-10-05, deployed `4d7ef547`):** "🔄 Ask Grok to scan all groups" (`components/GrokScanButton.tsx`, in the Bug Library's WhatsApp dialog and the /import/whatsapp "From Grok" box; QA/admin) calls `POST /api/whatsapp/scan`. That route **queues** a request (`whatsapp_request_scan()`), then wakes Grok through its **webhook routine**.
  - **Webhook settings:** `GROK_WEBHOOK_URL`, secret `GROK_WEBHOOK_SECRET` in header `GROK_WEBHOOK_HEADER` (default `X-Webhook-Secret`).
  - **Body sent to Grok:** `{action: "scan_whatsapp", scope, scan_request_id, since, requested_by, requested_at, report_to, instructions}`.
  - **Recorded:** the outcome is stored by `whatsapp_scan_notified` (`notified_at` / `notify_error`). "Nudge Grok" calls the webhook again, but not within 10 minutes of the last successful call.
  - **Fallback:** without a webhook, or when it fails, Grok's next scheduled `GET` picks the request up.
  - The webhook was offered by Grok's bot on 2026-10-05: catalyst → Grok works only through it.
  - **Table:** `whatsapp_scan_requests`. One open request at a time (asking again returns it); QA can cancel it.
  - **Status:** pending → seen → done, or cancelled / expired (still open after 24 h).
  - **Scope:** `since` = the last completed scan minus 1 h, the first time 7 days ago ("since the last scan", decided).
  - **Grok's side** (`/api/intake/whatsapp`): `GET` adds `scan_request` (or null) with instructions, and marks it seen (`whatsapp_scan_pending`, service role only). Grok scans every group and POSTs the sheet with `scan_request_id`, `scan_done` (false on all but the last ≤500-row batch) and an optional `note`. `whatsapp_scan_report` counts the rows and completes the request. `rows: []` means "nothing new".
  - **UI:** shows the state and re-reads every 30 s while open; when the request is done, it reloads the waiting messages.
  - **Grok must be told** to check `scan_request` on every run. Its instructions live with Grok, not in this repo.
  - **Tests:** `supabase/tests/0051_whatsapp_scan_requests.sql` (22 checks; passed on PGlite with stub auth/roles), in `scripts/whatsapp-import-test.mjs`.
  - **Deploy order:** apply 0051 before deploying the route that calls it.
- **Follow-ups on imported items (migration 0054, proposed by Grok, adjusted with the user 2026-10-07; applied, deployed `8e26e0d1`):** when an already-imported item is re-sent with a changed status, notes, severity or description, `whatsapp_inbox_upsert` posts a comment "WhatsApp update (<item_id>): ..." on its bug/task and counts it as `updated`. The comment has no author; the comment lists label it "WhatsApp".
  - **What doesn't post a comment:** a `last_seen`-only change (the Bot re-sends the whole sheet: one item arrived 25 times, and each comment notifies the assignee). `last_seen` is shown inside a comment posted for a real change. Case and spaces are ignored.
  - **What it never changes:** the bug's severity and the bug/task status. Those stay QA's.
  - **Tests:** `supabase/tests/0054_whatsapp_sync_imported.sql` (12). 0047's "already imported" check now re-sends the same status.
- **Two intake senders (migration 0052, decided with the user 2026-10-05; applied, deployed `032bd721`):** `/api/intake/whatsapp` accepts `WHATSAPP_INTAKE_KEY` (the WhatsApp Bot) and `WHATSAPP_INTAKE_KEY_TRACKER` (the assistant that keeps the Google Sheet tracker), so either can be switched off (unset it and redeploy) without the other.
  - **Recorded:** answers carry `sender`, and `whatsapp_inbox.sender` stores who last sent each row (`whatsapp_inbox_set_sender`, service role).
  - **Scans:** only the Bot's `GET` returns (and marks seen) a scan request.
  - **Duplicates:** the tracker's own item_ids (JS-016…) differ from the Bot's (JS-20261005-1145-hasan), so an issue both send is filed twice. QA deletes those (decided with the user).
  - **Tests:** `supabase/tests/0052_whatsapp_intake_senders.sql`.
  - **The "Import 76 items" report (2026-10-05):** the button reportedly did nothing, with no error. On the live database a 76-row import as QA takes 0.41 s (limit 8 s) and files all 76, so it wasn't the database. Not reproduced.
- **Grok sends rows (migration 0047, decided with the user 2026-10-02; deployed `10cd7a60-a37b-4b94-988c-ea1c63202cda`):** `POST /api/intake/whatsapp` with header `X-Api-Key` (or `Authorization: Bearer`) = `WHATSAPP_INTAKE_KEY`, body `{"rows": [...]}` (the sheet's columns, ≤500 rows, ≤2 MB); `GET` = key check + `{waiting_for_review, last_received_at}`. The key can only fill `whatsapp_inbox` (one row per item_id; a resend replaces it). bug/task rows wait (`new`); support/fyi/duplicate/internal are `skipped`; rows QA skips at an import become `dismissed` and stay so. The import page's "From Grok" box loads the waiting rows into the same preview; imported items (in `whatsapp_items`) never wait again. Text is redacted on arrival. Tests: `supabase/tests/0047_whatsapp_inbox.sql` (17 checks) in `scripts/whatsapp-import-test.mjs` (49 live). Verified live with curl: wrong key 401, rows queued/skipped/refused as designed, AnyDesk number stored as [removed]; test rows deleted.
- **Tests:** `supabase/tests/0046_whatsapp_import.sql` (29 checks, rolled back; PGlite and live) + `scripts/whatsapp-import-test.mjs` (two simultaneous imports of a new app → one project). Grok's five real example rows were previewed live: both AHL bugs → AHL, the Abbasi task → Tradin One, support/fyi skipped.

### Screens (2026-11-24, migration 0079, decided with the user)
Asked for by the user: "add screens section in bug portal. every screen is saved for each bug and each bug should be classified by the screens".
- **Decided:**
  - each project has its own list of screens; "Copy screens from…" starts one from another project's list;
  - each screen keeps a **reference screenshot**, and its page shows every bug on it with the bug's own screenshot;
  - a bug gets its screen when logged or edited, from the phone capture, from a suggestion on its text ("Screens: classify N"), or from automation;
  - it is **optional**: a bug without one is "Not set".
- **Data:**
  - `screens` (`project_id`, `name`, `name_key`, `description`, `keywords`, `match_ids`, `reference_path`, `sort_order`, `source` manual/automation/capture).
  - `name_key` = lowercase with every run of non-word characters as one space. It is the same rule as aktrade's `dev_knowledge._norm` and `lib/bug-screen.ts::nameKey`, and is unique per project.
  - `bugs.screen_id` (on delete set null) and `bugs.screen_hint` (a captured or sent name that matched no screen).
  - `trg_bugs_check_screen` refuses another project's screen and clears the hint once a screen is set.
  - Reference shots live in the private bucket `screen-shots`, at `<project id>/<screen id>-<stamp>.jpg`.
- **Who can do what:**
  - everyone who sees the project sees its screens (`can_see_project`);
  - QA/admin write;
  - developers can't change a bug's screen (0040's developer-rights trigger) or delete a screen. Deleting a screen clears it from bugs, which counts as a bug change.
- **Pages:**
  - **Screens tab** (`projects/[id]/screens`, `components/ScreensView.tsx`): a grid of reference shots with open-bug counts, plus "Not set". A screen's page shows its shot, details and bugs (each with its first image attachment). QA can add, edit (name, description, keywords, phone ids), reorder, merge into another screen, delete, and set the shot (upload, paste, or 📱 from the phone). `?screen=<id>` opens one.
  - **Bugs page:** a Screen column (inline select, sortable), a filter, a card chip, bulk "Set screen…", an Excel "Screen" column, and "Screens: classify N" (`ClassifyScreenDialog`: suggestions pre-picked, captured names offered as new screens, closed bugs on request).
  - **Drawer and Log a bug:** a plain Screen dropdown (`ScreenPicker`): "Not set", the project's screens and, for QA/admin, "+ Add new screen…", which opens a name box and picks the new screen at once (2026-11-25, asked by the user: "simply add dropdown", then "we should be able to add screen when filing a bug or editing it"; no suggestion chip). The drawer links to the screen's page.
  - **Copy to iOS/Android** carries the screen by name, or as a hint.
  - **Overview:** "Open bugs by screen".
- **Suggestion** (`lib/bug-screen.ts::suggestScreen`):
  - **Scoring:** the whole name counts 3, a name part ("Symbol detail - Market Depth" → "market depth") 2, a word 1, and keywords 2 (phrase) or 1 (word). Generic words (screen, tab, detail…) are ignored.
  - **Bonus:** when every meaningful name word appears, the screen gains 2 per word, so the more specific screen wins.
  - **Ties:** a tie gives nothing.
  - **Checked** on AKD Trade Pro's 27 real screen names (10/10).
- **Phone capture** (`lib/screens-client.ts::applyCapture`, QA/admin):
  - **Matching:** the capture's screen name equals a screen's name, else its activity belongs to exactly **one** screen's `match_ids`. A shared activity (HomeActivity hosts 8 screens) never guesses.
  - **Matched:** sets the bug's screen if it has none, remembers the activity, and gives a screen without a reference shot the capture's.
  - **Unmatched:** the name goes into `screen_hint`.
  - **aktrade:** `utils/bug_context.py` now names the screen from the house's screen map when one screen clearly wins, which also covers Flutter apps.
- **Automation and Grok:** `POST /api/automation/screens` (the runner's screen maps) and a `screen` field on `bugs/export`, `failures` and Grok's bugs (`app/api/automation/CLAUDE.md`, `docs/grok-api.md`).
- **Tested:**
  - the migration on PGlite with a stub schema: 20 checks, including RLS by platform, the developer refusals, the same-project rule, storage paths, set-null on delete and audit (script `supabase/tests/0079_screens.test.mjs`);
  - `tsc`;
  - the suggestion check above.
- **Live 2026-11-25:** 0079 applied in the SQL editor, deployed `4dfd69de`; AKD Trade Pro (27) and Aba Ali Habib (14) screens arrived from the runner. Apply 0079 **before** deploying any rebuild of an older checkout: the Bugs, Screens and Overview pages read `screens` and `bugs.screen_id`.

### Grok API: read and write (2026-11-19, migration 0072, decided with the user; 0072 applied 2026-11-19 in the SQL Editor, deployed `36bd0a73`; rollback `npx wrangler rollback 9deae33f-1546-4bca-9b58-645816880b5c`)
Replaces "Grok never gets database access" (Import from WhatsApp, below) for this API only: the user asked for Grok to read and write directly.
- **Routes** (`app/api/grok/**`, shared code `lib/grok-api.ts`, in `PUBLIC_PATHS`): `GET /api/grok` (key check + endpoint list + accepted values), `GET projects` (all, with versions and bug counts by status), `GET projects/{id|name|house}` (one, with all its bugs), `GET bugs` (filters, paged), `GET bugs/{id}` (+ comments), `POST bugs`, `PATCH bugs/{id}`, `POST bugs/{id}/comments`, `GET library`, `POST library`. Grok's guide: `docs/grok-api.md`.
- **Auth:** its own key `GROK_API_KEY` (`.env.local`, baked in at build like the other secrets), header `X-Api-Key` or `Authorization: Bearer`; unset = 503. Separate from the WhatsApp intake keys so it can be switched off alone.
- **Writes are live at once (the user's choice, not a review queue)** and marked: bugs `source = 'grok'` (0072 adds it to `bugs_source_check`), `created_by` null; library entries tag `grok`, `created_by` null; comments have no author and start with `Grok: ` (`BugComments` shows "Grok"); every PATCH also posts a "Grok: changed ..." comment; `audit_log` records each write with no actor.
- **Limits by design:** Grok can't change the assignee (the area routes it), delete anything, or create projects. Versions must exist, except the project's current one (release created on first use, as `bugs/export`). `key` dedupes bugs (`automation_key = 'grok:<key>'`); library dedupes by title on the same platform + collection unless `force`. A library entry's platform must match the target project's (generic fits any), as `copyToProject`.
- **Tested 2026-11-19 on `next dev` against the live data:** 21 read checks (83 projects, 617 bugs, 212 library entries; paging, filters, 401/404s) and 22 refusal/dedupe checks that write nothing. 0072 was applied 2026-11-19 (constraint read back with 'grok'). **Live write test after the deploy (12 checks, all passed)** on the empty project "test": bug filed (source grok, no assignee so nobody notified), same key → exists, PATCH status/severity → updated with change comments, closed → closed_at set, comment, library entry (tag grok, generic) and its duplicate → exists; the bug drawer showed the three comments as "Grok". The test rows were deleted afterwards (bugs 617, library 212 again).

### Bug emails: outbox, daily quota, auto-batching (2026-10-02, migration 0044; applied 2026-10-02 after the live tests passed (35 rolled-back + 6 concurrency checks), deployed `ae9375d8-01bc-426f-86ea-cd77a9a7e636`, then `1c60e611-447e-46bd-bd97-dbeb88c28ffd` with the Gmail app password; rollback `npx wrangler rollback fa009755-21b5-4906-8f3b-61d8aeca513b`)
Decided with the user (2026-10-02); details in the migration's header.
- **Where emails go (migration 0045, decided with the user 2026-10-02; applied, deployed `9e1d6415-61ff-4c1a-98f0-610ec00c9b76`):** every login is a `@catalyst.com` address, which nobody receives mail at, so emails go ONLY to `notification_emails.email` (usually the person's Gmail). It is set by the person ("Send my bug emails to" on the Notifications page) or by an admin (Admin → Users column "Bug emails go to", and an optional field when creating a user). RLS: only the person and admins read or change it. No address = no email, not even for critical bugs (the bell is unchanged). Changing it moves pending bugs and queued emails to the new address; removing it drops them. Tests: 11 more checks (46 in the file), passed on PGlite and live (52 with concurrency).
- **Who gets what:** exactly the bell's recipients for bug notifications (assignment, status_change, comment, retest_ready), minus opt-outs (`email_opt_outs`, "Email me about bugs" on the Notifications page, `components/EmailPrefs.tsx`). Hooked on `after insert on notifications` (`notifications_email()`), not on bugs, so it survives the next `bugs_notify()` rewrite. New: `bugs_notify_insert()` pings the assignee of a bug created already assigned (the bell too).
- **Modes per project** (`project_email_settings`, "Email" panel on the Bugs page, QA/admin, `components/EmailModePanel.tsx`): Instant, **Auto-batch (default, N = 5)**, Daily digest (time in Asia/Karachi). One person's pending bugs are grouped across projects; the batch goes at the smallest N among their auto-batch projects; digest bugs ride along with a batch. Critical bugs skip batching; pending bugs older than the fallback (default 4 h) go anyway; a bug changing while pending is one row, shown with its latest status.
- **Quota:** each email counts 1 (a batch too) toward `private.settings.email_daily_limit` (default 300). When it is used up, batches are not built (one bigger email after the reset); critical/instant wait in the outbox, critical first. The Bugs page shows "Emails today: x / limit" and "Pending in batches: n bugs for m people".
- **No duplicates:** a flush deletes the person's `email_pending` rows (DELETE … RETURNING) and inserts the `email_outbox` row in the same transaction, under `pg_try_advisory_xact_lock` per recipient. A transaction that can't get the lock never waits (no deadlocks) and leaves its row for the next event or the sweep.
- **Email layout (`lib/email-render.ts`, decided with the user 2026-10-02):** bugs are grouped by project (projects by name, most severe bug first). Each project has a heading with its bug count and an "Open project" link to its Bugs page, then its bugs (ID, title linked to the bug, severity, status, event). The subject names up to 3 projects.
- **Sending:** an outbox insert pings `POST /api/email/dispatch` (pg_net, `private.settings.email_dispatch_url`, seeded with the workers.dev URL). The route claims within the quota (`email_claim`), renders (`lib/email-render.ts`) and sends through Resend (`sendEmail`, which now takes HTML), then `email_mark`s each email (5 tries with back-off; `.invalid` addresses fail at once). No secret: it only sends what is already queued. `pg_cron` job `catalyst-email-sweep` (every 5 min) does the fallback, digests and re-pings.
- **Gmail SMTP (decided with the user, 2026-10-02):** the sender is `Catalyst QA <umerfarooqsqa@gmail.com>`. Resend can't send as a gmail.com address, so `sendEmail` uses SMTP when `SMTP_HOST`/`SMTP_USER`/`SMTP_PASS` are set (`smtp.gmail.com:465`, a Google **app password**) and Resend only when no SMTP is configured. `lib/smtp.ts` is a small dependency-free client on `node:tls` (Node and Workers `nodejs_compat`), port 465 only; tested against a fake TLS SMTP server (14 checks), then live 2026-10-02: Gmail accepted the app password, a test email was sent from this PC, and an email queued in the live outbox was sent by the deployed Worker on its first attempt (so `node:tls` to Gmail works on Workers). If `SMTP_HOST` is set without a password, emails stay queued. Gmail allows about 500 emails a day from a personal account, so the 300 quota fits.
- **Tests:** `supabase/tests/0044_email_batching.sql` (35 checks, one transaction that always rolls back): 4 → none, 5th → one email with all 5 across projects, critical at once, fallback flushes 3 old bugs, latest status once, instant, digest, opt-out, quota-full deferral and release, claim/mark. Passed on PGlite (Postgres in WASM) with a stub schema; each rule was also broken on purpose and caught. `scripts/email-batching-test.mjs` runs that file live and adds the concurrency checks (10 events at once, a 6th event during an open flush, the same bug three times at once), which need real connections: `SUPABASE_ACCESS_TOKEN=… node scripts/email-batching-test.mjs`.
- **Deploy order:** apply 0044, run the test script, set `EMAIL_FROM` and `SMTP_*` (with the app password) as Worker secrets, deploy. The Bugs and Notifications pages hide the new panels until 0044 exists, so deploying first is also safe.

### Task visibility + done-needs-approval (2026-09-12)

Two deliberate departures from the "everyone sees every sheet" default, added on request:

- **Per-assignee task privacy.** A `contributor`-level user (the role level tasks actually get
  assigned to) now only sees tasks where they're the `assignee_id` or the `created_by`.
  `admin`, `manager`, and `viewer` levels are unaffected — they still see every task in a
  project, since managers need the full backlog to plan/assign and admins need it to approve.
  Enforced in `tasks_select` RLS (`supabase/migrations/0017_task_visibility_and_approval.sql`),
  not just in the UI — do not assume a wider "everyone sees everything" default for tasks
  anywhere else in the app without checking that migration first.
- **`done` requires admin approval.** New `task_status` value `pending_approval`, sitting
  between `blocked` and `done`. Anyone with edit rights on a task (assignee/creator/manager/
  admin) can move it to `pending_approval` ("mark done → send for approval"), but a DB trigger
  (`tasks_enforce_approval`) blocks anyone but an `admin` from setting `status = 'done'`
  directly — that update fails with a Postgres exception surfaced as a normal Supabase error,
  not a crash. An admin reviews a `pending_approval` task and either approves it (→ `done`) or
  sends it back (→ any other status). Notifications (reusing the existing `status_change` type
  rather than growing the enum) ping every admin on submission and the assignee on approval/
  send-back. UI: `components/TaskDrawer.tsx` (comments + the approve/send-back buttons),
  wired into `components/TaskBoard.tsx` via a small "↗" affordance next to each task's title
  (sheet view) or by tapping the card (cards view) — the existing inline spreadsheet editing
  is untouched.
- Task comments were already permitted at the DB level for `contributor`s
  (`comments_staff_insert` RLS uses `is_staff()`, which includes `contributor`) — what was
  actually missing was UI, since `TaskBoard` had no per-task detail view before this. Bugs
  already have this whole pattern (`fixed` → `ready_for_retest`, `components/BugDrawer.tsx`);
  the task version deliberately mirrors it rather than inventing a different shape.

### Audit logs (`task_audit_log`, `audit_log`)
Details: `supabase/CLAUDE.md`, which loads when working on migrations. **Both are written only by triggers: never add insert/update/delete policies for `authenticated` on them**, and keep `task_audit_log_select` mirroring `tasks_select` (0017) whenever task visibility changes. `audit_log` is admin-only, and its rows deliberately outlive what they describe (no FK).

## Data model reference

Core tables (see `/supabase/schema.sql` for full DDL, types, and constraints):

- `profiles` — extends `auth.users`, holds role and `dev_rank` (lead/junior developer, 0040)
- `projects`, `project_members` — one project per app being tested
- `role_categories`, `project_area_developers` — the work areas bugs and tasks are filed under and auto-assigned by, and each project's person per area (migration 0043)
- `requirements` → `test_cases` — traceability chain, scoped to a project
- `bug_categories` — templates: default severity, template steps, keyword hints for
  auto-severity suggestion
- `base_page` — **the unified reference library** (as of migration 002; this table used to be
  called `master_bugs`). Holds two kinds of rows, distinguished by `source_type`:
  - `master_bug` — global, reusable across all projects (`project_id` is `null`)
  - `client_requirement` — scoped to one project (`project_id` required), extracted from an
    uploaded requirements document, stored in the **same bug-shaped columns** (title,
    description, steps_to_reproduce, severity, category, tags) so requirements and reusable
    bugs live side by side in one searchable table
  Full-text + trigram indexed for live search/suggest.
- `requirement_documents` — one row per uploaded client requirements file (PDF/DOCX) per
  project. Tracks `status` (pending/processing/completed/failed) through the parse pipeline
  and how many `base_page` rows it produced.
- `bugs` — per-project sheet, **same column set as `base_page` plus** project-specific
  fields (`assignee_id`, `due_date`, `sla_deadline`, `requirement_id`, `base_page_id` for
  history only — renamed from `master_bug_id` in migration 002)
- `tasks` — open backlog (no sprints), optional link to a bug. `status` includes
  `pending_approval` (contributor-submitted, awaiting admin sign-off) between `blocked` and
  `done` — see "Task visibility + done-needs-approval" below.
- `task_audit_log` — timestamped history of every task create/status/assignee/priority/
  due_date/title/description change, written only by a DB trigger (never insertable from the
  app) — see `supabase/CLAUDE.md`.
- `audit_log` — portal-wide, admin-only activity trail across bugs/tasks/requirements/
  test_cases/projects/comments/attachments/base_page/requirement_documents/profiles/roles.
  Also written only by a DB trigger; rows are **not** cascade-deleted with the entity they
  describe — see `supabase/CLAUDE.md`.
- `attachments`, `comments` — polymorphic-ish (linked to either a bug or a task, enforced by
  a check constraint, never both)
- `notifications` — assignment / status_change / comment / sla_breach / retest_ready
- `app_warnings`, `app_monitor_checks`, `app_monitor_config`, `target_api_rules`, `play_keys` (+ Vault), `play_key_apps`, `play_emails`, `play_versions`, `play_builds` — the cloud app monitor (migrations 0055/0056/0059)
- `screens` — each project's app screens, with a reference shot; `bugs.screen_id` files a bug under one (migration 0079)
- `network_runs` — the runner's network-test runs per project (suite, verdict, checks against its limits, scenarios, background data, hosts; migration 0080), written only by `POST /api/automation/network`
- `sla_settings` — global default thresholds (project_id NULL) + per-project overrides,
  editable by Admins only

### Master library reuse behavior (important, don't change without asking)

Pulling an entry from `base_page` into a project's `bugs` table **copies the row** — it does
**not** create a live/synced link. `bugs.base_page_id` is kept only as a historical pointer
("this bug originated from library entry X"), purely informational. Editing a bug in a project
must never write back to the library entry, and editing a library entry must never cascade to
already-copied bugs. This applies whether the source entry is a `master_bug` or a
`client_requirement` row. This was an explicit product decision, not an oversight.

### Same headings, everywhere

`bugs` and `base_page` share the same core columns (title, description,
steps_to_reproduce, severity, category_id, tags where applicable) by design, so that:
- copying a library entry into a project sheet is a straightforward field-for-field copy
- Excel exports look consistent whether exporting the library or a project's bug sheet
Keep these columns in sync across both tables if the schema changes.

### Requirements ingestion pipeline

**Replaced 2026-09-29: requirement documents are no longer uploaded in catalyst.**
- **Where they're added now:** the aktrade Development Portal, next to the release notes. A local Claude Code session extracts the requirements, a person reviews them, and `POST /api/automation/requirements` (shared secret) stores the file in the `requirement-documents` bucket, a completed `requirement_documents` row and the `base_page` client_requirement rows. `GET` on the same route returns the categories and the documents.
- **What was removed:** the Gemini route (`app/api/requirement-documents/[id]/process`), `lib/gemini.ts`, `GEMINI_API_KEY` from `lib/env.ts`, and the panel's upload/run buttons. `RequirementDocsPanel` still lists the documents and extracted requirements, with copy-to-bug and delete.
- **Upload is back, for Claude Code (2026-09-30):** "Send to Claude Code" on the Requirements page (managers, projects with an app).
  - **Upload:** it stores the file in the bucket and inserts a `pending` row with the user's own session, under the existing RLS.
  - **Claim:** the runner takes it through `POST /api/automation/requirements/claim` (→ `processing`, labelled "With Claude Code"). Claude extracts it there and a person reviews it on the Development Portal. The save (`POST /api/automation/requirements` with `document_id`) completes the same row.
  - **Failures:** a failed or discarded extraction comes back as `failed` with the reason, and "send again" resets it to `pending`.
  - **No migration:** the `requirement_doc_status` enum already had these states.
  - **Colour chips:** extracted descriptions show a chip beside each hex code (`ColorText`). The extraction prompt (aktrade `utils/requirements_doc.py`) gives sizes as a share of the screen and colours as name, look and hex.
- `GEMINI_API_KEY` can be removed from `.env.local` and the worker. It is still baked into the currently deployed bundle.

## Key behaviors to implement (v1 scope)

- **Persistent login** — Supabase auth session should persist (refresh token), not require
  re-login every visit.
- **Live duplicate-bug suggestion** — as a user types a new bug title, query `master_bugs`
  (trigram-indexed) and show likely matches inline.
- **Master library search page** — full search (title/description/tags/severity), not just
  the live-suggest-while-typing flow.
- **Bug category templates** — selecting a category pre-fills `steps_to_reproduce` structure
  and `default_severity`.
- **Auto-severity suggestion** — keyword-match against `bug_categories.keyword_hints`
  (e.g. "crash", "data loss", "security" → suggest Critical). Always overridable by the user,
  never silently forced.
- **Keyboard shortcuts** — `n` new bug, `a` assign, `d` mark done, in the table views.
- **Table-first UI** — bugs/tasks are primarily a fast, spreadsheet-like editable table, not a
  Kanban board. Inline cell editing, sortable/filterable columns, saved views, bulk actions.
- **"My Queue" view** — a developer's assigned bugs/tasks only, newest first (by `created_at`; was due date/SLA
  urgency until 2026-10-22, changed by request).
- **"Mark fixed → ready for retest"** — a one-click status transition on a bug that
  auto-notifies the original QA tester (the bug's `created_by`) to verify.
- **SLA aging alerts** — compare `bugs.sla_deadline` (computed at creation/assignment from
  `sla_settings`, resolving project override → global default) against `now()`; flag and
  notify when breached.
- **Notifications** — in-app, triggered on assignment, status change, new comment, SLA
  breach, and retest-ready.
- **Attachments** — file/screenshot upload on bugs and tasks via Supabase Storage.
  - **📱 Take phone screenshot** (bug drawer, staff only; 2026-09-28): the browser calls the aktrade Control Center on the tester's own PC (`NEXT_PUBLIC_PHONE_HELPER_URL`, default `http://localhost:217`).
  - That runs `adb exec-out screencap -p` (aktrade `utils/phone_screenshot.py`). The browser then uploads the PNG as a normal attachment of that bug, with the same bucket, `attachments` row and RLS.
  - When several phones are connected, the drawer asks which one to capture.
  - The helper answers only requests from its own machine carrying an allowed portal `Origin` (the origin of aktrade's `CATALYST_API_BASE_URL`, plus `PHONE_SCREENSHOT_ORIGINS`).
  - The helper origin must be in the CSP `connect-src` (`next.config.ts`).
  - Chrome may ask once to allow the site to access devices on the local network.
  - It only works on a PC that runs the aktrade dashboard; there is no WebUSB fallback (decided 2026-09-28).
  - **📍 Where it happens (2026-09-28, `lib/bug-context.ts`):** NewBugDialog (checkbox, on by default when the project has a house) and the bug drawer ("📍 Capture where it happens") call `POST localhost:217/adb/bug-context`.
    - **Captured:** the app screen + path from the test phone.
    - **Attached:** a screenshot + `where-it-happens-*.md`, and an empty "Steps to reproduce" is filled with the path.
    - **Learned:** the Control Center saves it and adds it to the app's automation knowledge (aktrade `utils/bug_context.py`).
    - **If it fails:** saving the bug never waits on it; a failure is reported after saving.
- **Excel export** (`lib/export.ts`, 2026-09-28): every "Export .xlsx" button (Bugs, Tasks, Bug Library) now writes a formatted sheet with ExcelJS, loaded only on export. It has a styled, frozen, filterable header, sized and wrapped columns, borders and banded rows. SheetJS (`xlsx`) is still used for importing.
  - The **Bugs** export also embeds each bug's image attachments (`loadBugScreenshots`), including phone screenshots.
  - On the Bugs sheet, a "Screenshots" column links to the images and a "Preview" column shows the first one.
  - A **Screenshots** sheet has one row per image: bug, file, upload time, and the picture itself (up to 360×530 px).
  - Images are downscaled and re-encoded as JPEG in the browser. At most 300 are included, and the user is told how many were left out.
- **Excel export** — any table view exports to `.xlsx`, respecting whatever filters are
  currently active.
- **Requirement → Test Case → Bug traceability view** — a way to see, per requirement, which
  test cases exist and which bugs were filed against it.

## Explicitly out of scope for v1

- Sprints / time-boxed cycles — this is an **open backlog with due dates only**.
- Live-synced master bug links — see "Master library reuse behavior" above.
- Git/PR/commit linking on bugs — considered, deferred to a later version.
- Master library staleness/archival flagging — considered, deferred.

## Conventions

- TypeScript everywhere, strict mode on.
- Server-side data access via Supabase server client (`@supabase/ssr`) in Server
  Components/Route Handlers; client-side via the browser client only where interactivity
  requires it (inline table editing, live search-as-you-type).
- Keep `bugs` and `master_bugs` field names identical where they overlap — this is relied on
  by the export and reuse-copy logic.
- Don't add new top-level tables without updating this file and `/supabase/schema.sql`.
- Don't write RLS policies ad hoc per feature — policies should be reviewed as a full set
  against the roles table above so permissions stay consistent across every table.

## PWA + push notifications

The app should be installable (Add to Home Screen / desktop install) and support browser push
notifications, even when the tab/browser is closed — one setup serves both, via a standard
manifest + service worker. This is **Web Push API only**, no Firebase/FCM, no native mobile
app — chosen to stay entirely inside the existing free stack (no new third-party account).

- **`push_subscriptions` table** (migration 003, not yet run): id, user_id (→ profiles),
  endpoint, p256dh, auth, user_agent, created_at. RLS: user can only manage their own rows.
- **VAPID keys** (self-generated, free, via `npx web-push generate-vapid-keys`):
  `NEXT_PUBLIC_VAPID_PUBLIC_KEY` (client-side, used to subscribe), `VAPID_PRIVATE_KEY`
  (server-only, signs push payloads), `VAPID_SUBJECT` (a mailto: or URL identifying the app).
  Not yet generated/added to `.env.local` — do that before wiring up the subscribe flow.
- **`/public/manifest.json`** — name "Catalyst IT Solutions", short_name "Catalyst",
  `display: "standalone"` (installed app opens without a browser address bar), real icon
  files (192x192 and 512x512 PNG) — ask for a logo before building this, don't fabricate one.
- **`/public/sw.js`** — service worker handling `push` events (show notification with a link
  to the relevant bug/task) and `notificationclick` (focus/open the app at that URL).
- **Custom install button** — capture the browser's `beforeinstallprompt` event and expose a
  visible "Install Catalyst" button (e.g. in the header) rather than relying on each browser's
  inconsistent default install UI.
- **Send flow**: wherever a row is inserted into `notifications` (assignment, status_change,
  comment, sla_breach, retest_ready), also send a push to that user's rows in
  `push_subscriptions` via the `web-push` npm package. If a push fails with 404/410 (expired
  subscription), delete that row instead of retrying it.

Built since (migration 0016, `public/sw.js`, `components/PushToggle.tsx`, `/api/push/*`); switched on
2026-10-27. See "Push to closed apps" and "Push fixes" in the 0038 notes above.

## Commands

Deploying (Cloudflare Workers, gotchas, version log and rollbacks): the `catalyst-deploy` skill
(`.claude/skills/catalyst-deploy/SKILL.md`). **The database is shared by dev and prod: a migration is live
the moment it is applied, before any deploy.**

### aktrade automation connection
The API the aktrade test runner uses (`app/api/automation/**`: shared-secret auth `AUTOMATION_INGEST_SECRET` via `checkAutomationSecret`, service role) with its routes, runners, jobs, house mapping and history: `app/api/automation/CLAUDE.md`, which loads when working there.
- **Assisted, not automatic (decided):** the portal exposes bug data and queues only the jobs a person asked for. Never build unattended test generation or execution on it: the trading API it connects to can reach real withdrawals and password changes.
- **Network tests (2026-11-25, migration 0080, decided with the user):** the runner sends each network-test run (Market Depth latency, bad-network recovery, background data use) with its verdict against the runner's own limits. A failed limit is an app warning (source `network_<check>`, Not critical, cleared by the next passing run); the project's Automation tab lists the runs (`components/NetworkRuns.tsx`) with "File as bug" per failed check (`app/api/projects/[projectId]/network/[runId]/file-bug`, key `network:<run>:<check>`). Nothing is filed by itself. Details: `app/api/automation/CLAUDE.md`.
- **Auto-test reports (2026-09-30, migration 0039):** a whole-app auto-test is started only by a person on the runner PC (aktrade Development Portal), never from here (re-confirmed with the user 2026-09-30). The portal only receives its report (`automation_reports`) and shows it on the project's Automation tab. A finding becomes a bug only when a QA/admin clicks "File as bug". Details: `app/api/automation/CLAUDE.md`.
- **App warnings (2026-10-26, migration 0056):** every warning about an Android app (Play releases, Android vitals, target API deadlines, portal state, Play Console emails) is checked in the cloud (pg_cron → `/api/monitor/run`, keys in Supabase Vault) and serious problems are shown as cards in My Queue (plus bell and email) for the **App health** role category only (migration 0058); a card stays until a person closes it. Set up on Admin → Google Play. Details: `app/api/automation/CLAUDE.md`.
- **Every project may use "Send to automation" (decided)**, including projects with no house. Don't add a restriction without asking.
- `/api/automation` is in `PUBLIC_PATHS` (`lib/supabase/middleware.ts`) so the login redirect never catches runner calls; keep it there.
- House ↔ project: Android `projects.house_slug`; iOS `house_group` + `platform = 'ios'` (`lib/automation-release.ts::resolveProject`).

### Android/iOS sub-projects per house (2026-09-18)

Each of the 8 automated houses now has two catalyst projects, not one — a bug tracked for the
Android app and a bug tracked for the iOS app are different rows in different projects, since
they can legitimately diverge (an iOS-only crash isn't an Android bug). aktrade automation is
Android-only today, so nothing here changes the automation connection above — it only affects
how bugs are organized in catalyst.

- **`projects.platform`** (`'android' | 'ios'`, nullable) and **`projects.house_group`**
  (nullable, non-unique) — migration `0023_android_ios_sub_projects.sql`. `house_group` is the
  same value for both platform siblings of one house (equal to `house_slug`, e.g. `nxgyc`);
  `house_slug` itself stays set **only** on the Android project, since that's the only one
  wired to the automation API — the iOS sibling has `house_slug = null`. Existing projects
  named e.g. "Youngs Capital" became the Android project; a new "Youngs Capital (iOS)" project
  was created alongside it for each of the 8 houses.
- **Copy a bug to the other platform**: a "Copy to iOS/Android" button on the bug drawer
  (`components/BugDrawer.tsx`, `copyToSibling()`), shown when the project has a
  `house_group`/`platform` and a sibling project is resolved (`app/(app)/projects/[projectId]/bugs/page.tsx`
  queries `projects` by matching `house_group` + differing `platform`, passed down through
  `BugBoard` as `siblingProject`). Copies title/description/steps_to_reproduce/severity/
  priority/category into a new row in the sibling project; **does not** copy workflow state
  (assignee/due_date/status) — the copy starts fresh as `open`, same semantics as copying from
  the master library. `bugs.copied_from_bug_id` (self-referencing FK, `on delete set null`)
  is an informational-only pointer to the source bug, mirroring `base_page_id`'s "no live
  link" pattern — never treat it as a sync relationship.
- If a house that isn't platform-split is ever created (or a project has `house_group` set but
  no sibling exists yet), the copy button simply doesn't render — `siblingProject` resolves to
  `null` and nothing else needs to check for that case.

### Per-bug delete (2026-09-18)

`BugBoard.tsx` already had bulk delete (multi-select + a danger button), gated only on
`!isViewer(role)` in the UI with `bugs_qa_delete` RLS (`is_qa_or_admin()`) as the real
enforcement. Added a single-bug equivalent in `BugDrawer.tsx` (`deleteBug()`, a "Delete bug"
button with a native `confirm()`), gated on `isManager(role)` directly — the precise
app-level equivalent of the RLS policy, tighter than the board's existing `!isViewer` gate.
Deleting closes the drawer and refreshes the board; cascade behavior (comments, attachments,
notifications) is unchanged, already `on delete cascade` from the bug.

While building this, found `tasks.linked_bug_id` had no `ON DELETE` behavior (defaulted to
`NO ACTION`) — deleting a bug linked to a task would fail with a raw FK violation, silently
affecting the pre-existing bulk-delete too, not just this new button. Fixed in migration
`0024_tasks_linked_bug_set_null_on_delete.sql` (now `ON DELETE SET NULL` — a task outlives the
bug it referenced, same "historical pointer" treatment as `base_page_id`). Verified: deleting
a bug with a linked task now succeeds and the task's `linked_bug_id` is nulled, not blocked.

Also added a third delete entry point: a 🗑 icon per row in the Sheet (spreadsheet) view
(`deleteRow()` in `BugBoard.tsx`, same `confirm()` + `isManager(role)` gate as the drawer's
button) — the Sheet view previously only supported deletion via multi-select + the bulk toolbar
button, with no direct per-row action. The column is gated on `isManager(role)` and only
rendered (both the `<th>` and each row's `<td>`) for staff who can actually delete, not shown
and disabled for everyone else.

### Release-notes version parsing (2026-09-18)

The version-gate card's "Expected version" field can now be filled two ways: type it manually
(as before), or paste/upload release notes and parse the version out of them — either way it's
just a normal editable input before Save, a parsed result is a starting point, not locked in.

- **`lib/parse-version.ts`** — pattern-matching, not an LLM call, by deliberate choice (asked
  for explicitly: Gemini's free-tier rate limits are already a known pain point elsewhere in
  this app, and version numbers in release notes are formulaic enough that regex handles them
  reliably with no API cost, no rate limit, no network round-trip). Tries, in order: a
  "version"/"release"/"ver" keyword immediately followed by a number (checked in the first
  ~500 chars first, then the whole document — release notes almost always state the version
  prominently up top); a bare `vX.Y[.Z]` token; any bare `X.Y.Z` anywhere as a last resort.
  Unit-tested against 9 realistic formats including a decoy version number elsewhere in the
  text (correctly ignored in favor of the keyword-associated one).
- **`POST /api/release-notes/parse`** — accepts either `{text}` JSON (pasted notes) or
  multipart `file` (PDF/DOCX/TXT/MD, reusing the existing `lib/extract-text.ts` from the
  requirements-document pipeline). Regular user-session auth gated on `canAdminister`, same as
  the settings page itself — not the shared-secret automation auth, since this is called from
  the browser by whoever is editing the project. Stateless: nothing is persisted here, the
  parsed version/filename just pre-fill the existing form fields client-side.
- **`components/VersionGateCard.tsx`** — new client component (the version-gate card was
  previously a plain server-rendered form) so the parse result can update the version input
  before the existing `updateProjectVersion` server action runs on Save.
- Verified live in the browser against the real AKD Trade Pro project: both paste-text
  ("Version 1.0.9" → correctly extracted "1.0.9") and file-upload (a `.txt` with "Release 1.0.8
  Notes" → extracted "1.0.8", filename auto-filled as the release notes reference) worked
  end-to-end; the real `current_version` was left untouched by not clicking Save.

### Retest tab (2026-09-18)

New per-project tab, "Retest" (`ProjectTabs.tsx`, between Requirements and Settings; new page at
`app/(app)/projects/[projectId]/retest/page.tsx`) — a dedicated place to run a retest pass:

- Lists every bug currently `status = 'fixed'` **or** `'ready_for_retest'` for the project
  (both mean "needs a retest," whether or not someone remembered to flip it to ready first —
  widened from `ready_for_retest`-only on the same day this tab was built, on request). A
  Status badge column in `RetestList.tsx` distinguishes the two at a glance.
- The version-gate card (`VersionGateCard.tsx`) sits at the top, admin-gated, same as Settings
  — a shortcut so confirming/updating the version you're retesting against doesn't require a
  trip to Settings.
- **`components/RetestList.tsx`** (client component) — each row has an inline "Close" action
  (`canEditBug` gated, same permission as the drawer's own status buttons) that sets
  `status = 'closed'` directly from this list (no drawer round-trip); `closed_at` is set
  automatically by the existing DB trigger (migration `0003`/`0014`), same as any other
  close. "Reopen" is deliberately **not** offered inline — a failed retest usually needs a
  comment explaining why, so that still goes through the full bug drawer via the row's
  "Open →" link (`?focus=<id>`, the same query param `BugBoard.tsx` already reads).
- Verified live: closing a real ready-for-retest bug from this list correctly set
  `status='closed'` and `closed_at` in the database and removed it from the list on refresh.

### Master Bug Library split by platform (2026-09-21)

`base_page.platform` (`'android' | 'ios'`, nullable; migration `0026_base_page_platform.sql`) separates the
library into an Android list and an iOS list. `NULL` = **unassigned**: the 78 pre-existing manual entries
were deliberately not guessed at and show under the "Generic Bugs" tab with per-row "→ Android / → iOS" and an
"assign all" shortcut (`components/MasterLibrary.tsx`). Rows created by automation (`house_slug` set, and
new ones from `/api/automation/failures`) are `android`, since automation only drives the Android apps.
- Tabs with counts; New entry and Excel import choose a platform; "Copy to iOS/Android" makes an independent
  copy on the other platform (same no-live-link rule as project copies); export includes a Platform column.
- **Strict project link:** the Android list connects only to Android projects and the iOS list only to iOS projects (`projectMatchesEntry` in `MasterLibrary.tsx`; enforced in the dropdown and again in `copyToProject`). Unassigned entries can go to any project until classified. The 13 legacy projects that had no platform (ABBASI, AHL, Eclear ×2, FDM, Rafi securities, Tejoree, Yaqoob Habib, ABA Ali Habib, Al Habib Capital, Alpha (Tejoree), Habib Metro, SCS Trade duplicate) were set to `android` on 2026-09-21 by request, so every project now has a platform. They have no `house_group`, so they get no iOS sibling / copy-to-sibling button; new projects still start with no platform. A project's platform is set from its **Settings → Platform** card (`updateProjectPlatform` in `app/(app)/projects/actions.ts`, admin only); projects that are half of a house's Android/iOS pair (`house_group`/`house_slug` set) are locked there because the platform is what links them to their sibling and to automation.
- **Generic Bugs (2026-11-10, decided with the user):** the "Unassigned" tab was renamed **Generic Bugs**: `platform NULL` now means the bug applies to Android and iOS alike (internally the tab key is still `unassigned`). Android/iOS entries have "→ Generic" (QA/admin, confirms first); New entry and Excel import offer "Generic". Android/iOS-bound users see Generic entries (migration 0070; Tradecast users don't). The REQ-14 route `/api/automation/bug-library` ties every Generic entry to every house.
- **Java to Flutter (2026-11-17, migration 0071; applied and deployed `b9f7ea1b`, asked for by the user: "another component in Bug Library … the bugs can be sent from projects to here"):** a fifth tab on `/master-library`, after Generic Bugs, for everyone on the main library.
  - **Sending:** QA/admin press "Send to Java to Flutter" in a project's bug drawer or on a bug card in cards view (added the same day, deployed `9deae33f`, at the user's request; both use `lib/java-to-flutter.ts`). The bug is copied into `base_page` with `collection = 'java_to_flutter'`, the project's platform, and `source_bug_id` / `source_project_id` (informational only, `on delete set null`, the usual no-live-link rule). A unique index lets a bug be sent once; the drawer then shows "✓ In the Bug Library's Java to Flutter list".
  - **The list:** shows every platform's entries with that collection, each with "from <project> (open bug)". New entry and Excel import on that tab go into it (`ImportBugsDialog collection=`). "Copy to project…" follows the entry's platform as usual, and copying to the other platform keeps the list. Export adds "Sent From Project".
  - **The other tabs** (Android, iOS, Generic Bugs, Tradecast, and `/tradecast/library`) show only `collection IS NULL`; "assign all" skips Java to Flutter entries.
  - **RLS unchanged:** QA/admin write (0006), visibility by platform (0034/0064/0070).
  - **Tested** on PGlite with a stub schema (8 checks): applies twice, existing entries untouched, one send per bug, unknown list refused, deleting the bug or project keeps the entry.
  - **Deploy order:** apply 0071 **before** deploying. Every library tab filters on `collection`, which fails until the column exists.
- New-bug duplicate suggestions (`NewBugDialog`) come from the project's platform plus unassigned entries;
  the new-entry duplicate check inside the library is scoped to the chosen platform (the same bug title on
  Android and iOS is legitimate).
- Gotcha fixed while building this: the page's server-fetched `initial` list is the Android tab only, so it
  must not be re-applied on `router.refresh()` (it briefly emptied other tabs). The per-tab query owns the list.
### Deployment: Cloudflare Workers
Live at `https://catalyst.umerfarooqsqa.workers.dev`. How to deploy, the build gotchas, the version log and rollbacks: the `catalyst-deploy` skill. Test file/PDF/native-module features against the deployed worker, not only `next dev`.

### Android app (Trusted Web Activity)
`android-app/` wraps the live portal as an Android app; build, signing and assetlinks are in the `catalyst-android-app` skill. **Never lose `android-app/catalyst-release.keystore` (backup in `~/.catalyst-android/`): without it the app can't be updated in place**, and `public/.well-known/assetlinks.json` must keep its fingerprint.

### PDF text extraction on Workers: unpdf, not pdf-parse (2026-09-21)

Uploading a PDF (requirements document or release notes) failed on the deployed portal with **"DOMMatrix is not defined"**. `pdf-parse` v2 wraps `pdfjs-dist`, which needs a browser-style `DOMMatrix`; in Node it is supplied by the native `@napi-rs/canvas` add-on, which does not exist on Cloudflare Workers, so it worked in `npm run dev` and failed live. `lib/extract-text.ts` now uses **`unpdf`** (a serverless PDF.js build that runs on Workers); `pdf-parse` was removed from `package.json` and from `serverExternalPackages` in `next.config.ts`. Deployed as `a8641f2d-34a5-4762-8f8f-0bfdb60b4e31`. Verified: the same tiny PDF returned 400 "DOMMatrix is not defined" before and 200 (`1.0.101`) after on the live worker, and a real 5-page release-notes PDF extracts in a local `workerd` run. Lesson: **anything that works in `next dev` can still break on Workers — test file/PDF/native-module features against the deployed worker.**

## Open questions / decisions pending

- Full RLS policy set per role — not yet written.
- Whether attachments live in a public or private Supabase Storage bucket (currently assumed
  private, served via signed URLs — confirm before building upload UI).
- Notification delivery is in-app only for v1 — email/Slack integration not yet decided.