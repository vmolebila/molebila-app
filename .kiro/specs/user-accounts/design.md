# Design: self-registration, passwordless login, per-user file storage

Implements `requirements.md` (same folder). Stack is unchanged: Express 5 + TypeScript ESM on the server, React 19 + Vite on the client, Vitest + supertest for tests.

## 1. Architecture

```
Browser ── cookie / Bearer ──► Express (multi-user app, server/multiUser.ts)
                                 │
   /api/auth/register|login/*    │  public, 16 KB JSON, rate limited      server/auth/router.ts
   /api/auth/me|logout           │  requireAuth                           
   /api/account/export|import    │  requireAuth, raw zip                  server/transfer.ts
   /api/* (existing routes)      │  requireAuth → ScopeCache.get(userId)  server/userScope.ts
                                 ▼
                      UserScope(userId) = existing routers (collections, environments, globals,
                      settings, workspace, logs, data, proxy, cors-check) over per-user views
                                 │
                                 ▼
                      StorageProvider (interface)  ◄── LocalFileStorageProvider (default)
                                 │
                                 ▼
                      ${DATA_DIR}/_system, ${DATA_DIR}/users/<userId>/...
```

Key decisions:

| Decision | Why | Alternative rejected |
|---|---|---|
| Keep the existing routers; give each user a **scope** built from repository-backed views (`UserCollections`, `UserEnvironments`, `UserSettings`, `UserWorkspace`) with the same public surface as the old stores. | The UI and its ~330 tests keep working; isolation comes from construction (`userId` is bound once, from the token), not from per-handler checks. | Rewriting every route to take `userId`: large diff, easy to forget one check. |
| `createApp()` is untouched; multi-user is a second factory (`createMultiUserApp`). `AUTH_MODE=off` runs the old app. | Backward compatible. Existing tests and e2e run as before. | A flag inside `createApp`: couples both modes. |
| Routers now accept `Pick<Store, …>` "port" types (`CollectionPort`, `EnvironmentPort`, `SettingsPort`, `WorkspacePort`). | Smallest change that lets a different implementation plug in. | Extracting full interfaces: no gain. |
| Session = HMAC-SHA256 signed token `base64url(claims).base64url(sig)`, claims `{sub, iat, exp}`; transported as HttpOnly + SameSite=Strict cookie (browser, so existing `<a download>` links keep working) or `Authorization: Bearer` (scripts, tests). | The app had no auth mechanism to reuse. Node `crypto` is enough; no JWT library. | JWT library: extra dependency for the same thing. |
| Logout writes `sessionsValidAfter` to `auth.json`; each request compares `iat`. | Real revocation with one small read. | Pure stateless: logout would be cosmetic. |
| OTP hash = HMAC-SHA256(`AUTH_SECRET`, `otp.v1.<userId>.<code>`). | A leaked `auth.json` alone cannot be brute-forced offline (6 digits would fall instantly to a plain hash); online guessing is capped by 5 attempts. | bcrypt/scrypt: no extra security for a 10-minute 6-digit code once the pepper is secret. |
| If `AUTH_SECRET` is unset a random per-process secret is used (warning in production). | Zero-config dev and tests. Sessions and pending codes reset on restart. | Persisting a secret inside `DATA_DIR`: a backup of the data folder would then contain the key that signs sessions. |

### New dependency

`nodemailer` 10.6.0 (exact pin, as the repo does) and `@types/nodemailer` (dev). Needed only by the `smtp` OtpSender; it is `import()`ed lazily, so it is never loaded with `OTP_SENDER=console`. Writing SMTP + STARTTLS by hand would be more code and more risk. No other dependency was added (`fflate`, already present, does the zip).

## 2. Four design principles

### Maintainable

- **All file access behind `StorageProvider`** (`server/storage/types.ts`): `UserRepository`, `AuthRepository`, `PreferenceRepository`, `WorkspaceRepository`, `CollectionRepository`, `EnvironmentRepository`, plus `applyBatch` and `init`. Auth, transfer, scope and router code import only these types. `fs` appears only in `server/storage/*`, the pre-existing single-user stores, the CLI's legacy migration (it must read the old layout), and `LogStore` (see §7).
- `LocalFileStorageProvider` is the only place that builds paths (`userDir`, `userFile`). Every path goes through `resolveInside`.
- **`schemaVersion`** on every JSON file. `migrateDoc(kind, doc)` upgrades old versions in memory step by step (`STEPS[kind][n]` = n → n+1) and refuses newer ones. Adding a field = bump `SCHEMA_VERSION`, add one step, add a test. `_system/schema-version.json` is checked at start-up (a data folder from a newer app aborts start).
- **Atomic writes** (`atomicWriteFile`: temp file in the same folder, `fsync`, `rename`) and a **per-user write lock** (`KeyedMutex`). Read-modify-write on `auth.json` runs inside `AuthRepository.update` under the lock, so concurrent code requests and verifies cannot lose updates. Reads take no lock (rename is atomic).

### Readable

- Pretty JSON, 2 spaces, trailing newline, `schemaVersion` first, then the other envelope keys in a fixed order (`id`, then payload). The payload (a Postman document) keeps its own key order, so diffs stay small and `info` stays first.
- One concern per file: `profile.json`, `auth.json`, `preferences.json`, `workspace.json`, `globals.json`, `collections/`, `environments/`.
- File name `<slug>--<id>.json`. `slugify` yields `[a-z0-9]+(-[a-z0-9]+)*` (max 48, never contains `--`), so the first `--` is the separator. Lookup is by id (`findFile`); the slug is rewritten on rename (new file written, then old one removed) and a hand-edited slug still resolves.
- `users/<userId>/` uses the opaque id. No email, phone or name in any path or log line.

### Backup / import

- **Whole system**: stop the app or accept a point-in-time copy, and copy `DATA_DIR` (every file is written atomically, so a live copy is consistent per file). Restore = put the folder back; `rebuild-index` if needed.
- **Per user** (`server/transfer.ts`, `/api/account/export|import`, CLI `export-user` / `import-user`): zip with `manifest.json` `{format, appVersion, schemaVersion, exportedAt, files[{path, bytes, sha256}]}` + `profile.json`, `preferences.json`, `globals.json`, `collections/*`, `environments/*`. `auth.json`, `workspace.json`, `logs/`, `backups/` are never exported.
- **Import** pipeline: size check → bounded unzip (entry count, per-entry and total uncompressed size, checked from the zip directory before inflating) → allow-list of entry names (no free-form paths: collections/environments names must match `<slug>--<id>.json`) → manifest format/schema/checksums, every file listed and every listed file present → migrate + validate every document → **plan** against current state for `skip | overwrite | duplicate` → **commit** with `applyBatch`.
- **`applyBatch` (stage, then commit)**: under the user lock, write every new file into `users/<id>/.staging-<rand>/`; then for each target move the existing file to `staging/undo/` and rename the staged file into place; any failure removes what was placed and moves the originals back; staging is always deleted. Validation failures happen before staging, so nothing is touched.
- The importer's identity is never imported (`profile.json` is validated but not applied).
- **Single collection**: `GET /api/collections/:id/export` and `POST /api/collections/import` (standalone Postman JSON), size-limited by `MAX_COLLECTION_BYTES`.
- **`users-index.json`** is a cache of `email → userId`. `init()` rebuilds it when missing, unreadable or inconsistent with `users/`; CLI `rebuild-index` does it on demand. Two users with one email (only possible after manual edits) keep the older one and log the ids.

### Pointable to other storage (Docker)

- Config is env-only (`server/config.ts`): `DATA_DIR`, `STORAGE_PROVIDER`, plus provider-specific settings. No relative path is hardcoded; the default `./data` is resolved against `cwd` once. The Dockerfile sets `DATA_DIR=/data`, runs as `node` (uid 1000), and `/data` is a volume.
- `init()` creates `_system/` and `users/` and writes a probe file; on failure it throws "DATA_DIR … is missing or not writable" with Docker hints, and the process exits 1.
- **Adding a provider** (not implemented). A new class must:
  1. implement `StorageProvider` (`name`, `init`, six repositories, `applyBatch`);
  2. keep the contracts the callers rely on: `UserRepository.create` returns `null` for an existing normalized email and is atomic w.r.t. other creates; `AuthRepository.update` is an atomic read-modify-write per user; `DocRepository.put` is last-writer-wins by id and must reject payloads over its size limit with `HttpError(413)`; `applyBatch` is all-or-nothing per user; ids are validated with `assertUserId` / `assertDocId`;
  3. store the same envelopes (`schemaVersion`, `id`, payload) and call `migrateDoc` on read;
  4. be registered in `PROVIDERS` in `server/storage/index.ts` plus its env settings in `config.ts`.

  Sketch for S3-compatible: key `users/<id>/collections/<slug>--<id>.json`; `put` = `PutObject` (atomic per object); the per-user lock becomes a conditional write on a `lock` object or a DB advisory lock; `applyBatch` = write staged objects under `users/<id>/.staging/<tx>/`, flip a `commit.json` pointer, then copy; for a SQL backend `applyBatch` = one transaction and `list` = indexed select. Neither implements `workDir`, so `createUserScope` needs a replacement for request logs and import snapshots (object prefix or table) before such a provider can run the full UI; this is the one known gap in the abstraction.

## 3. File schemas

`${DATA_DIR}/_system/schema-version.json`
```json
{
  "schemaVersion": 1,
  "app": "molebila",
  "createdAt": "2026-01-05T08:00:00.000Z"
}
```
`${DATA_DIR}/_system/users-index.json` (rebuildable)
```json
{
  "schemaVersion": 1,
  "updatedAt": "2026-01-05T08:10:00.000Z",
  "emails": { "ada@example.com": "usr_3f9a1c2b7d4e5f6a8b0c" }
}
```
`users/<id>/profile.json`
```json
{
  "schemaVersion": 1,
  "id": "usr_3f9a1c2b7d4e5f6a8b0c",
  "name": "Ada Lovelace",
  "email": "ada@example.com",
  "phoneNo": "+628123456789",
  "expertise": "Math",
  "createdAt": "2026-01-05T08:10:00.000Z",
  "updatedAt": "2026-01-05T08:10:00.000Z"
}
```
`users/<id>/auth.json` (sensitive; never exported)
```json
{
  "schemaVersion": 1,
  "otp": {
    "codeHash": "9c1f…64 hex chars…",
    "createdAt": 1767600000000,
    "expiresAt": 1767600600000,
    "attempts": 0,
    "maxAttempts": 5
  },
  "sessionsValidAfter": 0,
  "lastLoginAt": null
}
```
`users/<id>/preferences.json` (per-user settings: logging, auto-save, auto-reveal; extensible, unknown keys preserved)
```json
{
  "schemaVersion": 1,
  "settings": {
    "version": 1,
    "general": { "autoSaveToCollection": false },
    "logging": { "enabled": true, "maxEntries": 500, "maxBytes": 20971520, "storeSensitive": false }
  }
}
```
`users/<id>/collections/billing-api--0b3c….json` (payload is a Postman v2.1 collection)
```json
{
  "schemaVersion": 1,
  "id": "0b3c1d5e-6f70-4a81-92b3-c4d5e6f70811",
  "collection": {
    "info": { "_postman_id": "0b3c1d5e-6f70-4a81-92b3-c4d5e6f70811", "name": "Billing API", "schema": "https://schema.getpostman.com/json/collection/v2.1.0/collection.json" },
    "item": []
  }
}
```
`users/<id>/environments/staging--<id>.json`
```json
{
  "schemaVersion": 1,
  "id": "5a80…",
  "environment": { "id": "5a80…", "name": "Staging", "values": [{ "key": "host", "value": "h", "type": "default", "enabled": true }], "_postman_variable_scope": "environment" }
}
```
`users/<id>/globals.json` and `workspace.json` use the same envelope with `environment` / `snapshot`.

Export `manifest.json`
```json
{
  "format": "molebila-user-export",
  "appVersion": "1.2.0",
  "schemaVersion": 1,
  "exportedAt": "2026-01-05T09:00:00.000Z",
  "files": [
    { "path": "profile.json", "bytes": 312, "sha256": "…" },
    { "path": "collections/billing-api--0b3c….json", "bytes": 1204, "sha256": "…" }
  ]
}
```

## 4. Auth flow

```mermaid
sequenceDiagram
  participant U as Browser
  participant A as /api/auth
  participant S as AuthService
  participant R as Repositories
  participant O as OtpSender (console|smtp)

  U->>A: POST /register {name,email,phoneNo,expertise}
  A->>A: rate limit (IP), validate
  A->>S: register
  S->>R: users.create (null if email taken)
  A-->>U: 202 generic (same body if email existed)

  U->>A: POST /login/request {email}
  A->>A: rate limit (IP + email)
  A-->>U: 202 generic  (answered before any lookup)
  A->>S: requestLoginInBackground
  S->>R: findIdByEmail -> auth.update(otp = HMAC(code), exp 10 min, attempts 0)
  S->>O: send(code)  (unknown email: nothing)

  U->>A: POST /login/verify {email, code}
  A->>A: rate limit (IP)
  A->>S: verifyLogin
  S->>R: auth.update: expired/no otp/attempts>=5 -> clear, fail; wrong -> attempts+1 (5th clears); right -> clear (single use)
  A-->>U: 200 + Set-Cookie (HttpOnly, SameSite=Strict) + {token}   |   401 "Invalid or expired code."

  U->>A: any /api call with cookie or Bearer
  A->>S: authenticate: signature, exp, profile exists, iat > sessionsValidAfter
  A->>A: res.locals.userId = claims.sub  (only source of userId)
```

## 5. Error handling

| Case | Response |
|---|---|
| Registration field invalid | `400 {error}` naming the field |
| Duplicate email on register | `202`, same body as success |
| `login/request` any email | `202` generic; delivery errors are logged (no email, no code) and never change the response |
| `login/verify` any failure | `401 "Invalid or expired code."` |
| Rate limit | `429` + `Retry-After` |
| Missing/invalid/expired/revoked token | `401 {code:"AUTH_REQUIRED"}` |
| Other user's id | `404` (same as a missing id) |
| Bad id/slug/path | `400`; resolved path checked inside `DATA_DIR` |
| Document over limit | `413` |
| Corrupt/foreign file in a listing | skipped, reported in `warnings`, never fatal |
| Corrupt single file | `422` |
| File with newer `schemaVersion` | `422` (read) / `400` (import) |
| Import validation failure | `400`/`413`, nothing written |
| Commit failure | rollback, `500` |
| `DATA_DIR` not writable / unknown provider / bad env | process exits 1 with a clear message |

`HttpError` is now a single class (`server/fsutil.ts`); `collections.ts` re-exports it.

## 6. Migration strategy

1. **Schema evolution**: see §2 Maintainable (`migrateDoc`, lazy per-file upgrade, marker file).
2. **Pre-accounts data → accounts** (`server/legacyMigration.ts`, CLI `migrate-legacy <user> [--from dir] [--dry-run] [--force]`). Reads `collections/`, `environments/` (+ `globals.json`), `settings.json`, `workspace.json` with the original stores (same validation), builds one `applyBatch` with `skip` semantics, copies the workspace if the user has none, applies settings only if the user's preferences are still the defaults. Legacy files stay in place. A marker `_system/legacy-migrated.json` blocks an accidental second run (`--force` re-runs; harmless because of `skip`). Steps for an existing install: start with `AUTH_MODE=multi`, register, run `npm run build:server && npm run cli -- migrate-legacy you@example.com`.
3. **`DATA_DIR` meaning**: see requirements Q2.

## 7. Security notes and known limits

- Isolation by construction: `ScopeCache.get(res.locals.userId)`; no repository method accepts a path or a user id from the request. Tests send `userId` in query, body and headers and check it is ignored.
- Cookie `HttpOnly; SameSite=Strict; Secure` (when `COOKIE_SECURE`), plus the existing Host/Origin check (`ALLOWED_HOSTS` extends the allowed hosts).
- Rate limiter is in memory (per process). Behind several instances use a shared limiter. Set `TRUST_PROXY=true` behind a reverse proxy so `req.ip` is the client.
- `LogStore` (request log) and `backups/` still use a plain folder, exposed through the optional `StorageProvider.workDir()`; they are never exported.
- The request proxy can reach whatever the server can reach (Q7).
- `console` sender in production prints no code, only `userId`.
- Personal data (email, phone, name) is only in `profile.json`, `users-index.json` (email) and the SMTP envelope. Rate-limit keys are hashed.
