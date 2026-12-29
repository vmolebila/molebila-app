# Requirements: Task Activity (developer 360 and commit report)

Status: DRAFT, awaiting approval. `design.md` and `tasks.md` are written alongside and need approval before code starts.
Builds on the Task menu (`.kiro/specs/task/`): same Jira and Bitbucket connection, same token storage, same read-only rule.

## Decisions (from the user)

| # | Question | Decision |
|---|----------|----------|
| 1 | Who | The filter is for the user themself by default. Filtering for other developers must stay possible. |
| 2 | What counts as activity | The date of a **commit**. |
| 3 | View | A 360 view of one developer: pull requests, commits, repositories, and tickets with their status. |
| 4 | Export | Excel, one table with the columns `Datetime`, `Repository`, `Commit`. |

## Assumptions (not answered yet, taken from my earlier proposal)

1. Time zone: the browser's time zone, for both the filter dates and the exported `Datetime`.
2. Repositories: the ones chosen in Settings → Bitbucket. The filter can narrow them.
3. The `Commit` column holds the first line of the commit message. No hash and no ticket column in the export.
4. Merge commits are hidden by default (a switch shows them). They are mostly noise in a daily report.
5. Tickets come from the keys found in the developer's commits and pull requests (R8). Tickets that are only assigned to the developer, without any commit or PR in the period, are not listed.
6. The data is read live from Jira and Bitbucket when the page is opened or reloaded, and cached for 10 minutes. It is not stored as tasks.
7. Maximum period: 92 days.
8. Still read-only and `GET` only (R11).

## Scope

- In scope: an "Aktivitas" view in the Task page, identity of "me" and aliases, commit scan across all branches, pull request list, repository summary, ticket lookup with status, filters, `.xlsx` export, tests, docs.
- Out of scope: Jira worklogs, comments and status history, review and approval activity, reviewer filtering, other Git providers, scheduled or e-mailed reports, saved report presets, extra Excel sheets, CSV export of activity, writing to Jira or Bitbucket.

## R1 Entry `[all]`

1. The Task header gets a switch `Task | Aktivitas`. `Aktivitas` shows the activity view instead of the task views. The sidebar and the task toolbar are hidden there.
2. The choice of view and the filters are remembered per user in `localStorage` (not the commit data).
3. The view needs Bitbucket details (workspace, repositories, email, token). Sync does not have to be switched on. Without them the view says what is missing and links to Settings.
4. UI text is Indonesian.

## R2 Filters `[all]`

1. **Period**: the same *Periode* panel as the Task page (`PeriodPanel`, `shared/taskPeriod.ts`, requirement R16 of the Task spec): one date, a range, or a quick choice (Hari ini, 7 and 30 hari, Periode ini / lalu / depan, Bulan ini / lalu), applied with **Terapkan**. A period starts on the *start day* set in Settings → Umum (for example the 14th, giving 14 Oct to 13 Nov). Default: the last 7 days including today. A longer period than 92 days is refused with a message.
2. **Developer**: default `Saya`. The list holds `Saya`, every author found in the scanned commits and pull requests of the period, and `Semua developer`. More than one developer cannot be picked at once.
3. **Repositories**: multi-select from the repositories chosen in Settings. Default: all of them.
4. **Merge commits**: hidden by default.
5. **Search**: case-insensitive text over commit message, repository, and ticket key. It narrows what is shown and what is exported. It does not re-read the APIs.
6. Changing the developer, the search, or the merge switch never re-reads the APIs. Changing the period or the repositories does (unless the data is cached, R9.3).

## R3 Identity `[all]`

1. "Saya" is the Bitbucket account of the stored token: `uuid` and display name from `GET /user`. They are saved when "Tes koneksi" runs and, if missing, on the first activity load. They are not secret.
2. Settings → Bitbucket gets a list **"Email atau nama di commit saya"** (aliases): up to 10 entries of at most 120 characters each. The Atlassian email of the connection is always included.
3. A commit or pull request belongs to a developer when its author matches by `uuid`, or by email, or by an alias or name equal to the developer's name or email (case-insensitive, trimmed). A name alone matches only when it was added as an alias (people share names).
4. The developer list merges authors that match the same identity (same `uuid`, or same email) into one entry. Each entry shows name, email when known, and the number of commits in the period.

## R4 Commits `[all]`

1. For each selected repository the server reads `GET /repositories/{workspace}/{repo}/commits` (all branches, newest first, following `next`). It keeps commits whose date is inside the period.
2. Reading stops when 50 commits in a row are older than `from` (commit dates are not strictly in order, for example after a rebase), or after 3,000 commits scanned for one repository. Hitting the 3,000 limit adds a warning "Riwayat dibatasi" for that repository.
3. A commit appears once, even if it is on several branches (dedupe by hash within a repository).
4. A commit has: `hash`, `date` (instant), `message` (first line, at most 300 characters), full message length not kept, `repo`, `author {name, email?, uuid?}`, `isMerge` (more than one parent), `url`.
5. The datetime shown and exported is the commit's `date` in the browser's time zone. The 24-hour clock is used.
6. Ticket keys (R8.1) are read from the whole commit message.

## R5 Pull requests `[all]`

1. For each selected repository the server reads pull requests (all states) newest update first, stops at the first one updated before `from`, at most 10 pages of 50 per repository.
2. Shown for the chosen developer (authored by them, R3.3): repository, `#id`, title, state, created, last updated, source and destination branch, link, ticket keys.
3. A pull request is in the period when it was created or last updated inside it.

## R6 Repositories `[all]`

1. A table of the selected repositories that have activity for the chosen developer: number of commits, number of pull requests, last commit datetime, link to Bitbucket.
2. A repository without activity is not listed. A repository that could not be read is listed with its error (R12).

## R7 360 summary `[all]`

1. The header of the view shows counts for the current filter: commits, pull requests, repositories, tickets.
2. Four tabs: **Commit** (default), **Pull request**, **Repository**, **Tiket**. Every table sorts by its date column, newest first by default, and can flip.

## R8 Tickets `[all]`

1. Keys are found with `[A-Z][A-Z0-9_]+-\d+` (case-insensitive, shown in upper case) in the developer's commit messages, pull request titles, and pull request source branch names.
2. When Jira is set up (URL, email, token) the server reads each key with `GET /rest/api/3/issue/{key}` (fields: summary, status, assignee, project). At most 200 keys, 4 at a time. A key Jira does not know is shown as "Tidak ditemukan di Jira". Without Jira the keys are shown without details.
3. A ticket row shows: key (link), summary, status name with its category, assignee, project, number of commits and pull requests in the period, last activity datetime.
4. Ticket details are cached for 10 minutes per key.
5. When a period is applied the **Tiket** tab shows *all* tickets with activity in it (every key found in the developer's commits and pull requests), and a ticket that is also a task in the Task menu has an "Buka task" link.

## R9 Loading and cache `[all]`

1. The view loads when it is opened and when a filter that changes the scan (period, repositories) changes. A "Muat ulang" button forces a fresh read.
2. While loading it shows progress per repository ("api: commit… PR…") and can be cancelled by leaving the view.
3. The server keeps the scan result of (period, repositories) in memory for 10 minutes. A different developer on the same scan is answered from it. A restart empties it.
4. The whole request has a limit of 90 seconds. If it is reached, what was read so far is returned with the warning "Waktu habis, hasil belum lengkap".

## R10 Excel export `[all]`

1. A button **Ekspor Excel** exports the commits that are currently shown (developer, period, repositories, merge switch and search applied).
2. The file is a real `.xlsx` with one sheet named `Aktivitas`:

   | Datetime | Repository | Commit |
   |----------|------------|--------|
   | 2026-10-01 09:15 | api | [CIS-1177] - implement something |

   - Header row first, bold, frozen, with an autofilter.
   - `Datetime` is a real Excel date and time formatted `yyyy-mm-dd hh:mm`, in the browser's time zone.
   - `Repository` is the repository slug.
   - `Commit` is the first line of the commit message.
   - Rows are sorted by `Datetime`, oldest first.
   - Column widths fit the content (limited to a sensible maximum).
3. File name: `aktivitas-<developer>-<from>_<to>.xlsx` (developer name reduced to letters, digits and `-`).
4. The file is built in the browser from the data already loaded. No server file is written.
5. All text is stored as plain text cells. A commit message that starts with `=`, `+`, `-` or `@` is never evaluated as a formula.
6. The button is disabled with a hint when there is nothing to export.

## R11 Safety `[all]`

1. Only `GET` requests are sent, to the configured hosts of the Task integrations (same allow-list, timeouts, size caps and same-origin redirects as the sync).
2. Tokens are read on the server for each call and are never returned or logged.
3. Remote text (commit messages, titles, summaries) is shown as text, never as HTML. Links are only shown for `http` and `https` addresses.
4. Limits: period 92 days, 3,000 commits and 10 pull request pages per repository, 200 ticket keys, 90 seconds per request.

## R12 Errors `[all]`

1. A repository that fails (404, 403, 429, timeout) is reported next to its name and does not hide the others. When every repository fails, the view shows the error.
2. A failing ticket lookup does not hide commits. The ticket tab shows the keys with "Detail tidak dapat dibaca".
3. Error texts follow the sync texts (for example "Autentikasi Bitbucket gagal…").

## R13 Quality `[all]`

1. `npm run typecheck`, `npm test` and `npm run test:e2e` stay green (the 2 known failures in `e2e/landing.spec.ts` are not part of this work).
2. Unit tests: identity matching, developer merge, key extraction, filters, the `.xlsx` writer (zip content, date serials, string escaping, frozen header, no formula cells), commit scan stop rules, dedupe, caps.
3. API tests against the local mock Bitbucket and Jira (commit listing with pages and `next`, authors with and without a linked account, merge commits, pull requests with created and updated dates, issue lookup, 404 key, one failing repository, cache, GET only, no token in any response).
4. E2E: open the view, change developer and period, see the four tabs, export and read the downloaded `.xlsx`.
5. README, `docs/ASSUMPTIONS.md`, `docs/BLOCKERS.md` and `memory-bank/` are updated.

## To confirm

- Is the first line of the commit message the right text for the `Commit` column, or do you want the full message?
- Is the commit time zone of the browser (for example Asia/Jakarta) correct for the report?
- Should the export also be possible for all developers at once (it is, with `Semua developer`), and should it then get a `Developer` column? Today the export has exactly the three columns you listed.
