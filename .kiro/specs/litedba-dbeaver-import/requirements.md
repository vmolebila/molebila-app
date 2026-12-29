# Requirements: Lite DBA — import DBeaver Community projects

Status: DRAFT, awaiting approval. `design.md` and `tasks.md` follow after approval.

## Decisions (from the user)
| # | Question | Decision |
|---|----------|----------|
| 1 | Storage | **B**: move Lite DBA persistence from SQLite to plain JSON files first. |
| 2 | Input | **All**: `data-sources.json`, a zipped project/workspace folder, and a `.dbp` project export. |
| 3 | Credentials | **No encryption**: see interpretation below. |
| 4 | Projects | One Lite DBA project per DBeaver project. |
| 5 | Unsupported drivers | Imported as disabled connections. |
| 6 | Re-import | Updates existing connections matched by DBeaver connection id. |
| 7 | Process | Spec first. |

### Open question: meaning of "no encryption" (Q3)
The spec uses this reading: **DBeaver's `credentials-config.json` is not decrypted and no password is imported.** Imported connections have no stored password, and the user enters it in the connection dialog. Lite DBA's own vault (AES-256-GCM, used for passwords typed into Lite DBA) is unchanged.

Other possible reading: decrypt DBeaver credentials and store them **as plain text** in the JSON files. That is not in this spec, because it writes database passwords unencrypted to disk. If you want it, say so explicitly and R5 will be rewritten.

Consequence of the chosen reading: recent DBeaver versions keep the **username** in `credentials-config.json` too, so most imported connections will also have no username. A username present in `data-sources.json` (older DBeaver versions) is imported.

## Scope
- In scope: JSON storage migration (R1), multiple projects (R2), DBeaver parsing and mapping (R3 to R6), import flow and re-import (R7, R8), UI (R9), security limits (R10), tests (R11), docs (R12).
- Out of scope: importing DBeaver passwords, exporting to DBeaver, ER diagrams, DBeaver tasks, bookmarks, data editors, drivers not listed in R4, and per-user (multi-user mode) scoping of Lite DBA data. Lite DBA stays global, as today.

## R1 Storage: SQLite → JSON files (refactor)
1. Lite DBA persistence (projects, folders, connections, saved scripts, query history) moves from `data/litedba/litedba.sqlite` to JSON files under `data/litedba/`. No `node:sqlite` use remains in the storage layer.
2. Writes are atomic (temp file + fsync + rename, `server/storage/atomic.ts`) and serialized per file (`KeyedMutex`). A crash leaves the old or the new file, never a partial one. Files are created with mode 0600 and folders with mode 0700.
3. Every file has a `schemaVersion`. Unknown future versions are rejected with a clear error instead of being overwritten.
4. Connection secrets stay encrypted with the existing `CredentialVault` (AES-256-GCM, `.master.key` or `LITEDBA_MASTER_KEY`). The JSON holds only the encrypted blob. API responses never include secrets, the same as today.
5. Query history keeps the latest 500 entries per project, the same as today.
6. **Migration:** on startup, if `litedba.sqlite` exists and no JSON store exists, every row is copied to JSON (ids, timestamps and encrypted secrets unchanged). After a successful copy, the SQLite file and its `-wal`/`-shm` files are renamed to `*.migrated.bak` and never deleted. A failed migration leaves the SQLite file untouched, logs the error without secret values, and starts Lite DBA with an empty JSON store plus a visible warning.
7. The HTTP API stays backward compatible: every existing `/api/litedba/*` route keeps its path, request shape and response shape. Without a project parameter, routes use the `default` project.
8. The SQLite **driver** (Lite DBA connecting to a user's `.sqlite` file as a target database) is a product feature and stays. Only Lite DBA's own persistence moves to JSON.
9. Existing tests (`tests/litedba.test.ts`) pass after the refactor. Changes are limited to setup code that referred to the SQLite store.

## R2 Projects
1. The `default` project ("Default Workspace") always exists and cannot be deleted.
2. API: list, create, rename and delete projects. Deleting a project removes its folders, connections, scripts and history after confirmation, and a backup copy of its files is kept in `data/litedba/backups/`.
3. Folders, connections, scripts and history are scoped to a project. List and create routes accept an optional `projectId`. Defaults are as in R1.7.
4. A project imported from DBeaver records its source: `{ kind: 'dbeaver', projectName, importedAt }`.

## R3 Accepted input
1. **`data-sources.json`**: one DBeaver project. Optional sibling files can be uploaded together: `data-sources-*.json` (DBeaver splits data sources across several files) and `project-metadata.json` or `project-settings.json` (links scripts to connections).
2. **Zip archive** of a project folder or a whole DBeaver workspace folder (e.g. `workspace6/`). Every `.dbeaver/` folder in the archive is one project. The project name is the name of the folder that contains `.dbeaver/`.
3. **`.dbp`** (DBeaver File → Export → Project): a zip archive. Project names come from its `meta.xml` when present, otherwise from folder names as in R3.2.
4. Format detection uses content, not the file extension: zip magic bytes means an archive, and a JSON object with a `connections` key means `data-sources.json`. Anything else is rejected with "Not a DBeaver project file".
5. An archive with several projects imports all of them, and the user can deselect projects in the preview (R7).
6. `credentials-config.json` is ignored everywhere, even when present (see Q3). The preview states "Passwords are not imported".

## R4 Driver mapping
1. DBeaver provider and driver ids map as follows:
   - `postgresql` (driver `postgres-jdbc`, and others with provider `postgresql`) → `postgresql`, default port 5432.
   - `mysql` (drivers `mysql8`, `mysql5`, `mariaDB`) → `mysql`, default port 3306.
   - `generic` with driver `sqlite_jdbc` (or another driver whose id contains `sqlite`) → `sqlite`. `database` is the file path.
   - Anything else (Oracle, SQL Server, MongoDB, ClickHouse, …) → `unsupported` (R6).
2. The original DBeaver `provider/driver` string is kept in `originalDriver`.
3. A connection defined by JDBC URL (`configurationType: URL`, or `url` set without `host`) has host, port and database parsed from the URL for the drivers in R4.1. If parsing fails, the connection is imported disabled with the note "Could not read JDBC URL", and the URL is kept in `raw`.

## R5 Connection field mapping
1. Name, folder, host, port (string → number), database, and username when present in `data-sources.json`.
2. Environment: DBeaver connection type id `prod` → `prod`, `test` → `test`, `dev` → `dev`. A custom connection type maps to `prod` when its `confirm-execute` is true, otherwise to `dev`. Its colour (`"r,g,b"`) becomes the connection colour.
3. Flags: `read-only` → `readOnly`. Connection type `confirm-execute` → `confirmBeforeWrite`. The environment default applies when absent.
4. SSH tunnel (`handlers.ssh_tunnel` with `enabled: true`): host, port, username and auth method (`PASSWORD` → password, `PUBLIC_KEY` → privateKey). No SSH password, private key or passphrase is imported. A key file path is kept in `raw` and shown as a note ("Select the private key again").
5. SSL handlers (`postgre_ssl`, `mysql_ssl`, `openssl`): enabled → `ssl.mode` from the DBeaver SSL mode (`disable`, `require`, `verify-ca`, `verify-full`; unknown → `require`). Certificate file paths are kept in `raw` and shown as a note. File contents are not read.
6. Driver and user properties → `properties` (string values only).
7. Passwords: never imported. `hasPassword` is false for new connections (R8 covers updates).
8. The full original DBeaver connection object is stored in `raw` with any `password`/`credentials` keys removed, so nothing is lost for later mapping.

## R6 Unsupported connections
1. Imported with `driver: 'unsupported'`, `disabled: true`, `originalDriver` set, plus host, port, database and folder when present.
2. They appear in the navigator with an "Unsupported: <originalDriver>" badge. Test, Navigator and Query are blocked, as the router does today.
3. They can be renamed, moved and deleted like other connections.

## R7 Import flow (preview, then commit)
1. The first step is a dry run with no writes. It returns a preview per DBeaver project: target (new Lite DBA project, or an existing one matched by R8.1), and counts of connections, folders and scripts to create, update and leave unchanged. It also lists warnings: unsupported drivers, URL parse failures, key/cert file paths, connections with no username, and ignored files.
2. The user can deselect whole projects before confirming.
3. Commit is all-or-nothing per DBeaver project. If writing one project fails, that project has no partial changes, and already committed projects stay committed. The result lists each project's outcome.
4. After commit, the UI switches to the first imported project and shows a summary toast.
5. A snapshot of every affected Lite DBA project is written to `data/litedba/backups/` before commit.

## R8 Re-import
1. Project match: a Lite DBA project whose `source.kind` is `dbeaver` and whose `source.projectName` equals the DBeaver project name. No match creates a new project. A name clash with a non-DBeaver project gets a suffix (`Name (DBeaver)`).
2. Connection match: by DBeaver connection id (stored as `source.dbeaverId`) within the matched project.
   - Match → update every mapped field from R5 and R6. The Lite DBA connection `id` stays, so saved scripts and history keep their link. **Locally stored secrets (password, SSH secrets) are kept.** Locally entered username is kept when the DBeaver file has none.
   - No match → create.
   - A connection that exists in Lite DBA but not in the file is **not deleted**. The preview lists it as "Not in file (kept)".
3. Folders are matched by full path within the project. Missing folders are created. Folders are never deleted by import.
4. Scripts are matched by relative path under `Scripts/`. Match → content and connection link are updated. Preview warns "Overwrites N scripts" when content differs. Scripts are never deleted by import.
5. Importing the same file twice in a row reports every item as unchanged and writes nothing.

## R9 UI
1. Header: a project switcher (dropdown) listing projects, with "New project", "Rename" and "Delete" (not for `default`). The selection is remembered in `localStorage`.
2. The navigator and the header get an "Import DBeaver" action that opens a dialog with:
   - a file picker and drag-and-drop zone that accepts several files (`.json`, `.zip`, `.dbp`);
   - a short help text with the DBeaver locations: `~/Library/DBeaverData/workspace6/<Project>/.dbeaver/` (macOS), `%APPDATA%\DBeaverData\workspace6\` (Windows), `~/.local/share/DBeaverData/workspace6/` (Linux), and File → Export → Project for `.dbp`;
   - the preview (R7.1) with project checkboxes, counts and warnings;
   - Import and Cancel buttons; errors shown inline.
3. Imported connections without a password show a "Password needed" hint. Opening the connection opens the edit dialog with the password field focused.
4. Keyboard accessible, labelled controls, status in an `aria-live` region. Stable `data-testid`s: `litedba-project-switcher`, `litedba-import-open`, `litedba-import-file`, `litedba-import-preview`, `litedba-import-confirm`, `litedba-import-result`.

## R10 Security and limits
1. Upload size limit 25 MB compressed. Total uncompressed archive size limit 100 MB. At most 10,000 entries. A single JSON file is at most 10 MB. Over a limit → rejected with a message naming the limit.
2. Archives are read in memory with `fflate`. Nothing is extracted to disk, and entry paths are only used as names, so path traversal (`../`) and absolute paths cannot write files.
3. JSON is parsed with `JSON.parse` only. XML (`meta.xml`) is read with a minimal attribute reader: no DTD, no entity expansion, no external resources.
4. Only `.dbeaver/data-sources*.json`, `.dbeaver/project-metadata.json`, `.dbeaver/project-settings.json`, `meta.xml` and `Scripts/**/*.sql` are read. All other entries (including `credentials-config.json`) are skipped without being decoded, and reported in the preview as ignored.
5. Import routes accept requests only from `localhost`/`127.0.0.1`, the same `localOnly` guard as other data routes.
6. Logs and errors never contain values from `raw`, `properties` or scripts. Messages name the file and the key only.

## R11 Tests
1. Unit tests for the JSON store: CRUD parity with the old store, atomic write, `schemaVersion` rejection, history cap, secrets never in responses.
2. Unit tests for migration: SQLite fixture created in a temp dir → JSON with identical ids and timestamps, encrypted secrets still decrypt, `.migrated.bak` rename, failure leaves SQLite untouched.
3. Parser tests with synthetic fixtures in `tests/fixtures/dbeaver/` (no real credentials): `data-sources.json` with folders, nested folders, the three drivers, an unsupported driver, a URL-configured connection, SSH and SSL handlers, custom connection types; split `data-sources-*.json`; a workspace zip with two projects; a `.dbp` with `meta.xml`; a zip that contains `credentials-config.json` (asserted ignored); traversal entry names; over-limit archives.
4. API tests: dry run writes nothing; commit creates projects; re-import updates by DBeaver id, keeps the Lite DBA id and local secrets, keeps connections missing from the file; a second identical import reports unchanged and writes nothing; per-project all-or-nothing.
5. Playwright `e2e/litedba-import.spec.ts`: open the dialog, upload the fixture, check the preview counts and warnings, import, switch project, see connections and the unsupported badge; re-import shows "unchanged".
6. `npm run typecheck`, `npm test` and `npm run test:e2e` pass.

## R12 Documentation
1. README: Lite DBA section on projects and DBeaver import (supported inputs, what is and isn't imported).
2. `docs/ASSUMPTIONS.md`: the decisions above, the Q3 interpretation, the driver mapping and the limits.
3. `docs/BLOCKERS.md`: the SQLite migration reader and the SQLite target driver stay (R1.6, R1.8). Lite DBA's own persistence is JSON only.
4. Update `memory-bank/` (activeContext, progress, systemPatterns) with the new storage layout and import flow.
