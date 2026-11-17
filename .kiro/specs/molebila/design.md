# Design: molebila

## Layout
- `server/` Express TS: `index.ts` (listen/port fallback), `app.ts` (createApp), `proxy.ts` (request execution), `cors.ts` (CORS analysis), `collections.ts` (store + routes), `postman.ts` (normalize/validate import).
- `src/` React: `menus.ts` registry, `pages/Landing.tsx`, `pages/TestApi.tsx`, `components/*`, `lib/*` (request model, postman mapping, kv/url sync, vars).
- `tests/` Vitest (unit + supertest, mock servers), `e2e/` Playwright.

## Key decisions
- Proxy uses node `http`/`https` directly (no redirects followed, full control of headers, size cap by streaming abort, timeout).
- Store: one JSON file per collection, id = `[A-Za-z0-9_-]{1,64}`, validated; write temp + rename. Stored document is the Postman object itself with `info._postman_id` = id.
- Frontend state: tabs of in-memory request drafts; saved requests carry a ref (collectionId + path of item ids).
- Production: `vite build` -> `dist/`, `tsc` server -> `dist-server/`, Express serves `dist/` with SPA fallback.
- E2E: Playwright starts the app via webServer on a dedicated port with a temp DATA_DIR and a mock API server.
- Clock for greeting is injectable via `window.__MOLEBILA_NOW__` (tests) else `new Date()`.

## API
- `POST /api/proxy` {method,url,headers[],body{mode,...},timeoutMs,maxBytes?} -> {ok,status,statusText,headers,body,bodyBase64?,timeMs,size} or {ok:false,error:{code,message}}
- `POST /api/cors-check`
- `GET/POST /api/collections`, `GET/PUT/DELETE /api/collections/:id`, `POST /api/collections/:id/duplicate`, `GET /api/collections/:id/export`, `POST /api/collections/import`
- `GET /api/health`
