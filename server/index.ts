import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { Express } from 'express';
import { createApp } from './app.js';
import { loadConfig, type AppConfig } from './config.js';
import { createMultiUserApp } from './multiUser.js';

let config: AppConfig;
try {
  config = loadConfig();
} catch (e) {
  console.error('Configuration error:', (e as Error).message);
  process.exit(1);
}

function listen(makeApp: () => Express, host: string, port: number, attemptsLeft: number, describe: (p: number) => void) {
  const server = makeApp().listen(port, host);
  server.once('listening', () => describe((server.address() as AddressInfo).port));
  server.once('error', (e: NodeJS.ErrnoException) => {
    if (e.code === 'EADDRINUSE' && attemptsLeft > 0 && config.port !== 0) {
      console.warn(`Port ${port} is busy, trying ${port + 1}...`);
      listen(makeApp, host, port + 1, attemptsLeft - 1, describe);
    } else {
      console.error('Failed to start server:', e.message);
      process.exit(1);
    }
  });
  const stop = () => server.close(() => process.exit(0));
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}

if (config.authMode === 'off') {
  // Single-user mode: unchanged behavior. DATA_ROOT is the data root, DATA_DIR overrides the collections folder.
  const HOST = '127.0.0.1';
  const dataRoot = path.resolve(process.env.DATA_ROOT || path.join(process.cwd(), 'data'));
  const dataDir = path.resolve(process.env.DATA_DIR || path.join(dataRoot, 'collections'));
  const envDir = path.join(dataRoot, 'environments');
  const workspaceFile = path.join(dataRoot, 'workspace.json');
  listen(() => createApp({ dataDir, envDir, workspaceFile }).app, HOST, config.port || 3000, 50, (p) => {
    console.log(`molebila running at http://${HOST}:${p} (AUTH_MODE=off, single user)`);
    console.log(`Data folder: ${dataRoot} (collections: ${dataDir})`);
  });
} else {
  let app: Express;
  try {
    app = (await createMultiUserApp({ config })).app;
  } catch (e) {
    console.error('Failed to start:', (e as Error).message);
    process.exit(1);
  }
  if (config.production && config.otpSender === 'console') console.warn('[molebila] OTP_SENDER=console in production does not print codes. Set OTP_SENDER=smtp.');
  listen(() => app, config.host, config.port, config.port === 0 ? 0 : 50, (p) => {
    console.log(`molebila running at http://${config.host}:${p} (multi-user, storage=${config.storageProvider})`);
    console.log(`Data folder: ${config.dataDir}`);
  });
}
