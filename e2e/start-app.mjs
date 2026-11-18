// Starts the built molebila server for E2E with a fresh data folder inside the workspace.
import { mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve('.tmp-e2e', 'data');
rmSync(root, { recursive: true, force: true });
mkdirSync(root, { recursive: true });
process.env.DATA_ROOT = root;
process.env.PORT = '3917';
// The existing e2e suite covers the single-user app; accounts are covered by tests/accounts-*.test.ts.
process.env.AUTH_MODE = 'off';
delete process.env.DATA_DIR;

await import('../dist-server/server/index.js');
