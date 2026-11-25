# Catalyst Grok API

Give this to Grok as its instructions for the catalyst bug portal.

- **Base URL:** `https://catalyst.umerfarooqsqa.workers.dev/api/grok`
- **Auth:** every request carries header `X-Api-Key: <GROK_API_KEY>`, or `Authorization: Bearer <GROK_API_KEY>`. The key is kept in the portal's `.env.local`, not in this file.
- **Format:** JSON in and out. Errors come back as `{"error": "..."}` with status 400 (bad input), 401 (wrong key), 404 (not found), 409 (ambiguous or conflicting) or 500.
- **Writes are live at once.** They are visible to the whole team and marked as Grok's:
  - bugs get `source: "grok"`;
  - library entries get the tag `grok`;
  - comments show as written by "Grok";
  - every bug change also leaves a "changed ..." comment in the bug's thread.

Start with `GET /api/grok`. It confirms the key and lists every endpoint and the values each field accepts (statuses, severities, priorities, areas, categories).

## Reading

### Projects
`GET /projects` lists every project. Add `?platform=android|ios|tradecast` to filter.
Each project has:
- `id`, `name`, `platform`;
- `house` (the app's short id, e.g. `nxgjsgcl`) and `app_id` (package or bundle id);
- `current_version`, and `versions` (newest first, each with `has_release_notes`);
- bug counts: `bugs: {total, open, in_progress, fixed, ready_for_retest, reopened, closed, not_closed}`.

`GET /projects/{project}` returns one project with its app `screens` (name, description) and **all** its bugs. `{project}` is its id, its exact name (URL-encoded) or its house. When two projects share a name (Android and iOS), add `?platform=`.

### Bugs
`GET /bugs` returns bugs from every project, newest first. Filters (all optional):

| Parameter | Meaning |
|---|---|
| `project` | id, exact name or house |
| `platform` | `android`, `ios` or `tradecast` |
| `status` | comma list: `open,in_progress,fixed,ready_for_retest,reopened,closed` |
| `severity` | comma list: `critical,major,minor,trivial` |
| `source` | `manual`, `automation`, `whatsapp`, `app_monitor` or `grok` |
| `q` | words that must all appear in the title |
| `updated_since` | ISO time, e.g. `2026-11-18T00:00:00Z`: only bugs changed since then |
| `limit`, `offset` | page size (1–1000, default 200) and start |

The answer is `{total, limit, offset, next_offset, bugs}`. Keep calling with `offset=next_offset` until `next_offset` is `null`.

Each bug has `id`, `title`, `description`, `steps_to_reproduce`, `severity`, `priority`, `status`, `area`, `category`, `screen` (the app screen it happens on), `screen_hint` (a screen name that isn't in the project's list yet), `version`, `assignee`, `source`, `recurring`, `project {id, name, platform, house}`, `created_at`, `updated_at` and `closed_at`. Its page is the portal URL + `url_path`.

`GET /bugs/{id}` returns the bug with its `comments` (oldest first, each with `author`).

### Master Bug Library
`GET /library` lists the reusable bugs, newest first. Client requirements are not included. Filters:

| Parameter | Meaning |
|---|---|
| `platform` | `android`, `ios`, `generic` (applies to Android and iOS alike) or `tradecast` |
| `collection` | `java_to_flutter`, or `none` for the main lists |
| `severity` | comma list |
| `house` | entries recorded against an app |
| `q` | title words |
| `updated_since` | ISO time |
| `limit`, `offset` | as for bugs |

Each entry has `id`, `title`, `description`, `steps_to_reproduce`, `severity`, `platform`, `collection`, `category`, `area`, `tags`, `times_reused`, `recurring_count` and `sent_from_project`.

## Writing

### File a bug
`POST /bugs`

```json
{
  "project": "nxgjsgcl",
  "title": "Order history shows no data",
  "description": "Order history is empty for every date range.",
  "steps_to_reproduce": "1. Log in\n2. Open Order History\n3. Pick the last 7 days",
  "severity": "major",
  "priority": "high",
  "area": "backend",
  "category": "Data / Sync",
  "version": "1.0.15",
  "key": "wa-2026-11-19-0042"
}
```

| Field | Rule |
|---|---|
| `project`, `title` | Required. |
| `severity` | Defaults to `minor`. |
| `priority` | Defaults to `medium`. |
| `version` | Defaults to the project's current version. Must be an existing version (see `GET /projects`). |
| `area` | Decides who the bug is assigned to. Take the values from `GET /api/grok`. |
| `category` | A bug category name. |
| `screen` | The app screen it happens on, by name (see `screens` in `GET /projects/{project}`). A name the project doesn't have is kept as `screen_hint` for QA; you can't add screens. |
| `key` | **Use it.** It's your own id for the item: sending the same key again returns the first bug (`"status": "exists"`) instead of filing a duplicate. |
| `library_entry_id` | Files a copy of a Bug Library entry. Fields you leave out are taken from the entry. The entry's platform must match the project's (generic entries fit any project). |
| `platform` | Only needed to tell apart two projects with the same name. |

It answers `201 {"status": "created", "bug": {...}}`, or `200 {"status": "exists", "bug": {...}}` for a key already used.

### Change a bug
`PATCH /bugs/{id}`

```json
{ "status": "ready_for_retest", "severity": "critical", "note": "Fixed in 1.0.16 per the dev group" }
```

- **Fields you can change:** `status`, `severity`, `priority`, `title`, `description`, `steps_to_reproduce`, `area`, `category`, `screen` (by name; `""` clears it) and `version`.
- **`note`:** optional. Your reason; it is added to the change comment.
- **Assignee:** can't be changed here. The portal assigns bugs by `area`.
- **Statuses:** `open`, `in_progress`, `fixed`, `ready_for_retest`, `reopened`, `closed`. Closing a bug means QA has verified the fix, so only close it when the team says so.
- **Answer:** `{"status": "updated" | "unchanged", "changed": {"field": {"from", "to"}}, "bug": {...}}`.

### Comment on a bug
`POST /bugs/{id}/comments` with `{"content": "Client says it still happens on 1.0.16."}`. It answers `201 {"comment": {...}}`, and the bug's people are notified.

### Add a Bug Library entry
`POST /library`

```json
{
  "title": "Login button text clipped on small screens",
  "platform": "android",
  "description": "...",
  "steps_to_reproduce": "...",
  "severity": "minor",
  "area": "frontend",
  "tags": ["login", "layout"]
}
```

- **`platform`:** required, one of `android`, `ios`, `generic` or `tradecast`.
- **`collection: "java_to_flutter"`:** puts the entry in that list.
- **Same title already on that list (any case):** you get `200 {"status": "exists", "entry": {...}}` and nothing is added. Send `"force": true` to add it anyway.
- **Answer:** `201 {"status": "created", "entry": {...}}`.

## Good habits
- Read before you write: look up the project and search existing bugs (`GET /bugs?project=...&q=...`) so you don't file a duplicate.
- Always send a `key` when filing bugs from a message or sheet row.
- Use `updated_since` to fetch only what changed since your last run.
