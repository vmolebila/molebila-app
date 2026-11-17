import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createApp } from './app.js';

const HOST = '127.0.0.1';
const base = Number(process.env.PORT) || 3000;
const dataRoot = path.resolve(process.env.DATA_ROOT || path.join(process.cwd(), 'data'));
const dataDir = path.resolve(process.env.DATA_DIR || path.join(dataRoot, 'collections'));
const envDir = path.join(dataRoot, 'environments');
const workspaceFile = path.join(dataRoot, 'workspace.json');

function listen(port: number, attemptsLeft: number) {
  const { app } = createApp({ dataDir, envDir, workspaceFile });
  const server = app.listen(port, HOST);
  server.once('listening', () => {
    const p = (server.address() as AddressInfo).port;
    console.log(`molebila running at http://${HOST}:${p}`);
    console.log(`Data folder: ${dataRoot} (collections: ${dataDir})`);
  });
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE' && attemptsLeft > 0) {
      console.warn(`Port ${port} is busy, trying ${port + 1}...`);
      listen(port + 1, attemptsLeft - 1);
    } else {
      console.error('Failed to start server:', e.message);
      process.exit(1);
    }
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

listen(base, 50);
