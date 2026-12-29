# Requirements: Task menu (to-do, kanban, Jira and Bitbucket tracker)

Status: APPROVED by the user and IMPLEMENTED (all four phases). Deviations are listed in `tasks.md` and in `docs/ASSUMPTIONS.md`.

## Decisions (from the user)

| # | Question | Decision |
|---|----------|----------|
| 1 | Purpose | Personal to-do with project/kanban board, and a tracker for dev work (Jira, Bitbucket). |
| 2 | Users | One user per account. A Settings screen configures the integrations. |
| 3 | Fields | Title, description, status, priority, due date, labels, assignee, subtasks, checklist, comments. |
| 4 | Status | Fixed defaults (To Do / Doing / Done) plus custom statuses. Jira tasks use Jira statuses as they are. |
| 5 | Grouping | Project, folder, list. |
| 6 | Views | List, kanban with drag and drop, calendar. Filter, sort, search, group-by. |
| 7 | Look | Same style as existing menus (Orbitron, landing card). Jira is the reference for task cards. |
| 8 | Notifications | In-app only (bell icon). No email. |
| 9 | Jira | Jira Cloud. One-way sync (Jira to Task). Assignee comes from Jira. |
| 10 | Bitbucket | Bitbucket Cloud. One-way, read-only links to pull requests and branches. |
| 11 | Export | CSV. |
| 12 | Credentials | **Changed after phase 3, on the user's request:** tokens are typed in Task's own Settings and stored encrypted for the Task dashboard only (no Secret Manager). Before: Secret Manager references. |
| 13 | Phases | 1: local tasks. 2: calendar and Jira. 3: Bitbucket. |
| 14 | Defaults | All proposed defaults accepted (listed in the sections below). |

## Scope

- In scope: Task menu and page, local task CRUD, lists, statuses, list and kanban views, filter/sort/search/group-by, bell and reminders, CSV export, Settings, Jira one-way sync, calendar, Bitbucket read-only links, tests, docs.
- Out of scope: writing back to Jira or Bitbucket (status transitions, comments, creating issues or PRs), email or browser push notifications, recurring tasks, change history, CSV import, links to Test API / Code Review / Lite DBA, per-user sharing of tasks, real-time collaboration.
- Phase marker: each requirement shows `[P1]`, `[P2]` or `[P3]`.

## R1 Menu and page `[P1]`

1. `src/menus.ts` gets a new entry: id `task`, title `Task`, route `/task`, Indonesian description, 24x24 stroke icon, lazy page `src/pages/Task.tsx`. The landing card and the route come from this single entry. No other routing code changes.
2. The page keeps the app look: dark background, Orbitron for headings, neon accent, same card style. Task cards follow the Jira layout (key or short id, title, priority icon, labels, assignee avatar, due date).
3. UI text is Indonesian, like the existing menu descriptions.

## R2 Storage `[P1]`

1. Persistence is plain JSON files under `data/task/` (per user under the user's work dir in multi-user mode). No database.
2. Writes are atomic (`server/storage/atomic.ts`) and serialized per file (`server/storage/lock.ts`). Files are created with mode 0600 and folders with mode 0700.
3. Every file has a `schemaVersion`. A newer unknown version is rejected with a clear error and never overwritten.
4. A corrupt file is not overwritten silently. The API returns a clear error naming the file, and a copy is kept as `*.corrupt.bak`.
5. Tokens, passwords and secret values are never written to task files, logs or API responses. Tokens are kept encrypted in a separate file and are never returned by the API (R10.3).
6. Both server modes work: `server/app.ts` (single-user) and `server/multiUser.ts` through `server/userScope.ts`. All `/api/task/*` routes are local-only, like the other routes.

## R3 Task data model `[P1]`

1. A task has: `id`, `title` (required, 1 to 300 chars), `description` (plain text, up to 20,000 chars), `statusId`, `priority`, `dueDate` (date, optional), `labels` (list of strings), `assignee` (read-only, from Jira), `subtasks`, `checklist`, `comments`, `listId`, `rank`, `createdAt`, `updatedAt`, `archived`.
2. Local priorities: Lowest, Low, Medium, High, Highest (default Medium). Jira tasks show the Jira priority name as it is.
3. **Subtasks** are tasks linked to a parent task, one level deep. A local subtask is a full local task. Jira subtasks are read-only entries from the Jira `subtasks` field.
4. **Checklist** items are `{ id, text, done }`, local only, up to 200 items per task. The task card shows `done/total`.
5. **Comments** are `{ id, body, createdAt, source }` where `source` is `local` or `jira`. Local comments can be added, edited and deleted. Jira comments are read-only.
6. **Labels**: local tasks have free labels. Jira tasks show Jira labels (read-only) plus local labels (editable). Both appear in filters.
7. Input is validated on the server: types, lengths, ids matching `ID_RE`, dates as `YYYY-MM-DD`, and unknown fields are ignored.

## R4 Project, folder, list `[P1]`

1. Hierarchy: Project, then Folder (optional), then List. A task belongs to exactly one list. A default project "Pribadi" with a default list "Inbox" always exists and cannot be deleted.
2. Create, rename, reorder and delete work for projects, folders and lists. Deleting a non-empty group asks for confirmation and moves its tasks to Inbox. It never deletes tasks silently.
3. The sidebar shows the tree with task counts (open tasks only).
4. Jira tasks land in the Inbox list by default. The user can move them to any local list (R7.6). This grouping is local and independent from the Jira project.

## R5 Status `[P1]`

1. A status is `{ id, name, category, source, color? }`. `category` is `todo`, `doing` or `done`. `source` is `local` or `jira`.
2. Defaults: To Do (`todo`), Doing (`doing`), Done (`done`). They can be renamed and recolored. They cannot be deleted while any task uses them.
3. Custom local statuses: create, rename, reorder, recolor, delete. The category is mandatory. Deleting a status in use requires choosing a replacement status.
4. Statuses are global (not per project).
5. Jira statuses are stored as `source: jira` with their Jira category mapped as `new` to `todo`, `indeterminate` to `doing`, `done` to `done`. They are used as they are and cannot be edited or deleted in Task. There is no mapping table.
6. "Done or not" everywhere (overdue checks, counts, filters, reminders, CSV) uses `category`, never the status name.

## R6 Views `[P1]` (calendar `[P2]`)

1. **List view**: grouped table of tasks with columns key, title, status, priority, assignee, due date, labels.
2. **Kanban view**: columns depend on the board scope selector:
   - Local scope: local statuses, in their order.
   - One Jira project: that project's Jira statuses, ordered by category then Jira order.
   - All: three columns by category (To Do, Doing, Done).
3. **Drag and drop (kanban)**: a local task can be dragged between columns and sets its status. In the "All" scope, dropping a local task in a category column sets the first status of that category. A Jira card cannot be dragged to another column (R8.4). It can be reordered inside its column and moved to a local list (R7.6). Drag works with keyboard too (focus card, move with arrow keys, confirm with Enter).
4. **Calendar view `[P2]`**: month view. Tasks appear on their due date. Dragging a local task to another day changes its due date. Jira tasks show on the calendar but cannot be dragged. Tasks without a due date are listed in a side panel.
5. Filter, sort, search and group-by are available in list and kanban (calendar: filter and search only), see R7.
6. The chosen view, scope and filters are remembered in `localStorage` per user.

## R7 Filter, sort, search, group-by `[P1]`

1. **Search**: case-insensitive substring over title, description, key, labels. Debounced (200 ms).
2. **Filter**: status or category, priority, assignee (names taken from Jira data), label, project/folder/list, source (local, Jira), due (overdue, today, this week, none), archived (hidden by default). Filters combine with AND, values inside one filter with OR.
3. **Sort**: due date, priority, created, updated, title, manual rank. Ascending and descending. Ties break by `rank`, then `createdAt`.
4. **Group-by** (list view): none, status, priority, assignee, list, label, due date bucket.
5. Filtering, sorting and grouping run in the browser over the loaded task set. Up to 5,000 tasks stay responsive (typing in search updates the view in under 200 ms on a normal laptop). Long lists are windowed when above 300 rows.
6. A task (local or Jira) can be moved to another list by drag onto a sidebar list or by a "Pindahkan" menu.
7. Empty states say what to do next (for example "Belum ada task. Tekan N untuk membuat task.").
8. Keyboard: `N` new task, `/` focus search, `Esc` close dialog.

## R8 Local and Jira task behavior `[P1]` (Jira `[P2]`)

1. Every task is either local (no `jira` link) or Jira-linked (`jira.key` present). Local tasks are fully editable.
2. A Jira-linked task keeps a snapshot of: key, summary (title), description text, status, priority, assignee `{ accountId, displayName, avatarUrl }`, due date, labels, subtasks, project key and name, issue URL, `lastSyncedAt`.
3. Read-only for Jira tasks: title, description, status, priority, assignee, due date, Jira labels, Jira subtasks, Jira comments. The UI shows them as read-only with a link "Buka di Jira".
4. Editable for Jira tasks: local labels, checklist, local subtasks, local comments, local note, list, rank, archived.
5. Jira descriptions and comments (Atlassian Document Format) are converted to plain text. Unsupported nodes are shown as their text or a placeholder. No HTML from Jira is ever rendered as HTML.
6. Task detail shows a Jira badge, the sync time, and a "stale" marker when the task has not been synced for more than twice the sync interval.

## R9 Notifications and reminders `[P1]` (sync events `[P2]`, PR events `[P3]`)

1. A bell icon with an unread count appears on the Task page header and on the landing page next to the account menu. Clicking opens a panel with the latest 100 notifications, newest first. Items can be marked read (one or all) and cleared.
2. Reminder kinds: `due-soon` (task due within the configured window, default 1 day), `overdue` (due date passed, category not `done`), `jira-assigned` (new issue assigned), `jira-status` (status changed on sync), `pr-new`, `pr-merged` (phase 3).
3. Each kind can be switched on or off in Settings. The due-soon window is configurable (0 to 14 days).
4. The app checks reminders when the Task page or landing page is open: on load and every 60 seconds. There is no background process and no email. Browser notifications are not used.
5. Notifications are de-duplicated by key `kind + taskId + relevantValue` (for example the due date), so reloading never repeats a notification. Changing the due date creates a new one.
6. Done or archived tasks never produce `due-soon` or `overdue` notifications.
7. Notifications are stored in `notifications.json`, capped at 200 entries (oldest removed first).

## R10 Settings `[P1]` (Jira `[P2]`, Bitbucket `[P3]`)

1. A Settings dialog on the Task page has sections: Umum, Status, Notifikasi, Jira, Bitbucket.
2. **Umum**: default view, default list for new Jira tasks (default Inbox), week start.
3. **Credentials**: the user types the token in Settings (a password field). It is stored encrypted (AES-256-GCM) in `credentials.json` in the Task folder, with a key from `TASK_MASTER_KEY` or a `.master.key` file (0600). The server decrypts it for each outbound call. The token value is never returned by any API or written to any task file. If no token is stored, sync reports "Token Jira belum diisi di Pengaturan" (or the Bitbucket equivalent). Settings show only `hasToken`; a blank token field keeps the stored token, a value replaces it, and removing it needs that sync switched off. A token has no whitespace and is at most 2,048 characters.
4. **Jira**: base URL (`https://<site>.atlassian.net`), account email, token, JQL (default `assignee = currentUser() AND resolution = Unresolved ORDER BY updated DESC`), auto sync on/off, interval (5 to 120 min, default 15). A "Tes koneksi" button calls `GET /rest/api/3/myself` and shows the display name or a clear error.
5. **Bitbucket**: workspace slug, repository slugs to watch (multi-select after "Muat repo"), account email, token. A "Tes koneksi" button calls the Bitbucket user endpoint.
6. Settings can be saved when Jira or Bitbucket is empty. Task works fully without either.
7. Validation on save: URL scheme and host (R12.1), interval range, JQL length up to 2,000 chars, repo slugs against a slug pattern.

## R11 Jira sync, one-way `[P2]`

1. Sync direction is Jira to Task only. The app never sends a write request to Jira. Only `GET` (and the JQL search) is used.
2. Triggers: "Sync sekarang" button, automatic every N minutes while the Task page is open (if enabled), and once when the page opens if the last sync is older than the interval. Concurrent triggers are coalesced into one run.
3. Each run: search issues by the configured JQL (Jira Cloud `/rest/api/3/search/jql`, paginated with `nextPageToken`, requesting only needed fields), upsert tasks by Jira key, load project statuses for the projects found, and store the result in `jira-state.json` (`lastSyncAt`, `lastError`, counts).
4. **Matching**: by issue key. A new issue creates a task in the default list. An existing one updates the Jira snapshot only. Local fields are never touched.
5. **Issues that disappear** from the result (resolved, unassigned, moved, JQL changed): the task is kept, marked `jira.missingSince = <date>`, shown with the badge "Tidak lagi di Jira", and archived. If the issue returns later, the mark is cleared and the archive flag is cleared only if the sync archived it.
6. **Comments** are fetched on demand when the task detail opens (`GET /rest/api/3/issue/{key}/comment`) and cached in the task for the next open.
7. **Errors**: 401/403 give "Autentikasi Jira gagal", 404 and network errors give a readable message, 429 respects `Retry-After` (one retry, then stop with a message). A failed run changes no task data (all-or-nothing apply). The previous data stays visible with the error and time shown.
8. Limits: up to 2,000 issues per run, a 15 s timeout per request, a 5 MB cap per response.
9. The sync result is shown as a short summary (new, updated, archived, errors) and `jira-status` / `jira-assigned` notifications are created for changes.
10. Per-user: in multi-user mode each user has their own settings, tokens and data.

## R12 Outbound request safety `[P2]`

1. The server calls only the configured hosts. Allowed: `https://*.atlassian.net` for Jira, `https://api.bitbucket.org` for Bitbucket, and `http(s)://127.0.0.1` or `localhost` for local tests with a mock server. Anything else is rejected on save and before every call. Redirects are not followed to another host.
2. The `Authorization` header is built server-side, never logged, and never copied into error messages or responses.
3. The URL path segments built from user data (keys, repo slugs) are validated against fixed patterns (`[A-Z][A-Z0-9_]+-\d+`, `[A-Za-z0-9._-]+`) and URL-encoded.
4. Remote data is treated as untrusted: strings are length-capped, URLs shown as links must be `http` or `https`, and avatars are loaded only from `http` or `https` URLs.

## R13 Bitbucket links, read-only `[P3]`

1. For each watched repository, the server reads pull requests (states OPEN, MERGED, DECLINED; sorted by last update; up to 5 pages of 50 on a full run and only recent pages afterwards) and branches (up to 5 pages).
2. A PR or branch links to a task when its title or branch name contains the task's Jira key (case-insensitive match on `[A-Z][A-Z0-9_]+-\d+`).
3. A linked PR shows: title, state, author, reviewers and their approval, source and destination branch, updated time, link. A linked branch shows name, repo, link. The task card shows a small PR badge with state.
4. Commits are shown only for linked PRs (`/pullrequests/{id}/commits`, up to 20 per PR), with short hash, message first line, author, date. Stand-alone commits on a branch without a PR are not read.
5. Links are stored in the task as `bitbucket: { prs, branches }` with `lastSyncedAt`. They are refreshed by the same sync button and the same interval as Jira, and also work without Jira only for tasks that have a key (local tasks have no key and get no links).
6. Notifications: new linked PR (`pr-new`), PR merged (`pr-merged`).
7. The error rules of R11.7 and the limits of R11.8 apply. Bitbucket failures do not fail the Jira part of the sync.
8. No writes to Bitbucket. No PR creation, approval or comment.

## R14 CSV export `[P1]`

1. An "Ekspor CSV" button exports the tasks of the current filter. A choice in the dialog switches to "semua task".
2. Columns: `id`, `key`, `title`, `description`, `source`, `status`, `category`, `priority`, `assignee`, `due_date`, `labels` (joined with `;`), `project`, `folder`, `list`, `subtasks_done`, `subtasks_total`, `checklist_done`, `checklist_total`, `jira_url`, `pr_links` (joined with a space), `created_at`, `updated_at`, `archived`.
3. Format: RFC 4180 (CRLF lines, quotes doubled, fields with comma, quote or newline quoted), UTF-8 with BOM so spreadsheets open it correctly.
4. Spreadsheet formula injection guard: a text field that starts with `=`, `+`, `-`, `@`, tab or CR is prefixed with `'`.
5. Tokens and comments are never exported.
6. File name: `task-YYYYMMDD-HHmm.csv`. The file is created in the browser from the data already loaded. No server file is written.

## R15 Quality and tests `[all phases]`

1. `npm run typecheck`, `npm test` and `npm run test:e2e` stay green. The known failures in `e2e/landing.spec.ts` (expects one menu card, there are now more) are not caused by this work. If the new card breaks more landing assertions, those assertions are updated and recorded in `docs/ASSUMPTIONS.md`.
2. Unit tests (vitest): storage, validation, status rules, filter/sort/group, CSV, ADF conversion, Jira mapping and diff, reminders and de-duplication, Bitbucket key matching.
3. API tests run against a local mock Jira and a local mock Bitbucket server on `127.0.0.1`. No test calls the public internet.
4. E2E (Playwright): create task, kanban drag, filters and search, bell notification, CSV download content, and a Jira sync against the mock server.
5. Test output never contains token values, only names.
6. README and `docs/ASSUMPTIONS.md` document the feature, the data files, the sync rules and the limits. `memory-bank/` is updated.

## R16 Date and period filter `[added after phase 3]`

1. A *Periode* button next to *Filter* opens a panel to pick **one date**, a **range**, or a quick choice (Hari ini, 7 and 30 hari terakhir, Periode ini / lalu / depan, Bulan ini / lalu). The choice is a draft until **Terapkan** is pressed. *Hapus filter periode* and the × on the chip remove it.
2. **Period start day** (Settings → Umum, whole number 1 to 28, default 1). A period runs from that day of a month to the day before it in the next month. Start day 14: 14 Oct to 13 Nov. Start day 1: the calendar month.
3. With a period applied, only tasks with **activity** in it are shown, in list, board and calendar, and in the CSV export. It combines with every other filter (AND). Archived tasks stay hidden unless the archive filter shows them.
4. Activity of a task: created, changed, comment, commit, pull request, due date. The panel lets the user choose which kinds count (default: all but the due date).
5. Each listed task shows why it is there (list: chips under the title; board: a line on the card), for example "Diubah · 16 Des".
6. Dates are local calendar days. Jira tasks use the created and updated dates from Jira, not the time of the sync.
7. The chosen period is remembered per user. A relative choice is saved as such. An invalid range (start after end, more than 366 days) cannot be applied.

## Assumptions to confirm

These are my defaults. Each can be changed before implementation.

1. Jira tasks are read-only for Jira fields (R8.3). Dragging a Jira card to another status column is not possible.
2. Statuses are global, and each needs a category (R5.4).
3. The bell appears on both the Task page and the landing page (R9.1). Reminders only run while one of those pages is open, so a task that becomes overdue overnight shows its notification on the next page load.
4. Automatic sync runs from the browser while the Task page is open, not as a server background job (R11.2).
5. Calendar is month view only, in phase 2 (R6.4).
6. Bitbucket shows commits only for linked PRs. This narrows the earlier idea of "commits that mention the key", because Bitbucket Cloud cannot filter commits by message (R13.4).
7. CSV export is built in the browser (R14.6).
8. Local tasks cannot get Bitbucket links, since links are matched by Jira key (R13.5).
