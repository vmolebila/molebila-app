import { stat } from 'node:fs/promises';
import path from 'node:path';
import { CollectionStore } from './collections.js';
import { EnvironmentStore } from './environments.js';
import { SettingsStore, defaults as defaultSettings } from './settings.js';
import type { BatchOp, Obj, StorageProvider } from './storage/types.js';
import { WorkspaceStore } from './workspace.js';

export interface LegacyReport {
  collections: number;
  environments: number;
  globals: boolean;
  settings: 'applied' | 'kept' | 'absent';
  workspace: 'copied' | 'kept' | 'absent';
  warnings: string[];
}

const has = (p: string) => stat(p).then(() => true, () => false);

/**
 * One-time copy of the pre-accounts layout (`<root>/collections`, `environments`, `settings.json`,
 * `workspace.json`) into one user's folder. Idempotent ("skip" semantics: existing ids are kept) and
 * non-destructive: the legacy files are left in place. It reads them with the original stores, so the
 * legacy validation rules apply. (A corrupt legacy workspace.json is set aside as .bak by WorkspaceStore.)
 */
export async function migrateLegacy(storage: StorageProvider, userId: string, legacyRoot: string, opts: { dryRun?: boolean } = {}): Promise<LegacyReport> {
  const root = path.resolve(legacyRoot);
  const report: LegacyReport = { collections: 0, environments: 0, globals: false, settings: 'absent', workspace: 'absent', warnings: [] };
  const ops: BatchOp[] = [];

  if (await has(path.join(root, 'collections'))) {
    const { collections, warnings } = await new CollectionStore(path.join(root, 'collections')).list();
    report.warnings.push(...warnings);
    for (const c of collections) {
      const id = c.info._postman_id as string;
      if (await storage.collections.exists(userId, id)) continue;
      ops.push({ kind: 'collection', op: 'put', id, name: String(c.info.name), doc: c });
      report.collections += 1;
    }
  }
  if (await has(path.join(root, 'environments'))) {
    const envStore = new EnvironmentStore(path.join(root, 'environments'));
    const { environments, warnings } = await envStore.list();
    report.warnings.push(...warnings);
    for (const e of environments) {
      if (await storage.environments.exists(userId, e.id)) continue;
      ops.push({ kind: 'environment', op: 'put', id: e.id, name: String(e.name), doc: e });
      report.environments += 1;
    }
    if (await has(path.join(root, 'environments', 'globals.json'))) {
      const g = await envStore.getGlobals();
      if (!(await storage.environments.getGlobals(userId)) && !g.warning) {
        ops.push({ kind: 'globals', op: 'put', doc: g });
        report.globals = true;
      }
    }
  }
  if (await has(path.join(root, 'settings.json'))) {
    // Only replace preferences the user never changed.
    const current = await storage.preferences.get(userId);
    const untouched = !current || JSON.stringify(current) === JSON.stringify(defaultSettings()) || Object.keys(current).length === 0;
    if (untouched) {
      ops.push({ kind: 'preferences', op: 'put', doc: (await new SettingsStore(path.join(root, 'settings.json')).get()) as unknown as Obj });
      report.settings = 'applied';
    } else report.settings = 'kept';
  }
  if (ops.length && !opts.dryRun) await storage.applyBatch(userId, ops);

  if (await has(path.join(root, 'workspace.json'))) {
    if (await storage.workspace.get(userId)) report.workspace = 'kept';
    else {
      const { snapshot, notice } = await new WorkspaceStore(path.join(root, 'workspace.json')).read();
      if (notice) report.warnings.push(notice);
      if (snapshot) {
        if (!opts.dryRun) await storage.workspace.put(userId, snapshot as unknown as Obj);
        report.workspace = 'copied';
      }
    }
  }
  return report;
}
