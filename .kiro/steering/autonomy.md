---
inclusion: always
---

# Autonomy & permissions for this workspace

Work autonomously (no approval prompts) but strictly within these limits.

ALLOWED
- Read/write/delete files ONLY inside the current workspace folder.
- Run local project commands: `npm install` (local only), `npm run *`, `node`, `npx` (vite, tsc, vitest, playwright), and HTTP requests to `127.0.0.1`/`localhost` only.
- Start the app and local mock servers on `127.0.0.1` only. Stop every process you started when finished.

FORBIDDEN
- Reading or writing anything outside the workspace.
- Reading any credential, secret, token, key, or `.env` file. Never print environment variables. Never log environment/variable VALUES from the app's own data in test output or reports (names only).
- Any database. Persistence = plain JSON files only.
- `sudo`, global installs (`-g`), system settings, git remote/push, deployments, cloud CLIs, Docker publish.
- Killing processes you did not start. Calling the public internet in tests (local mock servers only).

If a task seems to require a forbidden action, do NOT do it. Find an in-scope alternative, log it in `docs/BLOCKERS.md`, and keep going.
