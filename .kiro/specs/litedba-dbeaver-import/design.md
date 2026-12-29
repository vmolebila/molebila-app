# Design: Lite DBA — JSON storage, projects, DBeaver import

Implements `requirements.md` (approved). Q3 is settled: no DBeaver credentials are read or imported.

## 1. Current state (relevant facts)
- `server/litedba/storage/sqliteStore.ts` (`LiteDbaStore`) uses `node:sqlite` with 5 tables. Its API is **synchronous**. Secrets go through `CredentialVault` (AES-256-GCM, `data/litedba/.master.key`).
- `server/litedba/api/router.ts` is the only consumer. It is mounted at `/api/litedba` behind `localOnly` and `express.json({ limit: '25mb' })` (`server/app.ts`).
- Everything uses project `default`. `listProjects` exists, but there is no project CRUD.
- `NavigatorTree.tsx` renders folders **flat** (no nesting), even though `ConnectionFolder.parentId` exists.
- Reusable helpers: `server/storage/atomic.ts` (`atomicWriteFile`, `toJsonText`), `server/storage/lock.ts` (`KeyedMutex`), `server/storage/ids.ts` (`DOC_ID_RE`), and `fflate` bounded unzip as used in `server/transfer.ts`.

## 2. Storage (R1, R2)

### 2.1 Layout
```
data/litedba/
  .master.key                          (unchanged)
  projects/<projectId>/project.json    project + folders + connections + scripts
  projects/<projectId>/history.json    query history (written per query)
  backups/<projectId>-<ISO>.json       pre-import / pre-delete snapshots
  litedba.sqlite.migrated.bak          after migration (+ -wal/-shm .bak if present)
```
`projectId` must match `DOC_ID_RE`. Paths are built only from validated ids.

### 2.2 File shapes
```ts
// project.json
{ schemaVersion: 1, project: LiteDbaProject, folders: ConnectionFolder[],
  connections: StoredConnection[], scripts: SavedScript[] }
// StoredConnection = DbConnection minus derived has* flags, plus `secretsEnc: string | null`
// history.json
{ schemaVersion: 1, entries: QueryHistoryEntry[] }   // newest first, capped at 500
```
A `schemaVersion` greater than 1 makes the project read-only: loading succeeds, but writes throw `HttpError(409, 'Project file uses a newer schemaVersion …')`.

### 2.3 Shared type additions (`shared/litedba.ts`)
```ts
interface DbeaverSource { kind: 'dbeaver'; projectName: string; importedAt: number }
LiteDbaProject.source?: DbeaverSource
DbConnection.source?: { dbeaverId: string; dbeaverProject: string }
DbConnection.notes?: string[]      // import warnings shown in the UI, e.g. "Select the private key again"
SavedScript.source?: { path: string }   // relative to Scripts/
```
All are optional, so existing payloads stay valid.

### 2.4 `LiteDbaJsonStore` (`server/litedba/storage/jsonStore.ts`)
- **Async** API with the same method names and arguments as `LiteDbaStore`, plus:
  - `createProject`, `renameProject`, `deleteProject`, `getProject`;
  - `snapshotProject(id) → backup path`;
  - `applyProjectChanges(id, mutate)`, used by import.
- In-memory cache: `Map<projectId, ProjectFile>` and `Map<connectionId, projectId>`, loaded synchronously in `init()` at startup.
- Every mutation runs inside `mutex.run(projectFilePath, …)`. It clones the cached file, applies the change, writes it with `atomicWriteFile`, and replaces the cache entry **only after** the write succeeds. A failed write leaves memory and disk unchanged, which gives all-or-nothing per project (R7.3).
- History has its own mutex key and file. Writing history never rewrites `project.json`.
- `deleteFolder` keeps the old SQLite semantics: child folders are removed (cascade), and their connections move to root (`ON DELETE SET NULL`). `deleteConnection` sets `connectionId = null` on that project's scripts.
- `deleteProject('default')` → 400. Other projects are snapshotted to `backups/` first, then the folder is removed with `rm(dir, { recursive: true })` after a `resolveInside` check.
- Vault use is unchanged: `secretsEnc` holds `vault.encrypt(...)`, and the response mapper sets `hasPassword` and the `ssh.has*` flags exactly as `mapConnection` does today.

### 2.5 Migration (`server/litedba/storage/migrateSqlite.ts`)
- Runs in `init()` when `litedba.sqlite` exists **and** `projects/` does not.
- Opens the file with `await import('node:sqlite')` in `readOnly: true` mode, so the module is only loaded when a migration is needed. It reads all 5 tables, maps rows exactly as the current `mapConnection` and list functions do, and keeps `secrets_enc` as is (same master key, so the blobs still decrypt). It builds the project files in memory and writes them all.
- On success, it renames `litedba.sqlite`, `-wal` and `-shm` to `*.migrated.bak`.
- On any error, it removes the partially written `projects/` folder, leaves the SQLite file untouched, and logs `LiteDBA migration failed: <message>` (the message is passed through `redactSecrets`). It starts with an empty default project and sets `store.warning`. `GET /api/litedba/projects` returns `{ projects, warning }`, and the UI shows the warning as a banner.
- `server/litedba/storage/sqliteStore.ts` is deleted. The migration is the only remaining reader of Lite DBA's own SQLite file.

### 2.6 Router changes (`router.ts`)
- Handlers become `async` and are wrapped with the existing `asyncHandler`.
- Project scope:
  - `GET` lists read `req.query.projectId`, and `POST` creates read `body.projectId`.
  - The default is `'default'`. An unknown or invalid id → 404.
  - Routes addressed by connection, folder or script id find the owner through the id index.
- New routes:
  - `POST /projects` `{ name }`
  - `PUT /projects/:id` `{ name }`
  - `DELETE /projects/:id`
  - `POST /import/dbeaver/preview`
  - `POST /import/dbeaver/commit`
- `app.ts`: `new LiteDbaJsonStore(dir)` + `await store.init()` before mounting. Add `app.use('/api/litedba/import', localOnly, express.json({ limit: '36mb' }))` **before** the generic `/api` parser, the same pattern as `/api/data`.

## 3. DBeaver import (R3 to R8, R10)
Module: `server/litedba/import/dbeaver/`. Every file except `apply.ts` is pure: no fs, no network.

### 3.1 Input (`readInput.ts`)
```ts
interface UploadFile { name: string; base64: string }
interface RawProject { name: string; files: Map<string, string> }   // keys relative to the project root
readInput(files: UploadFile[]): { projects: RawProject[]; ignored: string[] }
```
- Limits:
  - the decoded total of all uploads is at most 25 MB → 413;
  - a single `.json` is at most 10 MB.
- A file whose first bytes are `PK\x03\x04` is an archive. It is opened with `unzipSync` and a `filter` callback that:
  - counts entries (at most 10,000) and `originalSize` (at most 100 MB in total, at most 10 MB per JSON or SQL file);
  - returns `false` for every name not on the allow list, so those entries are **never decompressed**.

  The allow list is matched on `/`-normalised names:
  - `(^|/)\.dbeaver/data-sources[^/]*\.json$`
  - `(^|/)\.dbeaver/project-(metadata|settings)\.json$`
  - `(^|/)meta\.xml$`
  - `(^|/)Scripts/.+\.sql$`
- Names containing `..` segments, a leading `/`, a drive letter or a NUL character are dropped and listed in `ignored`. Names are only used as map keys, never as fs paths.
- Project roots are the directories that contain `.dbeaver/`. The root's last path segment is the project name. For a `.dbp`, `meta.xml` `<project name="…">` entries override the names when a project path matches.
- A plain JSON upload must have an object `connections` key. Sibling uploads (`data-sources-*.json`, `project-metadata.json`, `project-settings.json`) join the same `RawProject`, which is named from the upload's base name or `"DBeaver"`.
- Any other content → 400 `Not a DBeaver project file: <name>`.
- `credentials-config.json` never matches the allow list, so it is never read. It is listed in `ignored` with the reason "passwords are not imported".

### 3.2 Parse (`parse.ts`)
`parseProject(raw) → DbeaverProject { name, folders: string[] (paths), connectionTypes, connections: DbeaverConn[], scripts: { path, sql, datasourceId? }[] }`
- Merges all `data-sources*.json` files. On a duplicate connection id, the last file wins and a warning is added.
- `folders` keys are paths (`"A/B"`). A folder with a `parent` is normalised to a full path.
- Script → connection link comes from `project-metadata.json` `resources[<path>]["default-datasource"]` (or the same key in `project-settings.json`). It is optional.
- Malformed JSON → `ImportError` naming the file and the JSON position.

### 3.3 Map (`map.ts`, `jdbcUrl.ts`)
`mapConnection(conn, types) → { input: DbConnectionInput & { source }, warnings: string[] }`. The mapping follows R4 and R5. Details:
- Provider/driver table:

  | DBeaver | Lite DBA |
  |---|---|
  | `postgresql/*` | `postgresql` |
  | `mysql/*` (`mysql8`, `mysql5`, `mariaDB`) | `mysql` |
  | `generic/*sqlite*` | `sqlite` |
  | anything else | `unsupported` + `disabled: true` |
- `jdbcUrl.ts` parses `jdbc:postgresql://h[:p]/db?…`, `jdbc:mysql://` and `jdbc:mariadb://` (same shape), and `jdbc:sqlite:<path>`. Failure → disabled + note.
- Colour: `"r,g,b"` → `#rrggbb`. Invalid → environment default.
- `raw`: deep copy of the DBeaver object with keys matching `/password|credential|secret|passphrase/i` removed recursively.
- `properties`: `configuration["provider-properties"]` and `["user-properties"]` merged, string values only.

### 3.4 Plan (`plan.ts`)
```ts
plan(projects: DbeaverProject[], store: Readonly<StoreView>) → ImportPlan
interface ImportPlan { planHash: string; projects: ProjectPlan[] }
interface ProjectPlan {
  dbeaverName: string; target: { kind: 'new'; name: string } | { kind: 'existing'; id: string; name: string };
  connections: { create: Item[]; update: Item[]; unchanged: Item[]; keptNotInFile: Item[] };
  folders: { create: string[] }; scripts: { create: Item[]; update: Item[]; unchanged: Item[] };
  warnings: string[]; ignored: string[];
}
```
- Project matching follows R8.1. On a name clash, the suffix ` (DBeaver)` is added, and then ` (DBeaver 2)`, ` (DBeaver 3)` and so on.
- Connection matching is by `source.dbeaverId`. "Changed" is computed by comparing a canonical JSON of the mapped fields with the stored fields: name, folder path, driver, originalDriver, envType, colour, flags, host, port, database, username, ssl, ssh metadata, properties, disabled and raw. Secrets are never compared or touched. A username missing from the file keeps the local one.
- `planHash` = sha256 of the canonical plan. The commit recomputes the plan from the same files, and a different hash returns 409 "Data changed since preview, please preview again".

### 3.5 Apply (`apply.ts`)
- For each selected project with at least one create or update:
  1. take a snapshot (existing projects only);
  2. call `store.applyProjectChanges(id, mutate)`, which creates the project file for new projects;
  3. inside `mutate`: create the missing folders in path order, then upsert connections (an update keeps `id`, `secretsEnc`, `createdAt` and the local username when needed), then upsert scripts.
- A project with nothing to change is not written (R8.5).
- Each project gets its own result entry: `{ dbeaverName, projectId, status: 'imported' | 'unchanged' | 'failed', error? }`.

### 3.6 API contract
```
POST /api/litedba/import/dbeaver/preview  { files: UploadFile[] }                         → ImportPlan
POST /api/litedba/import/dbeaver/commit   { files, planHash, include: string[] /*dbeaverName*/ } → { results }
```
- Error responses: 400 (bad input), 409 (stale plan), 413 (limits).
- Messages name the file and the key, never values (R10.6).

## 4. UI (R9)
- `src/lib/liteDbaApi.ts`:
  - project CRUD;
  - `projectId` passed to the list and create calls;
  - `previewDbeaver(files)` and `commitDbeaver(...)`. Files are read with `FileReader` and converted to base64.
- `src/components/litedba/ProjectSwitcher.tsx`: a dropdown in the header with New, Rename and Delete. Delete is confirmed with the project name and hidden for `default`. The selection is stored in `localStorage['molebila.litedba.project']`, and a stale id falls back to `default`.
- `src/pages/LiteDba.tsx`:
  - holds `projectId`;
  - `refreshAll(projectId)`;
  - open SQL tabs whose connection is not in the selected project keep their SQL but show "Connection not in this project";
  - shows the migration warning banner.
- `src/components/litedba/DbeaverImportModal.tsx`: three steps, Select files → Preview → Result.
  - Drop zone plus `<input type=file multiple accept=".json,.zip,.dbp">` and the help text from R9.2.
  - Preview: project checkboxes, the count table, warnings, and "Passwords are not imported".
  - Confirm sends `include` and `planHash`.
  - Result: per-project status, then switch to the first imported project.
- `NavigatorTree.tsx`:
  - **nested** folder rendering (recursive by `parentId`);
  - an `Unsupported: <originalDriver>` badge;
  - a "Password needed" hint when `source && !hasPassword && driver !== 'sqlite' && driver !== 'unsupported'`;
  - clicking the hint opens the edit dialog.
- `ConnectionModal.tsx`: new `focusPassword` prop, and the `notes` are shown read-only.

## 5. Security notes
- Only allow-listed archive entries are decompressed. The size and count limits are checked in the `filter` callback, before data is inflated.
- There is no fs write from archive names. The only fs writes are `projects/<validId>/…` and `backups/<validId>-<ISO>.json`.
- The `meta.xml` reader is a regex over `<project\b[^>]*\bname="([^"]*)"` that decodes only the 5 predefined XML entities. There is no XML parser, so no DTD or entities are processed.
- `raw` is sanitised (§3.3). `credentials-config.json` is never inflated.

## 6. Testing
| Requirement | Test |
|---|---|
| R1.1–1.5, R2 | `tests/litedba-store.test.ts` (JSON store CRUD parity, atomic failure keeps state, schemaVersion guard, history cap, cascade semantics, project CRUD, default undeletable) |
| R1.6 | `tests/litedba-migration.test.ts` (SQLite fixture built in a tmp dir → JSON; ids, timestamps and secrets preserved; `.bak` rename; failure path) |
| R1.7, R1.9 | existing `tests/litedba.test.ts` unchanged and green |
| R3, R4, R5, R6, R10 | `tests/litedba-dbeaver-parse.test.ts` with `tests/fixtures/dbeaver/*` (built by a small fixture script using `zipSync`, committed as source JSON + generated in test) |
| R7, R8 | `tests/litedba-dbeaver-api.test.ts` (supertest: preview no writes, commit, re-import update, keep secrets, kept-not-in-file, idempotent, stale planHash 409, per-project failure) |
| R9 | `e2e/litedba-import.spec.ts` |

Fixture passwords are obviously fake (`fake-pass-1`), and a test asserts that they never appear in any API response or stored file.

## 7. Risks and trade-offs
- **Sync → async store:** touches every router handler. This is mechanical, and the existing suite covers it.
- **DBeaver format drift:** the parser ignores unknown keys, and every unmapped item becomes a warning, never a hard failure.
- **Whole-project file rewrite per change:** fine at expected sizes (hundreds of connections). History is split out because it is the high-frequency writer.
- **Stateless commit (re-upload):** avoids server-side temp state. The cost is a second upload of at most 25 MB from localhost.
