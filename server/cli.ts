import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { loadConfig } from './config.js';
import { migrateLegacy } from './legacyMigration.js';
import { createStorageProvider } from './storage/index.js';
import { isUserId } from './storage/ids.js';
import type { StorageProvider } from './storage/types.js';
import { exportUser, importUser, STRATEGIES, type ConflictStrategy } from './transfer.js';
import { normalizeEmailInput } from './auth/validation.js';

const USAGE = `molebila CLI (uses DATA_DIR / STORAGE_PROVIDER from the environment)

  rebuild-index                                   Rebuild _system/users-index.json from users/
  export-user <userId|email> --out <file.zip>     Export one user (no auth.json)
  import-user <userId|email> <file.zip> [--strategy skip|overwrite|duplicate]
  migrate-legacy <userId|email> [--from <dir>] [--dry-run] [--force]
                                                  Copy pre-accounts data (collections/, environments/, settings.json,
                                                  workspace.json) into a user. Default --from is DATA_DIR.
`;

function flag(args: string[], name: string): string | undefined {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
}

async function resolveUser(storage: StorageProvider, ref: string | undefined): Promise<string> {
  if (!ref) throw new Error('Missing <userId|email>.');
  if (isUserId(ref)) {
    if (!(await storage.users.get(ref))) throw new Error('No such user.');
    return ref;
  }
  const id = await storage.users.findIdByEmail(normalizeEmailInput(ref));
  if (!id) throw new Error('No user with that email. Register first (the UI or POST /api/auth/register).');
  return id;
}

export async function runCli(argv: string[], env: Record<string, string | undefined> = process.env, out: (s: string) => void = console.log): Promise<number> {
  const [cmd, ...args] = argv;
  if (!cmd || cmd === 'help' || cmd === '--help') {
    out(USAGE);
    return cmd ? 0 : 1;
  }
  const config = loadConfig({ ...env, AUTH_MODE: 'multi' });
  const storage = createStorageProvider({ provider: config.storageProvider, dataDir: config.dataDir, maxDocBytes: config.maxCollectionBytes });
  await storage.init();
  const limits = { maxImportBytes: config.maxImportBytes, maxDocBytes: config.maxCollectionBytes };

  switch (cmd) {
    case 'rebuild-index': {
      out(`Index rebuilt: ${await storage.users.rebuildIndex()} user(s).`);
      return 0;
    }
    case 'export-user': {
      const id = await resolveUser(storage, args[0]);
      const file = flag(args, '--out');
      if (!file) throw new Error('Missing --out <file.zip>.');
      await writeFile(path.resolve(file), await exportUser(storage, id));
      out(`Exported ${id} to ${path.resolve(file)}`);
      return 0;
    }
    case 'import-user': {
      const id = await resolveUser(storage, args[0]);
      if (!args[1]) throw new Error('Missing <file.zip>.');
      const strategy = (flag(args, '--strategy') ?? 'skip') as ConflictStrategy;
      if (!STRATEGIES.includes(strategy)) throw new Error(`--strategy must be one of ${STRATEGIES.join(', ')}.`);
      const summary = await importUser(storage, id, new Uint8Array(await readFile(path.resolve(args[1]))), strategy, limits);
      out(JSON.stringify(summary, null, 2));
      return 0;
    }
    case 'migrate-legacy': {
      const id = await resolveUser(storage, args[0]);
      const from = path.resolve(flag(args, '--from') ?? config.dataDir);
      const dryRun = args.includes('--dry-run');
      const marker = path.join(config.dataDir, '_system', 'legacy-migrated.json');
      if (!dryRun && !args.includes('--force')) {
        const done = await readFile(marker, 'utf8').then(() => true, () => false);
        if (done) throw new Error('Legacy data was already migrated (_system/legacy-migrated.json). Use --force to run again (idempotent: existing ids are kept).');
      }
      const report = await migrateLegacy(storage, id, from, { dryRun });
      if (!dryRun) await writeFile(marker, `${JSON.stringify({ schemaVersion: 1, userId: id, migratedAt: new Date().toISOString(), report: { ...report, warnings: report.warnings.length } }, null, 2)}\n`);
      out(`${dryRun ? '[dry run] ' : ''}${JSON.stringify(report, null, 2)}`);
      return 0;
    }
    default:
      out(`Unknown command "${cmd}".\n\n${USAGE}`);
      return 1;
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname;
if (isMain) {
  runCli(process.argv.slice(2)).then(
    (code) => process.exit(code),
    (e) => {
      console.error(`Error: ${(e as Error).message}`);
      process.exit(1);
    },
  );
}
