# Requirements: self-registration, passwordless login, per-user file storage

(Self-approved; assumptions below were chosen so work could proceed without blocking. Each can be reversed cheaply.)

## Open questions and conflicts with the existing code

The brief says "the TEST API app already requires login". The codebase analysis shows otherwise.

| # | Finding in the code | Question | Assumption used |
|---|---|---|---|
| Q1 | There is **no login, user, session or token** today. The app is a single-user local tool: Express 5 + TypeScript (ESM), React 19 + Vite, files in `./data`, bound to `127.0.0.1`, protected only by a Host/Origin check (`localOnly` in `server/app.ts`). | Should auth be introduced for the whole app? | Yes. A new `AUTH_MODE` setting: `multi` (default for `npm start`/Docker) and `off` (exactly the old single-user behavior). `createApp()` without an `auth` option is unchanged, so all existing tests and e2e pass. "Existing auth mechanism" does not exist, so sessions are a signed token (HMAC-SHA256, no new dependency), sent as an HttpOnly cookie or `Authorization: Bearer`. |
| Q2 | `DATA_DIR` today means the **collections folder**; `DATA_ROOT` is the data root. The brief wants `DATA_DIR` = root. | Which wins? | In `multi` mode `DATA_DIR` is the root (falls back to `DATA_ROOT`, then `./data`). In `off` mode the old meaning is untouched. Anyone who set `DATA_DIR` to a collections folder must change it before switching to `multi`. |
| Q3 | Existing data (`data/collections/*.json`, `environments/`, `globals.json`, `settings.json`, `workspace.json`) has **no owner**. | Which user receives it? | An explicit one-time CLI: `migrate-legacy --email <user>`. It copies (never deletes) into that user's folder and writes a marker so it cannot run twice by accident. |
| Q4 | The brief lists profile/auth/preferences/collections/environments. The app also has `workspace.json` (open tabs), `globals`, request `logs` and pre-import `backups`. | Are these per-user? | Yes, otherwise users would see each other's URLs and tokens. `workspace.json` and `globals.json` are in the user folder. `logs/` and `backups/` are local-only working folders inside the user folder and are **not** exported. |
| Q5 | The app already has "Export/Import All Data" (`/api/data`). | Keep it? | Yes, scoped to the signed-in user. The new account export/import (`/api/account/...`, zip with manifest) is separate and is the supported backup path. |
| Q6 | Registration must say "email unique", login must not reveal registered emails. These conflict for the register endpoint. | Reveal duplicates? | No. Register returns the same generic `202` for new and duplicate emails. Format errors (`400`) are still specific. Rate limits slow enumeration. |
| Q7 | The proxy (`/api/proxy`) can reach any host the server can reach. With public self-registration inside a Docker network this is an SSRF risk. | Block private ranges? | Out of scope here; documented as a deployment risk in README. Recommend running on a trusted network. |
| Q8 | `smtp` delivery needs a mail library. | Add a dependency? | `nodemailer` (exact pin), imported only when `OTP_SENDER=smtp`. Hand-rolling SMTP/TLS is riskier. |
| Q9 | Sessions are stateless tokens. | Server-side revocation? | Logout sets `sessionsValidAfter` in `auth.json`; older tokens are rejected. |

## Glossary

- **User folder**: `${DATA_DIR}/users/<userId>/`.
- **userId**: `usr_` + 20 lowercase hex chars. Never derived from email.
- **Provider**: implementation of `StorageProvider`. Default `local`.

## R1 Self-registration

**User story:** As a visitor, I want to register with my own email, so that I get my own workspace.

1. WHEN a visitor submits `name`, `email`, `phoneNo`, `expertise` to `POST /api/auth/register`, THE SYSTEM SHALL validate all four and create the user.
2. IF `name` or `expertise` is empty after trimming (or longer than 200 characters), THEN THE SYSTEM SHALL respond `400` naming the field.
3. IF `email` is not a valid address (max 254 characters), THEN THE SYSTEM SHALL respond `400`.
4. IF `phoneNo` does not match E.164 (`^\+[1-9]\d{6,14}$`), or the regex in `PHONE_REGEX` when set (it replaces E.164), THEN THE SYSTEM SHALL respond `400`.
5. THE SYSTEM SHALL compare emails trimmed and case-insensitively; WHEN the email already exists, THE SYSTEM SHALL create nothing and respond with the same `202` body as a success.
6. WHEN registration succeeds, THE SYSTEM SHALL generate `usr_<random>`, create the user folder, and write `profile.json`, `auth.json`, `preferences.json`, and the `collections/` and `environments/` folders, then update `users-index.json`.
7. THE SYSTEM SHALL ignore unknown request fields and SHALL NOT accept a client-chosen `userId`.
8. THE SYSTEM SHALL provide a registration form in the UI with the four fields only.

## R2 Passwordless login

**User story:** As a registered user, I want to sign in with a one-time code sent to my email, so that I need no password.

1. WHEN `POST /api/auth/login/request` receives an email, THE SYSTEM SHALL respond `202` with a generic message regardless of whether the email is registered.
2. WHEN the email is registered, THE SYSTEM SHALL generate a 6-digit code using a CSPRNG, store only its HMAC hash, set expiry to 10 minutes, set attempts to 0, and deliver it through the configured `OtpSender`.
3. WHEN a new code is requested, THE SYSTEM SHALL replace the previous code.
4. WHEN `POST /api/auth/login/verify` receives a correct, unexpired code with attempts left, THE SYSTEM SHALL consume the code (single use) and issue a session.
5. IF the code is wrong, expired, consumed, unknown-email, or attempts are exhausted, THEN THE SYSTEM SHALL respond `401` with one generic message.
6. THE SYSTEM SHALL allow at most 5 wrong attempts per code, after which the code is invalidated.
7. THE SYSTEM SHALL compare hashes in constant time.
8. THE SYSTEM SHALL support `OtpSender` implementations `console` and `smtp`, selected by `OTP_SENDER`.
9. WHILE `NODE_ENV=production`, THE SYSTEM SHALL NOT write OTP codes to any log. The `console` sender then logs only that a code was issued for a `userId`.
10. THE SYSTEM SHALL never store an OTP in plain text.
11. WHEN verification succeeds, THE SYSTEM SHALL set an HttpOnly, SameSite=Strict cookie and also return the token in the JSON body.
12. THE SYSTEM SHALL provide `POST /api/auth/logout` and `GET /api/auth/me`.
13. THE SYSTEM SHALL provide login (email, then code) UI and a sign-out button.

## R3 Rate limiting

1. THE SYSTEM SHALL rate-limit `register` per IP (default 5/hour).
2. THE SYSTEM SHALL rate-limit `login/request` per IP (default 10 per 10 min) and per email (default 3 per 10 min, applied equally to unknown emails).
3. THE SYSTEM SHALL rate-limit `login/verify` per IP (default 30 per 10 min).
4. IF a limit is exceeded, THEN THE SYSTEM SHALL respond `429` with `Retry-After`.

## R4 User isolation

1. THE SYSTEM SHALL require a valid session for every `/api` route except `/api/health` and `/api/auth/register|login/*`.
2. THE SYSTEM SHALL derive `userId` only from the verified token, never from path, query or body.
3. THE SYSTEM SHALL resolve every repository call to the folder of that `userId`.
4. WHEN user A requests an id that exists only for user B, THE SYSTEM SHALL respond `404`.
5. THE SYSTEM SHALL reject ids and slugs that do not match strict patterns, and SHALL verify every resolved path stays inside `DATA_DIR`.

## R5 Storage

1. THE SYSTEM SHALL keep all file access behind `StorageProvider` repositories (`UserRepository`, `AuthRepository`, `PreferenceRepository`, `CollectionRepository`, `EnvironmentRepository`, `WorkspaceRepository`).
2. THE SYSTEM SHALL write every JSON file pretty-printed (2 spaces) with `schemaVersion` as the first key.
3. THE SYSTEM SHALL write atomically (temp file, fsync, rename) and serialize writes per user.
4. THE SYSTEM SHALL name collection/environment files `<slug>--<id>.json`; the id is authoritative, the slug is cosmetic and may change on rename.
5. THE SYSTEM SHALL migrate older `schemaVersion` documents in memory on read, and SHALL refuse documents with a newer version.
6. THE SYSTEM SHALL reject collection documents larger than `MAX_COLLECTION_BYTES` (default 5 MB) and import files larger than `MAX_IMPORT_BYTES` (default 20 MB).
7. THE SYSTEM SHALL NOT put email, phone, or name in folder or file names, nor in logs.
8. THE SYSTEM SHALL keep `users-index.json` rebuildable by scanning `users/`, and SHALL rebuild it at start-up when it is missing or inconsistent.

## R6 Configuration and Docker

1. THE SYSTEM SHALL read `DATA_DIR`, `STORAGE_PROVIDER` (default `local`), `AUTH_MODE`, `AUTH_SECRET`, `OTP_SENDER`, `SMTP_*`, `PHONE_REGEX`, `HOST`, `PORT`, `ALLOWED_HOSTS`, `TRUST_PROXY`, `COOKIE_SECURE`, size and rate-limit settings from environment variables.
2. WHEN `DATA_DIR` is missing, THE SYSTEM SHALL create the structure; IF it is not writable, THEN THE SYSTEM SHALL exit with a clear message.
3. THE SYSTEM SHALL run unchanged with `DATA_DIR=/data` on a Docker volume, as a non-root user.
4. IF `STORAGE_PROVIDER` is unknown, THEN THE SYSTEM SHALL fail at start-up with the list of supported providers.
5. THE SYSTEM SHALL provide `Dockerfile`, `docker-compose.yml`, `.dockerignore` (excluding `data/`), and `data/` in `.gitignore`.

## R7 Export / import

1. WHEN a user calls `GET /api/account/export`, THE SYSTEM SHALL return a `.zip` with `manifest.json` (appVersion, schemaVersion, exportedAt, per-file sha256 and size), `profile.json`, `preferences.json`, `globals.json`, `collections/*`, `environments/*`, and SHALL NOT include `auth.json`, `workspace.json`, `logs/` or `backups/`.
2. WHEN a user calls `POST /api/account/import?strategy=skip|overwrite|duplicate`, THE SYSTEM SHALL validate the manifest, schema version, checksums, entry names and every document before writing anything.
3. IF any validation fails, THEN THE SYSTEM SHALL write nothing and respond `400`/`413` with the reason.
4. THE SYSTEM SHALL commit imports all-or-nothing: stage files, then swap in with rollback on failure.
5. `skip` keeps existing ids; `overwrite` replaces same ids; `duplicate` assigns new ids to everything imported.
6. THE SYSTEM SHALL NOT change the importing user's identity (`userId`, email) from an imported profile.
7. THE SYSTEM SHALL keep single collection export/import as standalone JSON (`/api/collections/:id/export`, `/api/collections/import`).
8. THE SYSTEM SHALL provide a CLI to rebuild `users-index.json`, export/import a user, and migrate legacy data.
9. THE SYSTEM SHALL protect against zip bombs (entry count, per-entry and total uncompressed size) and path traversal in entry names.

## R8 Backward compatibility and migration

1. WHILE `AUTH_MODE=off` (or `createApp` called without `auth`), THE SYSTEM SHALL behave exactly as before.
2. THE CLI `migrate-legacy` SHALL copy legacy data into the chosen user's folder using the `skip` strategy (idempotent), leave the legacy files in place, and record `_system/legacy-migrated.json`.

## Out of scope

Password reset, social login, roles/admin panel, sharing collections, non-local backends (interface only), proxy SSRF filtering.
