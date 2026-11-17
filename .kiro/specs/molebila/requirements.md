# Requirements: molebila

(Self-approved.) Local tool at http://127.0.0.1:3000, Node 20+, Express + React/Vite/Tailwind, JSON-file persistence only.

## R1 Landing page `/`
1. Futuristic dark UI: animated grid/particle canvas (respects `prefers-reduced-motion`), neon cyan/violet gradients, glass cards, glowing "molebila" wordmark.
2. On every load a typewriter greeting in Indonesian by local time (pagi/siang/sore/malam) addressed to "Vadli", plus a random sub-line. Never suppressed by storage.
3. Menu grid driven by one registry (`src/menus.ts`). Currently only "TEST API" -> `/test-api`.
4. Responsive and keyboard accessible.

## R2 TEST API `/test-api`
1. Postman-dark layout: sidebar (collections tree, search, New, Import), request tabs with colored method badges, URL bar (method, url, Send #FF6C37, Save), sub-tabs Params/Authorization/Headers/Body/CORS Check, response panel, link back home, Ctrl/Cmd+Enter sends.
2. Methods GET POST PUT PATCH DELETE HEAD OPTIONS. Params/Headers key-value tables with enable checkbox; Params and URL query stay in sync.
3. Auth: None, Bearer, Basic, API Key (header/query).
4. Body: none, raw (JSON/Text/XML), x-www-form-urlencoded, form-data (text).
5. `{{variable}}` substitution from collection variables.
6. Execution via backend `POST /api/proxy` with timeout (default 30s, configurable), max response 10 MB, clear errors (invalid URL, DNS, refused, timeout, too large).
7. Response viewer: status, time, size, Pretty (JSON highlight)/Raw, headers table, copy.

## R3 CORS checker `POST /api/cors-check`
1. Preflight OPTIONS with Origin, Access-Control-Request-Method, Access-Control-Request-Headers (non-safelisted only).
2. Real request (with Origin) only for GET/HEAD/OPTIONS; never for POST/PUT/PATCH/DELETE (UI says so).
3. Analyze ACAO/ACAM/ACAH/ACAC/ACEH/ACMA and Vary: Origin.
4. Verdict per check PASS/WARN/FAIL + explanation + overall enabled/partially/not enabled + note that it is simulated server-side.

## R4 Collections
1. `./data/collections/<id>.json` in Postman Collection v2.1 format; nested folders, items, request (method, url raw/query, header, body, auth), collection variables.
2. CRUD: create/rename/delete/duplicate collection, create folder, save request into collection/folder, update saved request.
3. Export one collection as .json. Import by file or paste; v2.0 and v2.1; validate; new id on conflict; preserve unknown fields; friendly errors.
4. Atomic writes, sanitized ids (no path traversal), corrupted file skipped with warning.

## R5 Non-functional
Bind 127.0.0.1 only; free-port fallback; self-hosted fonts; no DB; tests use local mock servers only.
