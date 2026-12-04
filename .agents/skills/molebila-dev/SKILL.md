---
name: molebila-dev
description: >-
  Project-specific architecture, conventions, invariants, and verification workflow for the molebila repository.
  Use when implementing features, fixing bugs, adding routes, modifying shared request/cURL/variable logic,
  or running unit, typecheck, build, and E2E tests in molebila.
---

# Molebila Development Guide

`molebila` is a full-stack local-first API testing playground (Postman-style) with a React/Vite/Tailwind frontend, an Express 5 backend proxy/storage server, and shared TypeScript logic.

## Architecture & Key Directories

- **`src/` (Frontend — React 19, Vite 8, Tailwind CSS 3, React Router 7)**
  - `src/menus.ts`: Single source of truth for both the Landing menu and lazy React Router routes in `src/App.tsx`. Adding a top-level page means adding one entry here.
  - `src/pages/`: `Landing.tsx` (`/`), `TestApi.tsx` (`/test-api`), and `Auth.tsx` (OTP login gate when `AUTH_MODE=multi`).
  - `src/components/`: UI components (`RequestBuilder.tsx`, `ResponsePanel.tsx`, `CurlPanel.tsx`, `CorsPanel.tsx`, `Sidebar.tsx`, `LogsPanel.tsx`, `Environments.tsx`, `DataImport.tsx`, `SettingsModal.tsx`, `VarInput.tsx`, `KvTable.tsx`).
  - `src/lib/`: Client state & helpers (`api.ts`, `autosave.ts`, `curl.ts`, `curlImport.ts`, `kv.ts`, `postman.ts`, `session.ts`, `tree.ts`, `types.ts`, `auth.tsx`).

- **`server/` (Backend — Express 5, TypeScript, Node >= 20)**
  - `server/index.ts`: Entrypoint switching between `AUTH_MODE=multi` (`server/multiUser.ts`, `server/auth/`, `server/userScope.ts`) and `AUTH_MODE=off` (`server/app.ts`).
  - `server/app.ts`: Core Express app wiring `/api/proxy`, `/api/cors-check`, `/api/collections`, `/api/environments`, `/api/globals`, `/api/workspace`, `/api/settings`, `/api/logs`, `/api/data`, and static UI serving (`dist/`).
  - `server/proxy.ts` & `server/cors.ts`: Outgoing HTTP proxy (10 MB cap, timeout) and CORS preflight/actual checker.
  - `server/redact.ts`: Redacts sensitive headers, query params, Basic auth, and secret variables before writing logs.
  - `server/cli.ts`: Admin CLI (`rebuild-index`, `export-user`, `import-user`, `migrate-legacy`).

- **`shared/` (Isomorphic Logic)**
  - `shared/resolver.ts`: `{{variable}}` resolution (`environment > collection > globals`), cycle/depth (10) checks, dynamic vars (`{{$timestamp}}`, `{{$isoTimestamp}}`, `{{$guid}}`, `{{$randomInt}}`).
  - `shared/outgoing.ts`: Request normalization shared by the proxy, CORS checker, and cURL generator.
  - `shared/curl.ts` & `shared/curlParse.ts`: cURL generation (bash, cmd, PowerShell) and safe non-executing cURL parsing.
  - `shared/workspace.ts`: Workspace snapshot helpers (`pickNewest`, revision handling).

## Key Invariants

1. **Never execute imported data or cURL commands**: Parsing (`shared/curlParse.ts`, Postman/data imports) must remain pure data transformation.
2. **Preserve unsupported Postman fields**: `Draft.keepBody` and `Draft.keepAuth` in `src/lib/postman.ts` preserve Postman item fields the UI cannot edit.
3. **Keep `shared/` as the single source of truth**: Variable resolution, outgoing request normalization, and cURL formatting/parsing must stay aligned between `src/` and `server/`.
4. **Security & Storage**: Use atomic writes (`server/fsutil.ts`), respect `makeLocalOnly` / `ALLOWED_HOSTS`, and never bypass `server/redact.ts` when logging.
5. **Server imports use `.js` extensions**: `tsconfig.server.json` uses ESM Node resolution — relative imports in `server/` must use `.js` (e.g., `import { createApp } from './app.js'`).

## Verification Workflow

Run these commands from the repo root after making changes:

1. **Typecheck** (both frontend and server):
   ```bash
   npm run typecheck
   ```
2. **Unit & API integration tests** (Vitest):
   ```bash
   npm test
   ```
3. **Full build** (Vite web bundle to `dist/` + server TS compile to `dist-server/`):
   ```bash
   npm run build
   ```
4. **End-to-End tests** (Playwright, automatically runs `npm run build` via `pretest:e2e`):
   ```bash
   npm run test:e2e
   ```
