# Design: Task Activity

Status: DRAFT, follows `requirements.md` (R-numbers refer to it).

## 1. Overview

```
Task page header: [Task | Aktivitas]  ->  ActivityView (src/components/task/activity/*)
                                              |  GET /api/task/activity?from&to&repos&refresh
                                      ActivityService (server/task/activity/service.ts)
                                         |                    |
                       BitbucketClient (commits, PRs, user)   JiraClient (issue by key)
                                         |
                              in-memory cache (10 min)
Export: browser builds .xlsx from the loaded commits (shared/xlsx.ts, fflate)
```

- Nothing new is written to the Task data files, except the account of "me" (`bitbucket-state.json`) and the aliases (`settings.json`).
- The server returns the scan for **all developers** of the period. The developer, search and merge filters run in the browser (R2.6), which is why changing them never re-reads the APIs.

## 2. Files

```
shared/taskActivity.ts            types, identity matching, developer list, key extraction, filters, local datetime helpers
shared/xlsx.ts                    minimal .xlsx writer (fflate zip + OOXML)
server/task/activity/service.ts   ActivityService: scan, cache, deadline, warnings
server/task/activity/scan.ts      commit and pull request mapping, stop rules
server/task/bitbucket/client.ts   + commits(), pullRequests() with created_on, user() returns uuid
server/task/jira/client.ts        + issue(key)
server/task/store.ts              + bitbucket aliases (settings), `me` in bitbucket-state.json
server/task/router.ts             + GET /activity
src/lib/taskApi.ts                + activity()
src/lib/useActivity.ts            load, cancel, filters in localStorage
src/components/task/activity/     ActivityView, FilterBar, CommitTable, PrTable, RepoTable, TicketTable, ExportButton
tests/helpers/mockBitbucket.ts    + commits endpoint, PR created_on, /user uuid
tests/helpers/mockJira.ts         + GET /issue/{key}
```

## 3. Types (shared/taskActivity.ts)

```ts
interface Person { name: string; email?: string; uuid?: string }
interface ActivityCommit { repo: string; hash: string; date: string /* ISO instant */; message: string; author: Person; isMerge: boolean; url: string; keys: string[] }
interface ActivityPr { repo: string; id: number; title: string; state: 'OPEN'|'MERGED'|'DECLINED'|'SUPERSEDED'; author: Person; createdAt: string; updatedAt: string; sourceBranch: string; destinationBranch: string; url: string; keys: string[] }
interface ActivityTicket { key: string; url?: string; summary?: string; status?: { name: string; category: Category }; assignee?: string; project?: string; lookup: 'ok' | 'not-found' | 'unavailable' | 'no-jira' }
interface ActivityResponse {
  from: string; to: string; generatedAt: string; cached: boolean;
  me: { uuid?: string; displayName?: string; emails: string[]; aliases: string[] };
  commits: ActivityCommit[]; prs: ActivityPr[];
  tickets: Record<string, ActivityTicket>;          // by key, for every key found in commits and PRs
  repos: { slug: string; error?: string; capped?: boolean; scanned: number }[];
  warnings: string[];
}
```

The browser derives everything else (developer list, per-developer tables, counts).

## 4. Identity and developer matching (R3)

- `identityKeys(person)`: the set of lower-case keys `uuid:<uuid>`, `email:<email>`, and (only for aliases) `name:<name>`.
- "Me" keys: my `uuid`, my display name is **not** a key, my emails (connection email plus aliases that look like an email) and alias names (`name:`).
- `isMe(person, me)`: any shared key. Names count only when the same text is in my aliases.
- `developers(commits, prs, me)`: groups people by union of `uuid` and `email` keys (a small union-find). A person with neither (a bare name) is its own entry keyed by `name:`. "Saya" is added on top when `me` matches at least one person, otherwise it is shown with 0 commits.
- `forDeveloper(items, dev)`: items whose `author` shares a key with the developer entry (an entry stores the keys of everyone merged into it).

## 5. Scan (server/task/activity)

### 5.1 Commits (R4)
- URL: `/repositories/{ws}/{repo}/commits?pagelen=100`, then `next`. The page size is only a request: the server may return fewer, and the loop follows `next` anyway.
- Each item: `hash`, `date`, `message`, `author.raw` (`Name <email>`), `author.user` (`display_name`, `uuid`) when the commit email is linked to an account, `parents`, `links.html.href`.
- Person from a commit: `uuid` and `name` from `author.user` when present, else name and email parsed from `author.raw`. The email is parsed from `raw` in both cases when present.
- Stop rule: a counter of consecutive commits older than `from`; reset by any commit inside the period; stop at 50. Commits newer than `to` are skipped but do not count. Hard cap: 3,000 commits scanned per repository (warning on hit).
- Dedupe by hash inside a repository. `isMerge = parents.length > 1`.
- `date` is taken as the instant to display. Whether Bitbucket's `date` is the author or the committer time is not stated in the docs I read: the code keeps one field in one place (`mapCommit`) so it is easy to change after checking a real response.

### 5.2 Pull requests (R5)
- Existing list URL with `sort=-updated_on`, stop at the first PR with `updated_on < from`, at most 10 pages.
- Keep PRs created or updated inside the period (and `created_on <= to`).
- Author: `author.display_name`, `author.uuid`. No email (Bitbucket does not give it), so PRs of a developer are matched by `uuid` or by name alias only. The developer entry carries the `uuid` of the commits' linked account when it has one.

### 5.3 Tickets (R8)
- Keys from commit messages, PR titles and source branches with `JIRA_KEY_IN_TEXT`. Unique, capped at 200 (newest activity first).
- `JiraClient.issue(key)`: `GET /rest/api/3/issue/{key}?fields=summary,status,assignee,project`. 404 gives `not-found`, other failures give `unavailable`, no Jira config gives `no-jira`. Four requests at a time. Cached per key for 10 minutes.
- This is a plain `GET`, so the "only GET" property of the Jira client stays.

### 5.4 Service
- `ActivityService.get({ from, to, repos, refresh })`:
  1. validate dates (`YYYY-MM-DD`, from <= to, at most 92 days) and repository slugs (must be in Settings);
  2. cache key `from|to|sortedRepos`, TTL 10 minutes, `refresh` bypasses;
  3. read repositories one after the other (kind to the API rate limit), commits then PRs, each repository inside try/catch to give `repos[i].error`;
  4. read tickets;
  5. deadline of 90 s: on expiry stop, return what exists and add the warning.
- Time bounds: the browser sends `from` and `to` as instants (`fromIso`, `toIso`: start of the first day and end of the last day in the browser's time zone), so the server never guesses a time zone. The cache key uses those instants.
- Identity: `me.uuid` and `me.displayName` come from `bitbucket-state.json`. When missing, the service calls `GET /user` once and stores them.
- The response never includes a token. Remote strings are length-capped when mapped.

### 5.5 Route
`GET /api/task/activity?from=<iso>&to=<iso>&repos=a,b&refresh=1`. Errors use the same JSON shape. No new body parsing.

## 6. Settings changes (R3.2)

- `BitbucketConfig.aliases: string[]` (default `[]`), validated in `validateBitbucketConfig` (at most 10, each 1 to 120 characters, no control characters, unique case-insensitive). Old files get `[]` through the existing settings migration.
- `bitbucket-state.json` gets `me?: { uuid: string; displayName: string }`, written by "Tes koneksi" and by the service.
- `BitbucketClient.user()` returns `{ displayName, uuid }`.
- `BitbucketInfo` (bootstrap) gets `me?: { displayName: string }` so the UI can show who "Saya" is.

## 7. UI (R1, R2, R7, R9, R10)

```
+------------------------------------------------------------------------+
| TASK  [Task | Aktivitas]                       Sync  bell  Pengaturan    |
+------------------------------------------------------------------------+
| Periode [2026-10-01] - [2026-10-07]  [Hari ini|7 hari|30 hari|Bulan ini]|
| Developer [Saya v]  Repo [api, web v]  [x] Sembunyikan merge  [cari]   |
|                                   [Muat ulang]        [Ekspor Excel]   |
+------------------------------------------------------------------------+
| 42 commit | 5 PR | 3 repo | 9 tiket     (peringatan, bila ada)         |
| [Commit] [Pull request] [Repository] [Tiket]                           |
|  table                                                                 |
+------------------------------------------------------------------------+
```

- `useActivity` holds: loading state with per-repository progress (the request is one call, so the progress text is "Membaca N repository…" with the elapsed time), the response, and the filters. The filters are saved in `localStorage` per user.
- Developer, search and merge filtering use `shared/taskActivity.ts` (also used in tests).
- Commit tab columns: Datetime, Repository, Commit (with ticket chips and a short hash link), Developer (shown only for `Semua developer`). The export has only the three columns of R10.
- Tickets tab: key link, summary, status badge (category colour plus text), assignee, counts, last activity.
- Accessibility: tabs follow the ARIA tab pattern, status is text plus colour, the export button explains why it is disabled.

## 8. Excel export (shared/xlsx.ts)

- `buildXlsx({ name, columns: [{ header, width, type: 'datetime'|'text' }], rows })` returns `Uint8Array`.
- Zip parts: `[Content_Types].xml`, `_rels/.rels`, `xl/workbook.xml`, `xl/_rels/workbook.xml.rels`, `xl/styles.xml`, `xl/worksheets/sheet1.xml`. Text is stored as inline strings (`t="inlineStr"`), XML-escaped, with control characters removed. No shared strings, no formulas.
- Styles: 0 default, 1 bold header, 2 datetime `yyyy-mm-dd hh:mm` (custom number format 164).
- Datetime cell value: Excel serial = days since 1899-12-30 of the **local wall-clock time** of the commit (the browser converts the instant to local fields first). So Excel shows the same clock time as the page, in any time zone.
- Sheet extras: `<sheetViews>` with a frozen first row, `<autoFilter>`, `<cols>` widths from the longest value (capped at 80 characters).
- Download with the existing `saveBlob` using the MIME type `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet`.
- Not verified here: opening in Excel or LibreOffice (no such tool in this environment). The unit test checks the XML structure and values. The user should open one file once.

## 9. Security review

| Risk | Control |
|------|---------|
| Write to Jira or Bitbucket | Only `safeGetJson` is used. A test asserts every recorded request is a `GET`. |
| Token leak | Same vault, never returned. Tests assert no token in the activity response. |
| Request amplification | Period cap, commit and PR page caps, 200 ticket keys, concurrency 4, 90 s deadline, 10-minute cache. |
| SSRF through `next` links | `next` is followed only on the configured origin (existing rule). |
| Hostile text | Capped, rendered as text, links only `http(s)`, xlsx strings escaped. |
| Formula injection in Excel | All cells are string or number cells, never `<f>`. |
| Other people's data | Same Bitbucket permissions as the token. The app shows what the token can already read. |

## 10. Alternatives considered

| Topic | Chosen | Alternative | Reason |
|-------|--------|-------------|--------|
| Data | Live read with a 10-minute cache | Store all commits locally via sync | No growth of local files, no new sync rules. Revisit when reports are slow. |
| Developer filter | In the browser | Server filter per developer | One scan serves every developer, and switching is instant. |
| Commit source | Repository commit list, all branches | Commits of linked PRs only (current sync) | The user wants commit dates of the person, not only commits inside PRs. |
| Tickets | From keys in activity, per key `GET` | JQL by assignee, bulk fetch (POST) | Works for any developer, keeps the GET-only rule. |
| Excel | Own minimal writer on `fflate` | New package (`exceljs`, `xlsx`) | No new dependency for one sheet. Cost: our own writer must be right (tests). |
| Time zone | Browser sends instants, writes local clock time | Server time zone setting | The user reads the report in their own time zone. |

## 11. Risks

- Bitbucket commit paging and speed on busy repositories. Mitigation: caps, stop rule, warnings, cache.
- Commits whose email is not linked to an account have no `uuid`. Mitigation: aliases, and the developer list shows what was found.
- Author or committer time (see 5.1). Mitigation: one function to change.
- Live APIs are not tested here (only mocks). Same note as the sync in `docs/BLOCKERS.md`.
- Our `.xlsx` is not opened in Excel here (see 8).
