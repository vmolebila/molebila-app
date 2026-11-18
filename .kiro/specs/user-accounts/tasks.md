# Tasks: user accounts

Each task is small and has a check. `[x]` = done and verified by the named test file.

- [x] 1. Spec: `requirements.md` (questions first), `design.md`, this file.
- [x] 2. Dependency: add `nodemailer` (exact) + `@types/nodemailer`. Check: `npm ls nodemailer`.
- [x] 3. `server/config.ts`: env parsing and validation. Test: `accounts-unit` (config).
- [x] 4. `server/storage/ids.ts`: user/doc id patterns, `slugify`, `<slug>--<id>.json` parse/build, `resolveInside`. Test: `accounts-unit`.
- [x] 5. `server/storage/atomic.ts` + `lock.ts`: atomic write, `KeyedMutex`. Test: `accounts-storage` (atomic write and locking), `accounts-unit`.
- [x] 6. `server/storage/migrations.ts`: `schemaVersion`, `migrateDoc`. Test: `accounts-unit`.
- [x] 7. `server/storage/types.ts`: repository interfaces and `BatchOp`.
- [x] 8. `LocalFileStorageProvider`: init/writability, users + index (rebuild, self-heal), auth, preferences, workspace, collections, environments, globals, `applyBatch`. Test: `accounts-storage`.
- [x] 9. `server/auth/validation.ts`: registration rules. Test: `accounts-unit`.
- [x] 10. `server/auth/tokens.ts`, `rateLimit.ts`, `sender.ts` (console, smtp). Test: `accounts-unit`.
- [x] 11. `server/auth/service.ts` + `router.ts`: register, OTP request/verify, session, logout, `requireAuth`. Test: `accounts-api` (register, passwordless login, sessions, rate limiting).
- [x] 12. Port types on existing routers; unify `HttpError`. Check: existing 300+ tests unchanged and green.
- [x] 13. `server/userScope.ts`: per-user views and router scope. Test: `accounts-api` (user isolation).
- [x] 14. `server/transfer.ts`: zip export/import with manifest, checksums, strategies, stage + commit. Test: `accounts-api` (round trip, all-or-nothing).
- [x] 15. `server/multiUser.ts` and `server/index.ts` (`AUTH_MODE`, `HOST`). Test: `accounts-api`; legacy mode test.
- [x] 16. `server/legacyMigration.ts` and `server/cli.ts` (`rebuild-index`, `export-user`, `import-user`, `migrate-legacy`). Test: `accounts-cli`.
- [x] 17. UI: `lib/auth.tsx`, `pages/Auth.tsx`, `components/AccountMenu.tsx`, gate in `App.tsx`. Check: typecheck, `vite build`, smoke test.
- [x] 18. `e2e/start-app.mjs` sets `AUTH_MODE=off` so the single-user e2e suite is unchanged.
- [x] 19. `Dockerfile`, `docker-compose.yml`, `.dockerignore`; `data/` already in `.gitignore`.
- [x] 20. README section: configuration, folder structure, backup/restore, Docker, migration.
- [x] 21. Browser e2e for register, sign-in, isolation, sign-out: `e2e/accounts.spec.ts` (own server on :3927).
- [ ] 22. Not done (out of scope or needs a decision): import UI (endpoint and CLI exist); shared rate limiter for multi-instance; proxy SSRF filtering; real SMTP delivery test (needs a mail server).
