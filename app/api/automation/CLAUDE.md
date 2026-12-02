# catalyst automation API (the aktrade runner connection)

(Moved from `catalyst/CLAUDE.md` and the deploy skill's log on 2026-09-29; loads when working under `app/api/automation/`. The decisions that must always apply are summarized in `catalyst/CLAUDE.md` under "aktrade automation connection".)

### aktrade automation connection (2026-09-18)

Catalyst is connected to the separate `aktrade` repo (Python/Appium + API test suites for
this same family of white-label trading apps), so a bug logged here with clear reproduction
steps is easy to hand to a QA engineer or a Claude Code session to turn into an automation
test case. This is deliberately **assisted, not automatic** — nothing here generates or runs
test code; it only exposes structured bug data. Do not build unattended test-generation/
execution on top of this without revisiting that decision (the API layer this connects to can
reach real trading-account actions like withdrawals and password changes).

- **`projects.house_slug`** (migration `0021_project_house_slug.sql`, nullable, unique) maps a
  catalyst project to a key in aktrade's `config/config.py` `APPS` registry (e.g. `nxgyc`).
  Most projects have no automation counterpart yet and are left `null`. The 8 currently-mapped
  slugs were confirmed against each app's real on-device label (via `aapt dump badging`), not
  guessed from project names — e.g. "MRA" was split into two projects (`MRA D-Trade` →
  `nxgmradtrade`, new `MRA Wiqaya` → `shariahmra`) because those are two separate apps that
  had been sharing one project, and a new `UBL Invest` project was created for `nxgufsl`,
  which had no catalyst project at all before this.
- **`GET /api/automation/bugs`** (`app/api/automation/bugs/route.ts`) — the read side of the
  connection. Takes `?house=<slug>` (+ optional `&status=`) or `?id=<bug-id>`, returns bugs
  with their `steps_to_reproduce` and metadata (severity, category, project). Auth is a shared
  secret (`AUTOMATION_INGEST_SECRET`, header `x-automation-secret`), not a user session —
  called server-to-server from the Python side, which has no catalyst login. Uses
  `serviceRoleClient()` (`lib/supabase/admin.ts`), exactly the "inbound webhook" case its own
  doc-comment describes.
- This route is added to `PUBLIC_PATHS` in `lib/supabase/middleware.ts` (alongside
  `/api/push/dispatch`) so the session-redirect middleware doesn't intercept it before the
  route handler's own secret check runs — **any future `/api/automation/*` route needs the
  same exemption or it will silently 302 to `/login` instead of running.**
- On the aktrade side: `fetch_bug_context.py` and the Control Center page `/bugs-md`
  (`utils/bug_markdown.py`, 2026-12-02) export bugs as Markdown under `bug_context/`. They read
  `all-bugs` (filtered by house on the runner) and use this endpoint's `?id=` for a single bug.
  Bug job files still use `fetch_bug_context._render`.
- **`projects.current_version` / `projects.release_notes_ref`** (migration
  `0022_project_expected_version.sql`) + **`GET /api/automation/version`**
  (`app/api/automation/version/route.ts`, same shared-secret auth, already in
  `PUBLIC_PATHS`) — REQ-2's version-gate source of truth. Editable per-project via a "Automation
  version gate" card on the project's settings page (`updateProjectVersion` server action in
  `app/(app)/projects/actions.ts`), visible only when the project has a `house_slug`. Seeded
  for all 8 houses from each app's real on-device `versionName` (`adb shell dumpsys package`).
  aktrade's `utils/release_notes.py` and akdapiautomation's `conftest.py` both call this before
  running: a confirmed mismatch aborts the whole session (`pytest.exit`); an unreachable
  catalyst or unset version warns and continues rather than blocking every run outright. The
  API-side check compares against the suite's *configured* `API_CLIENT_VERSION`, not a
  server-echoed value — no such field was found in `TickLoginServlet`'s response; revisit if
  one is ever confirmed.
- Duplicate empty project rows exist from an earlier bulk-seed (`Eclear` ×2, `SCS Trade` ×2,
  neither pair has any bugs/requirements/tasks) — flagged, not cleaned up; harmless to this
  feature since only one of each pair got a `house_slug`.

### Releases, automation runs, recurring bugs, completion email (2026-09-21)

Migration `0025_releases_automation_runs_recurring.sql`: `releases` (per project+version, status
`in_progress`/`done`, `discrepancies` jsonb, `notify_emails`), `automation_runs`, `projects.notify_emails`,
`bugs.{source,automation_key,release_id,recurring,occurrences}` (unique partial index on
`(project_id, automation_key)`), `base_page.{house_slug,recurring_count}`. RLS: authenticated read-only;
all writes go through the service role.

Routes (all shared-secret via `checkAutomationSecret`, all in `PUBLIC_PATHS`): `POST /api/automation/`
`runs`, `failures`, `release-notes`, `release-complete`. `lib/automation-release.ts::resolveRelease`
finds/creates the release for (house, version). Recurrence = a bug that was closed/fixed/ready_for_retest
fails again (reopened) or still fails in a later release -> upserted into `base_page` as `master_bug`.
`lib/release-cross-check.ts` is heuristic (bullet-line claims vs bug titles); output is a review aid.
`lib/email-server.ts` sends via Resend (`RESEND_API_KEY`, `EMAIL_FROM`); unconfigured = release still
marked done, email skipped and reported. Recipients: "Completion email recipients" field on the version
gate card. Completion is idempotent (second call returns `already_done`, no second email).
Verified live with curl and the Python client against throwaway versions (rows deleted afterwards).

### Auto-test reports (2026-09-30, migration 0039; applied 2026-10-01, deployed `438d9f04-b4f4-4866-af61-f9f4b8f4c5f0`)

- **`POST reports`** `{house, platform, run_id, version?, runner?, status, started_at?, finished_at?, cost_usd?, summary, report}`.
  - The runner's auto-test report (aktrade `utils/autotest_report.py`), at most 4 MB.
  - Upserted on (project, run_id), so a resend replaces it. Linked to the version's release if it exists; never creates one.
  - Returns `{report_id, project_id}`.
- **`POST reports/[id]/files`** `{platform, name, kind: excel|screenshot, content_type, b64}` (max 15 MB).
  - Stored in the private `automation-reports` bucket at `<project>/<report>/<name>`, replacing any file of that name.
  - Recorded in `files`; the workbook also goes in `excel_path`.
- **`GET requirements?house=&rows=1`:** the project's client requirements (id, title, description, severity, category, document) for the auto-test context.
- **No bugs on arrival (decided):** findings become bugs only through the report page's "File as bug" (`app/api/projects/[projectId]/reports/[reportId]/file-bug`, session auth). There, a QA/admin inserts the bug under their own session: source `automation`, `automation_key` `autotest:<run>:<n>` (dedupes), the report's release. The screenshot is copied as a normal attachment, and the finding is marked filed.
- **UI:** the report list is on the project's Automation tab (`AutotestReportList`). The report page is `projects/[projectId]/automation/reports/[reportId]` (`AutotestReport`), with:
  - stats and what the run learned from;
  - findings with screenshots and "File as bug";
  - the requirement coverage table;
  - past bugs re-checked on this app;
  - every test (expandable), the screen map, and learnings;
  - downloads: the run's workbook (signed URL) and "Export report (.xlsx)", six sheets built by `lib/export.ts::exportWorkbook`.
  - Hidden from developers like the rest of automation (RLS `not is_contributor() and can_see_project`).

### Screens (2026-11-24, migration 0079)
How bugs are filed under app screens is described in `catalyst/CLAUDE.md` ("Screens"). The runner's side:
- **`POST screens`** `{house, platform, screens:[{name, activity?, ids?, notes?, reach?}]}`: the house's screen map (aktrade `projects/<platform>/<house>/screens.json`).
  - Screens are matched by `name_key`. A new one is added (`source automation`, description from notes + reach, `match_ids` = the activity unless it is `unknown`/`Flutter`).
  - An existing one only gains: the activity in `match_ids`, and a description when it has none. A person's name, description, keywords and order are never changed.
  - The runner sends a map only when it changed (aktrade `utils/portal_sync.py::push_screens`, the sync's "screens" step). A 404 (route not deployed, or no project for the house) is skipped and retried.
- **`GET screens?house=`:** the project's screens (name, phone ids, whether it has a reference shot).
- **`screen` on bugs** (a name, `lib/screens-server.ts::resolveScreen`):
  - **`bugs/export` and `failures`:** the project's screen of that name, or a new one (`source automation`).
  - **`failures`:** an existing bug gets the screen only if it has none.
  - **Grok (`POST/PATCH /api/grok/bugs`):** never adds screens. An unknown name becomes the bug's `screen_hint`.
- **aktrade sends it:**
  - a Development Portal bug-log import (`bug_log.as_portal_bug` → `bug_export.export`);
  - a failing `test_auto_<screen>` file, via `dev/deep_screens.json` (`catalyst_client.post_failures`).

### Network tests (2026-11-25, migration 0080, decided with the user; not applied or deployed yet)
The user chose bad-network testing, pass/fail limits + alerts and background data use, with results in the aktrade Control Center and here. The runner side is in aktrade `network_test/CLAUDE.md` ("Suites, limits and the portal").
- **`POST network`** `{house, platform, run_id, suite (market_depth|recovery|background), verdict (pass|warn|fail|skipped), version?, run_ts_iso?, test_result?, checks[], metrics{}, hosts{}, latency?, app_domain?, app_bytes?, total_bytes?, test_symbol?, reason?, error?, start_gate_skipped?}`: one row of `network_runs`, upserted on (project, run_id) so the runner's outbox may resend it.
  - A release is linked only if that version's release already exists; never created.
  - **Alerts:** every `fail`-level check is synced through `app_warnings_sync` with its **own source** `network_<check id>` (fingerprint `network:<check id>`, kind `network_<check id>`, severity `warning`): failing raises or keeps it; passing clears it and, being amber, closes it by itself (0060). A check not measured in this run (e.g. prices outside market hours) leaves its warning alone. These are Not critical cards in My Queue (App health; label "Network test"): no bell, no email, no bug (0062/0066 rules unchanged). Returns `{id, project_id, release_id, alerts: {raised, cleared, errors}}`.
- **`GET network?house=&limit=`:** the latest runs (verdict and checks).
- **UI:** the project's Automation tab, "🌐 Network tests" (`components/NetworkRuns.tsx`, anchor `#network`, which the warning cards link to): the latest verdict per suite, the runs, and per run its checks (measured vs limit), scenarios, background data and flagged hosts. A failed check has **File as bug** (QA/admin, session auth, `app/api/projects/[projectId]/network/[runId]/file-bug`): the bug is inserted under the person's session with `source automation`, key `network:<run_id>:<check id>` (a second click finds the same bug), the run's release, area left for QA.
- **RLS:** select-only, `not is_contributor() and can_see_project(project_id)` (like `automation_reports`).
- **Tested:** 0080 on PGlite (`supabase/tests/0080_network_runs.test.mjs`, 11 checks: applies twice, upsert key, suite/verdict checks, QA sees all, platform QA sees its platform, developers see none, no user writes, cascade on project delete); `tsc --noEmit`.

### Requirements documents sent from catalyst (2026-09-30, not deployed yet)

- **`POST requirements/claim`** `{platform, runner, houses?}`: the oldest `pending` document of a project with an app on that platform (Android `house_slug`, iOS `house_group` + `platform = 'ios'`, as `resolveProject`), limited to `houses`.
  - The claim is a conditional update, pending → processing, so there is no double claim and no SQL function.
  - It returns the document with a 10-minute signed download URL, or `{document: null}`. A missing file is marked `failed` and skipped.
- **`POST requirements/[id]`** `{platform, status: processing|failed, error?}`: the runner reports a retry or a failure/discard.
  - Only processing/failed rows change. A completed or re-sent (pending) row answers 409, so a stale report can't undo a person's "send again".
- **`POST requirements` with `document_id`** completes that row instead of inserting a new one. It refuses a row from another project (404) or one already completed (409), and restores the old status if the `base_page` insert fails.

### App warnings, checked in the cloud (2026-10-26, migrations 0055 + 0056 applied, deployed `47118b70`; replaces the same day's runner-pushed Play versions)
Decided with the user: every warning about an Android app is a card in My Queue for admins and QA, and nothing depends on a tester's PC. The runner route `POST play-versions` (0055) was removed; `play_versions` stays as the Play facts table, now written by the cloud job.
- **Clock:** `pg_cron` job `catalyst-app-monitor` (every 5 min) → `app_monitor_sweep()`. It raises/clears "checks have stopped" per app (`stale_minutes`, so a dead Worker is visible), then pings the Worker when a check is due (`app_monitor_kick`: pg_net POST `monitor_url` with header `x-monitor-secret`, both in `private.settings`).
- **Worker:** `POST /api/monitor/run` (`lib/monitor/run.ts`, in `PUBLIC_PATHS`, secret checked against the DB through `monitor_setting`). It claims due checks one at a time (`monitor_claim`, skip locked; a claim older than 10 min is taken back) for ~20 s and reports each (`monitor_done`: next run after `play_minutes`/`vitals_minutes`, a failure retries in 15 min, doubling).
  - `play`: Play releases (edit opened and deleted, `tracks/production`, plus `tracks.releases.list` for the review state), writes `play_versions`; target API (`target_api_rules` × `releases.target_sdk` of the live and the current version); portal (no current version, no release notes, critical bugs open on the live version).
  - `vitals`: Play Developer Reporting API, DAILY in America/Los_Angeles up to `freshnessInfo`: user-perceived crash/ANR 28-day rates overall and per phone model (≥ `device_min_users`), stuck background wake locks, `anomalies` of the last 7 days, and crash clusters first seen in the live build (`errorIssues:search`). Amber at `early_share` of a limit, red over it.
  - **Google auth:** `lib/monitor/google.ts` signs an RS256 JWT with WebCrypto from the key in Vault (`play_key_secret`, service role only) and caches the token 55 min. No Google libraries.
  - **Which key:** `play_key_apps`, filled from each key's Reporting API `apps:search` (re-listed after a day when an app has no key), else each key is tried directly with an edit.
  - **Never clears a real card by accident:** when Google can't be read, the source is left as it was and a `monitor_*` warning says why.
- **Instant re-checks:** triggers on `projects.current_version` / `android_package` / `platform` and `releases.target_sdk` / `release_notes_ref` → `monitor_request` (the app's `play` check due now + kick).
- **Warnings:** `app_warnings` (one row per project + fingerprint). `app_warnings_sync(project, source, items, clear)` inserts new ones, refreshes ones still true, marks missing ones cleared (`active = false`, still open), and reopens closed ones that are true again. New, reopened or amber→red ones call `app_warning_notify`: the bell (`notification_type` `app_warning`, `notifications.related_warning_id` → `/my-queue#w-<id>`) for every admin and manager who can see the project; critical ones also go straight into `email_outbox` (kind critical, honouring `notification_emails` and opt-outs; `lib/email-render.ts` words them as app warnings). People close cards with `app_warning_close` (QA/admin).
- **Play Console emails:** `POST /api/intake/play-mail` (header `x-play-mail-key` = `private.settings` `play_mail_key`), sent by the Google Apps Script shown on Admin → Google Play. Each Gmail message is stored once (`play_emails`); one naming an app (package, else one project's name, `lib/monitor/rules.ts::matchMailProject`) becomes a card per mail thread (never cleared by itself). Unmatched ones are assigned on the admin page.
- **Admin → Google Play** (`app/(app)/admin/google-play`): upload keys (Vault, `play_key_put`/`play_key_delete`, admin only), monitoring on/off (`app_monitor_config.enabled`, off until the keys are in), run now, thresholds, target API rules, the Apps Script, unmatched emails, history.
- **Runner (read-only):** `GET app-warnings?house=` returns the open warnings and the Play facts for the aktrade start gate.
- **Versions:** `releases.target_sdk` (VersionsPanel "API n", add-version field, `release-notes/add` `target_sdk`); `projects.android_package` (Settings; seeded `com.catalyst.<house_slug>`; `projects` POST `package`).
- **Tested** on PGlite with a stub schema (29 checks: queue, claim, sync/clear/close/reopen, notify recipients and email opt-out, Vault keys, stale sweep) and the rules with 27 unit cases. Live: migrations applied, routes answer 401 to wrong secrets, a rolled-back sync on ZLK gave 5 bells + 4 emails. The Google side runs once the keys are uploaded and monitoring is switched on (Admin → Google Play).

- **First live run (2026-10-26) and migration 0057:**
  - **Cloudflare's per-run request limit (~50 subrequests; every Supabase and Google call counts):** the first Worker looped over checks for 20 s and died with "Too many subrequests" after ~3 apps. Now one check per invocation (`runMonitor`), and the sweep pings the Worker once per due check, at most 8 per sweep; "Run checks now" pings 8 times. A check needs ~20-25 requests. Key listing is capped at `KEYS_PER_RUN` = 2 keys per run; while keys are still unlisted the check is "pending" (retried, no card).
  - **No keys at all → no cards:** monitoring was switched on before the keys were uploaded, and every app got red "can't be checked" cards, each emailed to every admin and QA (112 emails). Now a missing key set is only an error on the check (Admin → Google Play shows it).
  - **Monitor-health cards** (`monitor_*` sources) ring the bell but are never emailed, and close themselves once the check works again ("Closed by itself: the check works again."). App cards still wait for a person.
  - **Verified:** the Reporting API answered from Cloudflare (`apps:search`: the 14 keys reach 40 apps; catalyst 22, abbasi 6, arifhabib 6). PGlite tests now 33 checks.

- **Who and what (2026-10-26, migration 0058, decided with the user; replaces "admins and QA"):** only **serious** problems (severity critical, from the app's own checks: releases, vitals, target API, portal, Play Console emails) become cards, bells and emails, and only for the **App health** role category (`role_categories.app_health`; members = `profiles.skills`, managed on Admin → Role categories; seeded: Umer Farooq). Amber warnings, "version has no release notes" (now amber: a QA reminder, not an app problem) and the monitor's own problems are listed on Admin → Google Play only. App health members see and close cards even at developer level (`in_app_health()` in the RLS policy and `app_warning_close`).

- **Play Console "Policy status", and every app in the accounts (2026-10-27, migration 0059, decided with the user):** the user's goal is that page ("App not available to new users on Android versions higher than your target API level", "App updates with these issues will be rejected ... Fix by Nov 1"). Google has no API for it, so:
  - **Target SDK is read from Play, not typed in.** `lib/monitor/apk.ts` lists the build's generated APKs (`generatedApks`, allowed with "View app information"), downloads only the first 256 KB of the base APK (Range; ~10 KB is used) and reads min/target SDK from `AndroidManifest.xml` (binary XML, by attribute resource id). Once per build, into `play_builds`. Checked against aapt on JS 1.0.13 (min 26 / target 36). Apps uploaded as plain APKs have no generated APKs: "target SDK unknown" (amber), and `releases.target_sdk` is the fallback.
  - **Cards in Play Console's words** (`targetApiWarnings`): red "App not available to new users …" (live below the rule for existing apps), red "App updates will be rejected: must target Android 16 (API level 36). Fix by Nov 1, 2026 (N days away)" (live below the rule for updates; `target_api_rules.extended_to` = Google's extension), red when the version QA is testing would be refused, amber for a deadline within `target_warn_days`. A suspended app (Play's API answers "The app is suspended") is a red "App is suspended on Google Play".
  - **Every app the keys reach gets a project** (decided: create one, not a project-less card). `play_app_claim` → the Worker reads the Play Store title → `play_app_adopt`: an Android project with the same name and no app is linked, else a new project `added_from_play` (name taken → "Title (package)"). One app per Worker run; the sweep also pings while apps wait. Such projects skip the portal checks (no versions or notes there).
  - **What was found (2026-10-27, read from this PC):** every catalyst project's live build targets API 36. The Policy status issues are on older apps in the same accounts: API 34 or lower on com.catalyst.scs 5.5.4, com.catalyst.tick 5.5.7, com.catalyst.eclear 3.2, com.catalyst.ahcml 5.6, com.catalyst.alfaadhi 5.0.3, com.catalyst.fdm 5.7, com.catalyst.hmfs 1.0.2, com.catalyst.hmfsit 1.0.3, com.catalyst.nxgfdm 0.39.103, com.catalyst.nxgmaksl 0.33.5. About 16 live apps are APK uploads; com.directfn.mobile.jsg is suspended.
  - **Still only by email:** the rest of Policy status (Data safety, permissions declarations, ...) has no API; it arrives through the Play Console emails (Apps Script above).
  - **Tested:** PGlite, 18 checks (`play_builds` RLS, extension constraint, claim never repeats within the hour, link by name / new project / "(package)" fallback / never two projects per package, sweep pings for waiting apps); rules with the user's own example.

- **Fixes from the 2026-10-27 test run (migration 0060, asked by the user: "why don't notifications arrive when my PC is off"):** the cloud ran all night; delivery and the monitor's own reporting were at fault.
  - **Cards:** one closed while its problem is still true stays closed (acknowledged) and reopens only after the problem cleared and came back (before: reopened + emailed hourly). Amber warnings close themselves when no longer true. Amber→red re-notifies at most once a day. "Checks have stopped" (`monitor_stale_*`) now rings App health and shows in My Queue.
  - **Emails:** app warnings found within a minute go out as one email (`app_warning_email`); a failing insert for one person no longer drops everyone's bell.
  - **Checks:** a check that couldn't read Google is a failure now (`{ok, note}`; before it set `last_ok_at`, so the stale alarm never fired); a run that died (claim > 10 min) counts as a failed attempt with back-off; a re-check requested during a run survives `monitor_done`; pg_net waits 120 s; one failed Play read or a partial vitals read keeps the existing cards (last known live build; `p_clear = false`).
  - **Keys and apps:** every key is re-listed daily as its own run (`refreshDueKey`; before, only while some app had no key, so new apps were never adopted); a key that lost access (404/403, not "Cloud project already in use") is unmapped; fallback keys are tried in random order; a deleted or unlinked adopted app isn't adopted again (`play_apps_ignored`).
  - **Rules:** live build found by its code (custom release names); `1.0.6-hotfix` names; an app whose only release is a staged rollout has a live version; no "version mismatch" when QA already moved past the version still rolling out; one red card when the live and tested versions break the same rule; rates at the limit are red and shown with two decimals; per-model cards up to 10; Pacific date for deadlines.
  - **Play Console emails:** a card per email (not per thread), on every app a mail names (whole package names; longest app name wins); a mail naming no app rings App health (`play_mail_unmatched_notify`); severity matches "suspended/suspension/rejected/terminated/not approved/target API/data safety/declaration/verify your identity/account closed" and no longer a bare "deadline"; the route takes 10 mails per call (`accepted`) and the Apps Script sends oldest first in batches, advancing only past what catalyst took.
  - **Tested:** PGlite 25 checks for 0060 (plus the 0058/0059 suites on top of it); probing unit tests on the live project list.

- **Three levels and expandable cards (2026-10-27, asked by the user; code only, no migration):** My Queue now lists **every** open warning for App health, in tabs **Critical / Not critical / Negligible** (`lib/monitor/levels.ts::warningLevel`, `components/AppWarningsSection.tsx`). Critical = red and still true; not critical = amber and still true; negligible = the condition has cleared (card waiting to be closed) or a note about the checker itself (`monitor_play`/`monitor_vitals`, an unreadable release name, Reporting API off). "Checks have stopped" stays critical. Who is notified is unchanged (critical only, 0060). The tab opened first is the highest level with cards; a `/my-queue#w-<id>` link picks that card's tab and opens it. **Details ▾** opens a card in place: full text; the app's versions (version QA is testing, live and upcoming on Play with build code, rollout, status and the target/min SDK read from Play, `play_versions` + `play_builds`); the warning's own facts (`app_warnings.data`, labelled by `warningFacts`); first/last seen, cleared, times it came back.

- **Cards and emails didn't match: "checks have stopped" fired for healthy apps (2026-10-28, migration 0061, found by the user):** of the 255 app-warning email items since 0060, 234 were "Android vitals checks have stopped". The sweep called a check stale after `stale_minutes` (180) without a success, but vitals run every `vitals_minutes` (360), so each app's vitals card opened 3 h after every good run, emailed, then closed itself at the next run: the email arrived, the card was gone. Now a check is stale after **its own interval + `stale_minutes`** (vitals 9 h, Play 4 h). PGlite (scratchpad `test0061.mjs`, 14 checks): without the fix a healthy day raised the alarm on 24 of 49 sweeps; with it, none, while a check really stopped for 9.2 h / 4.2 h still turns red once and closes quietly when it works again. The other differences are by design: an email lists every warning found in the same minute (150 emails carried 461 warnings), amber warnings and the monitor's own notes get no email, and 110 emails on 2026-10-26 went to everyone before 0058.

- **Critical = the user's five categories, and only Critical is emailed (2026-10-28, migration 0062, the user's list):** A. Play policy / suspension (`app_suspended`, a serious `play_email`); B. target API compliance (`target_api`); C. crash/ANR rate over Google's limit (`crash_rate`, `anr_rate`, `*_device`); D. a new crash/ANR in the live build (`new_crash`); F. critical bugs open on the live version (`critical_bugs_live`); each only while red. `lib/monitor/levels.ts::CRITICAL_KINDS` (My Queue) and `app_warning_is_critical()` (SQL, used by `app_warning_notify`) hold the same list: keep them in step (the PGlite test compares them). Everything else (untested live build, version mismatch, rejected/halted release, wake locks, "checks have stopped", amber) is a Not critical card with **no bell and no email**; the bell follows the email so the counts match. A Play mail naming no app rings only when serious. PGlite `test0062.mjs` (19 checks) plus the 0060/0061 suites re-run with a Critical kind (all pass).

- **"Critical bugs on live" is its own tab (2026-10-28, asked by the user; code only):** `critical_bugs_live` (F) comes from catalyst's own bugs, not Google Play, so My Queue files it in a 4th tab, `live_bugs` (`levels.ts`), between Critical and Not critical. It is still emailed (`EMAILED_KINDS`, renamed from `CRITICAL_KINDS`; SQL unchanged). Each card lists the bugs (critical, open / in progress / reopened, on the release the monitor counted: `data.release_id` since this change, else the version in the title), linked to `/bugs/<id>` with status and assignee.

- **"Crash & ANR rates" is its own tab too (2026-10-28, asked by the user; code only):** C (`crash_rate`, `anr_rate`, `crash_rate_device`, `anr_rate_device`, while red) is filed as `rates` (`levels.ts` `RATE_KINDS`), after Critical; amber rates stay Not critical. Still emailed (SQL unchanged). Critical now holds A, B and D only.

- **"New crashes in live build" is its own tab too (2026-10-28, asked by the user; code only):** D (`new_crash` while red) is filed as `new_crashes`, after Critical; amber new crashes stay Not critical. Still emailed (SQL unchanged). Critical now holds A (suspension / Play policy) and B (target API) only.

- **"Email me" per tab, per person (2026-10-28, migration 0063, asked by the user):** each App health member switches emails on or off for each My Queue tab (switch under the tab's description; ✉ on tabs that email). Stored in `app_warning_email_prefs` (user, category, enabled; RLS: own rows only). No row = the tab's default: Critical, New crashes, Crash & ANR rates and Critical bugs on live on; Not critical and Negligible off (= 0062). `app_warning_notify` files the warning with `app_warning_category()` (the SQL twin of `levels.ts::warningLevel`; the PGlite test compares them on 864 cases) and tells only people whose switch is on (`app_warning_emails_on`); the bell follows the switch so cards, bells and emails keep matching. A serious Play mail naming no app follows the Critical switch. `notified_at` is set only when someone was told, so an amber card nobody heard about still rings if it turns red the same day (caught by the 0062 suite). PGlite `test0063.mjs` 21 checks + the 0060/0061/0062 suites, all pass.
- **Critical cards are bugs too (2026-10-28, migration 0065, decided with the user):** a card's "Open" went to the project's Bugs page, where nothing about it was logged. Now every card in the Critical tab (`app_warning_category = 'critical'`: suspension, serious Play mail, target API) is filed once as a critical bug in its project (`source = 'app_monitor'`, `automation_key = 'app_warning:<id>'`, the warning's version, else the current one; routed by the project's usual assignment) by the `trg_app_warnings_file_bug` trigger, so every path that writes a warning is covered. `app_warnings.bug_id` links it; the card shows the bug's status and assignee and "Open bug" goes to `/bugs/<id>`, with "Where to fix" for a Play Console / Gmail link. A warning that comes back reopens its fixed/closed bug; a bug a person deleted is filed again only on a comeback. Closing the card doesn't close the bug or the other way round. PGlite `test0065.mjs` 16 checks. **Since migration 0066 (same day, asked by the user)** the "Crash & ANR rates" and "New crashes in live build" tabs are filed the same way (`app_warning_files_bug()` = category critical, rates or new_crashes); a new crash's Play Console issue link is the bug's "Where to fix it". Not critical / Negligible / Critical bugs on live aren't filed. PGlite `test0066.mjs` 20 checks. **Assignment (migration 0067, 2026-11-02, the user's report that they stayed unassigned):** the bugs are filed under the App health role category (`area = 'app_health'`), so `trg_bugs_default_assignee` gives them to the project's App health person if set, else the least busy App health member who can see the project (assignable roles only: an Admin-role member is never picked), else the project's developer; 0067 assigned the open unassigned ones the same way. PGlite `test0067.mjs` 8 checks.

- **Firebase Crashlytics (2026-11-19, migration 0073 applied in the SQL editor, deployed `6ec52dff`, decided with the user):** a third check, `crashlytics`, beside `play` and `vitals`.
  - **Route:** cloud pull. No Blaze plan or Cloud Function. Google has no documented read API, so `lib/monitor/crashlytics.ts` calls the one Firebase's own CLI uses: `firebasecrashlytics.googleapis.com/v1alpha/projects/<number>/apps/<appId>/reports/topIssues`. It makes one call per error type (FATAL, ANR, NON_FATAL) with `filter.interval.*` = the last `crashlytics_days` (7). If Google refuses the type filter (400), one call is made without it. A change on Google's side shows as a `monitor_crashlytics` note, then "Crashlytics checks have stopped". No card is cleared.
  - **Keys:** `crashlytics_keys` live in Vault (`crashlytics_key_put/delete/secret`, admin only), uploaded on Admin → Google Play → Firebase Crashlytics, which also shows the setup steps. Each key is a service account with **Firebase Crashlytics Viewer** in each Firebase project. The Firebase Crashlytics and Firebase Management APIs must be enabled in its project. The user has only viewer access, so a Firebase Owner makes the key.
  - **Apps:** the Worker lists each key's Firebase projects and their Android/iOS apps daily (`refreshDueCrashlyticsKey`, its own run) into `crashlytics_apps`. `crashlytics_match()` links Android apps by `android_package` and iOS apps by `ios_bundle_id`, and keeps one `crashlytics` check per linked project. `app_monitor_sync_project` now manages only play/vitals: before, it deleted every check of a non-Android project.
  - **Queue:** `monitor_every(check)` gives each check its interval (`crashlytics_minutes` = 60), used by claim, done and the sweep. `monitor_claim` returns the bundle id as `package` for iOS. A new current version re-runs Crashlytics too.
  - **Rules (`lib/monitor/crashlytics-rules.ts`, the user's choice "new fatal issues"):**
    - **Becomes a crash card:** a FATAL/ANR issue first seen in the version QA is testing (any users) or in the live Play version (≥ `new_crash_min_users`), or one flagged regressed in either. It is `kind new_crash`, critical, fingerprint `crashlytics:<issue id>`, `data.version`. So it is the "New crashes" tab, emailed, and filed once as a critical bug (0066; area app_health; the bug says "Firebase Crashlytics").
    - **Listed only:** non-fatal issues new in those versions are `crashlytics_nonfatal` warnings (Not critical, no bug).
    - **Left out:** muted, closed and older issues.
    - **Caps:** at most 20 + 10 cards per check.
  - **Setup done 2026-11-19 (redeployed `db1a06ec`):** service account `catalyst-crashlytics@akd-tick-next-generation.iam.gserviceaccount.com` (made in AKD TradePro, where the user is Editor; both APIs already on there). Its JSON key went to the user's Downloads, and the user uploads it on Admin → Google Play. The user is Editor, not Owner, so the Owner (itsolutions.catalyst@gmail.com) grants Crashlytics Viewer in the 29 Firebase projects with `docs/crashlytics-grant.sh` (Cloud Shell). Listing now uses `projects/<id>:searchApps` (one request per project, up to 36 per key). A listing that finds nothing or fails is retried hourly, not daily.
  - **Own My Queue tab (2026-11-20, migration 0075, asked by the user; deployed `60b35668`):** "Firebase Crashlytics" (category `crashlytics`, violet), between "New crashes in live build" and "Crash & ANR rates". `app_warning_category` and `levels.ts::warningLevel` both put a critical `new_crash` from source `crashlytics` there. Still filed as bugs (`app_warning_files_bug`), with its own "Email me" switch (default on; a valid `app_warning_email_prefs.category`). Non-fatal stays Not critical. The first day filed 115 cards and bugs.
  - **Throughput (migration 0074, 2026-11-19):** the sweep starts up to 16 Worker runs per 5 minutes (was 8). With 8, Play + vitals + Crashlytics (~91 checks/h) left an 80-check backlog.
  - **Listing fixes (deployed `b98097ad`):** projects and apps are de-duplicated before the upsert (one listing named the same app twice: "ON CONFLICT DO UPDATE command cannot affect row a second time"). The first key upload went into the Play keys box by mistake; it was moved Vault-to-Vault to `crashlytics_keys` in SQL.
  - **Logged at Crashlytics' own time (2026-11-23, asked by the user: "log it according to the date and time it was posted on Crashlytics"; migration 0076 applied 2026-11-23 in the SQL editor and verified; deployed `9fa7cc96`):**
    - **Why:** the topIssues report has no times (checked on the 130 live cards: none had one), so cards and bugs carried catalyst's finding time; the first check filed 115 in the same minute.
    - **Reading (from the events, 2026-11-23, the user's choice after `issues/<id>` gave no times):** `checkCrashlytics` reads each card's events (`events?filter.issue.id=<id>` with an interval, the CLI's `listEvents`; `fields=events(eventTime,receivedTime),nextPageToken` and `page_size=100`, so no stack traces come back; on a 400 for `fields` it falls back to pages of 2). **Posted** = the oldest event Crashlytics keeps (90 days, so an older issue shows its oldest kept event), **latest crash** = the newest, both by `eventTime`.
      - **Exact, not estimated:** a page that is all of a window's events, or one that starts at the wanted end (Google's order is read from the page itself), gives the time at once; otherwise the window is halved around the known end until it does. Issues with up to 100 events in 89 days take one request.
      - **Budget:** `EVENT_REQUESTS_PER_RUN` = 25 per check (with the 3 reports, 28 Google requests). Every card gets one look before any search goes deeper. An unfinished search is saved as `data.crashlytics_first_search` {lo, hi} and continues on the next hourly check.
      - **Stored** as `data.crashlytics_first_seen` / `crashlytics_last_seen` and carried over (the sync replaces `data`). The posted time is never read again; the latest crash only after new events.
      - **Errors:** a 400/401/403/404/429 stops the reading for that check with the note "reading crash times: …"; others count as "N crash time read(s) failed". Cards are still saved.
      - **Tested** with Google/Supabase faked (20 cards, events from 1 to 2000 each): exact times for newest-first and oldest-first orders, without `fields`, and with Google capping pages at 10; 2–6 checks to finish; a new event moves only the latest crash (4 requests).
    - **Card:** "Posted on Crashlytics <time>" under the app name (viewer's time zone), both times in Details, and the Firebase Crashlytics tab ordered by it, newest first. The detail text says it in PKT.
    - **By house (2026-11-24, asked by the user, no migration):** the Firebase Crashlytics and Crash & ANR rates tabs list their cards in one group per app (apps A–Z, a heading with the app's count linking to the project), with a row of app chips that jump to each group. Within a group the tab's own order is kept (Crashlytics newest first). `BY_HOUSE` / `byHouse` in `components/AppWarningsSection.tsx`; the other tabs are unchanged.
    - **Bug (0076):** `app_warning_file_bug` sets the bug's `created_at` ("Logged") to `crashlytics_first_seen` and names it in the description; `trg_app_warnings_crashlytics_time` re-dates a catalyst-filed bug (`automation_key app_warning:<id>`) when the time arrives later, which backfills the existing bugs. No logic reads `bugs.created_at` (SLA uses `now()`, emails fire on insert).
    - **Tested:** rules (8 checks) and a scripted check with Google/Supabase faked (8 checks: 15 reads, then the 5 missing, none when nothing changed, one on new events, stored times kept, same issue listed twice); 0076 on PGlite with stub tables (8 checks). **Live, 2026-11-23 after the deploy:** the SCS Trade check ran OK (20 cards seen, no error recorded), but no card got a time: Google's `issues/<id>` answered without `firstSeenTime` / `lastSeenTime` (both optional in the CLI's type). Replaced the same day by reading the times from the events (above), deployed `d1a57e84`: SCS Trade's next check ran OK, 19 of its 20 current cards got their posted time in one check (the 20th's search was saved to continue), and all 19 bugs were re-dated to it.
  - **Overlap:** an Android crash new in the live build can also come from vitals (`errorIssues:search`). It then has two cards and two bugs, since the issue ids differ.
  - **Tested:** 18 unit checks of the rules and tsc. Live: the 7 replaced functions were checked to be the 0056/0060/0061/0067 versions first. The migration ran in one transaction (its text hash-checked against the file). After it, Play checks still claimed and finished on the new functions (11 OK in the first minutes; the 2 errors are MRA's old "no key reaches this app"), and the admin page renders the new section. The Crashlytics API itself has not been called yet (no key).

### Bug Library, export and all-bugs routes

- REQ-14 bug-library API built 2026-09-24: `GET /api/automation/bug-library?house&platform[&version]` (read-only, shared secret). It returns `master_bug` rows on that platform's list that have `house_slug = house` or were copied into the house's project (`bugs.base_page_id`). With `version`, it also returns the release status and the REQ-14 **gate** (`lib/regression-gate.ts`, pure function). The gate passes when every bug in `releases.claimed_bugs` (written by `release-notes` via `claimedBugs()`, same matching as the cross-check) has its most recent `test_bug_<id8>` result in this release's `automation_runs.test_results` (sent by `runs` as `tests: [{key, status}]`) equal to `passed`. Unassigned rows are excluded. Migration `0033_req14_claimed_bugs_and_test_results.sql` adds the two jsonb columns. Migration applied and deployed 2026-09-24 as version `1f0f6ad2-6b84-48e1-844b-6b2d14d5f7dc` (previous: `a8641f2d-34a5-4762-8f8f-0bfdb60b4e31`). Verified live with a throwaway release, deleted afterwards. The gate went from "no test run" to "failing" to "passed" as runs were pushed.

- **`GET/POST /api/automation/bugs/export`** (2026-09-29, `app/api/automation/bugs/export/route.ts`; deployed `00db2094`): "Export to catalyst" from the aktrade dashboard, like the Bug Library's "Copy to project…".
  - **GET** `?house=&platform=` returns the house's project, its versions and the severities.
  - **POST** files one bug in the house's project with source `automation`, status open and the chosen release. That release must already exist, except the project's current version, which is created on first use.
  - **Dedup:** with `key`, a bug already exported under that key in the project is returned (`status:"exists"`) instead of a duplicate. `force` files a new one with a suffixed key. Keys are the test node id (the same key the `failures` route uses) or `finding:<run>:<n>`.
  - **Screenshot:** an optional PNG/JPEG, 8 MB max, becomes an attachment with `uploaded_by` null.
  - Uses the shared secret and the service role; no migration needed.
- **Frontend/backend `area` (2026-10-01, migration 0041):** `failures` takes `area` per failure and `bugs/export` takes `area` (GET also returns `areas`), both `frontend`/`backend`. Without it, the area comes from the test path (`lib/bug-area.ts::areaFromTestKey`: `akdapiautomation/` = backend, `tests/` = frontend), else it is left for QA. Only new bugs get it: `failures` never changes an existing bug's area. The new bug goes to that area's project developer (`trg_bugs_default_assignee`). A recurring bug's Bug Library entry gets its area when the entry has none.
- `GET /api/automation/all-bugs?platform=android` (2026-09-24, deployed `b855824a-decd-4b1e-8b6b-307f49371843`; previous `1f0f6ad2-6b84-48e1-844b-6b2d14d5f7dc`): read-only, shared secret. It returns every bug of every project on the platform, including projects with no house, with `base_page_id` and project info. The aktrade runner turns them into one shared test suite. Verified live: 78 Android bugs, none from iOS.

### Automation routed by platform: Android → Windows runner, iOS → Mac runner (2026-09-21)

Migration `0027_automation_runners_and_jobs.sql`: `automation_runners` (name, platform, os, `last_seen_at`; a check
constraint enforces Android⇒Windows and iOS⇒macOS) and `test_jobs` (project, platform, bug, status
`queued|claimed|generated|failed|cancelled`, runner, note, `generated_tests` jsonb; a partial unique index allows only one
active job per bug). `claim_test_job(platform, runner)` is an atomic SQL function (`for update skip locked`, service role only) so a
job is never handed out twice and a runner only receives its own platform's jobs.
- **Project resolution** (`lib/automation-release.ts::resolveProject`): Android → `projects.house_slug = house`; iOS →
  `house_group = house and platform = 'ios'`. All `/api/automation/*` routes (`bugs`, `version`, `runs`, `failures`,
  `release-notes`, `release-complete`) accept `platform` (default `android`, so the existing Windows setup is unchanged);
  automation-created Bug Library entries take the platform of the project they came from.
- **Add app (2026-09-28)**, `/api/automation/projects`:
  - `GET ?unmapped=1&platform=` lists the projects with no app linked.
  - `POST {house, name, platform, version?, project_id?}` gives a house added by name in aktrade's Development Portal its project. If the house is already mapped, it returns `existing`. Otherwise it links `project_id` (or a same-named project with no house) and returns `linked`, with a 409 if that project already has another house. Failing both, it inserts a new project and returns `created`.
  - The house goes in `house_slug` on Android and `house_group` on iOS; the version is filled in only if it was empty.
  - This replaces hand-written mapping migrations (0021, 0028-0030) for new apps.
  - **iOS bundle id (2026-11-03, migration 0069):**
    - **Sending it:** `POST` also takes `bundle_id` (iOS) and stores it in `projects.ios_bundle_id`, which is unique and format-checked. An already-mapped iOS project with no bundle id gets it filled.
    - **Where it comes from:** the aktrade Mac runner reads it from the iPhone (`scripts/ios_apps.py --save`, or Add app).
    - **Reading it back:** `GET` returns `bundle_id` on iOS projects, so the folder sync writes it into `project.json`.
    - **Editing it:** project Settings has an "iOS bundle id" card (`updateIosBundleId`).
    - **Nothing reads it in the cloud yet:** App Store Connect checks are a separate, later plan.
- **Runner routes**: `POST runners` (register + heartbeat; rejects a wrong platform/OS pair with 422), `POST jobs/claim`
  (`{runner, platform}`; 403 if the platform differs from the runner's registration), `POST jobs/[id]` (only the claiming runner can
  finish a claimed job, once). Auth is still the single shared `AUTOMATION_INGEST_SECRET` (decided; per-platform secrets are a
  possible later hardening — until then platform separation is enforced by these checks, not by separate credentials).
- **UI**: `/automation` (`components/AutomationBoard.tsx`, sidebar link "Automation") — two lanes with runner online/offline (heartbeat
  < 2 min), queue counts, job history, Cancel for queued jobs, and "Queue all open bugs" per project (each lane offers only that
  platform's projects). Bug drawer: "Send to automation" (manager+) with a status badge; jobs are created by the user, never
  automatically (decided). iOS projects now also show the Automation version gate card (each has its own `current_version`).
- Jobs are created with the user's own session under RLS (`is_qa_or_admin()` and `platform` must equal the project's platform);
  runner writes use the service role.
- Verified live with curl and in the browser against throwaway data (all removed): wrong OS/platform pairs rejected, claims never
  cross platforms, no double claims/completions, iOS runs/failures land in the iOS project and stamp the iOS Bug Library list.

### Automation features (from the deployment log)

- **Project automation folders** (deployed `553a2e5b-a7f5-4518-bcd6-187aabecf951`, migration `0032_project_automation.sql`): each project that has a house is linked to its own folder on the runner, `projects/<platform>/<house>/` in the aktrade repo. `project_automation` (project_id, runner_name, folder, tests_total/approved/pending, last_run_at, last_synced_at) is written only by the runner via `POST /api/automation/folders`; `GET /api/automation/projects` lists the 23 projects with an app (used to build the folders). New per-project **Automation** tab (`ProjectTabs.tsx`, `app/(app)/projects/[projectId]/automation/page.tsx`, `components/ProjectAutomation.tsx`): linked folder + stats, runner online state, this project's jobs and the same actions as the Automation page (whole project / all open bugs / a single bug). A project with no house shows the "no app linked" explanation and no send buttons there (the bug drawer and Automation page still allow sending, per decision). iOS projects show "not reported by a runner yet" until a Mac runner syncs.
- **Send one bug / automate the whole project** (deployed `5da209a1-3bfb-4e05-add2-aaf5e73c5061`, migration `0031_one_active_whole_project_job.sql`): on the Automation page each lane has a project picker with three actions: **Automate whole project** (a `source_coverage` job with no bug: the runner writes as many read-only tests as it can for the whole app from its source; one active per project, enforced by a partial unique index), **Queue all open bugs (N)**, and **Send a single bug…** (pick from the project's open bugs; bugs already in automation are disabled). The bug drawer's per-bug "Send to automation" remains. Whole-project jobs show a "Whole project" badge. Runner side: the job file is `generation_jobs/<house>/00_source_coverage.md` (carries `job_id`, never overwritten by the local source-job writer), and "Report generated" attaches every generated test for the house that is not `test_bug_*`.
- 2026-09-21: two more houses (migration `0030_map_eclear_and_tradin.sql`): `nxgeclear` (Eclear NxG Tick v0.50.607 -> the older of two identical empty `Eclear` projects; the other was deleted) and `tradin` (Tradin One v1.0.5 -> a **new** project, 'Tradin One', because no existing project matched; move its bugs/rename if it actually belongs to an existing project). The duplicate Eclear project (empty, unmapped) was deleted at the user's request. 15 houses now; 5 Android projects still have no house and no installed app: ABBASI, FDM, Habib Metro (HMFS), Rafi securities, SCS Trade (an empty duplicate of the mapped `nxgscs` project).
- 2026-09-21: four more houses mapped (migration `0029_map_four_more_houses.sql`): `abaali` (ABA ALI HABIB SECURITIES, v1.0.3), `nxgahcml` (Al Habib Capital Market, v1.0.8), `nxgahletrade` (AHL, v1.0.7), `nxgyh` (Yaqoob Habib, v1.0.6). 13 houses now; 7 Android projects still have no house (ABBASI, Eclear x2, FDM, HMFS, Rafi securities, SCS Trade duplicate).
- **No-app warning** (deployed as `e0a3162a-ff10-4dd1-a752-6ea4b398fa13`): sending is allowed for every project (decided), but the bug drawer shows an amber notice when the project has no house, the Automation page shows a lane banner, a per-job "⚠ no app linked" line and a "— no app linked" suffix/notice in the queue-all selector, and the runner's dashboard flags such jobs (Queue page, fetch notice, `_unmapped` job folder). The drawer shows "Checking…" until the project/job lookup returns, so it never flashes "No platform set".
- 2026-09-21: the **Tejoree** project is mapped as the 9th house (`house_slug`/`house_group` = `nxgac`, Android, `current_version` 1.0.2; migration `0028_map_tejoree_house.sql`). It has no iOS sibling project yet.
- 2026-09-21 (later): version `159e42ef-6fa3-4331-9f9d-e98143fa991a` adds `GET /api/automation/jobs` (read-only platform queue listing for the runner's dashboard). **Decided (user): every project may use "Send to automation", including projects with no house** (`house_slug`/`house_group` unset). Such a job is queued and claimable, but the runner cannot generate tests for it until the project is mapped to an app (e.g. Tejoree was mapped as house `nxgac` for this reason); the runner's Queue page flags it "no house set". Do not add a restriction without asking.
