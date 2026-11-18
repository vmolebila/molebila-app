import { HttpError } from '../fsutil.js';

/** Bump when any on-disk shape changes, and add a step to `STEPS` for the affected kind. */
export const SCHEMA_VERSION = 1;

export type DocKind = 'profile' | 'auth' | 'preferences' | 'workspace' | 'globals' | 'collection' | 'environment' | 'users-index' | 'system';
type Step = (doc: Record<string, any>) => Record<string, any>;

/**
 * `STEPS[kind][n]` upgrades a document from schemaVersion n to n + 1.
 * Example for a future change:  STEPS.profile[1] = (d) => ({ ...d, schemaVersion: 2, locale: 'en' });
 */
export const STEPS: Partial<Record<DocKind, Record<number, Step>>> = {};

/** Upgrade `doc` in memory to the current version. Older versions are migrated, newer ones refused. */
export function migrateDoc(kind: DocKind, doc: unknown, current = SCHEMA_VERSION, steps = STEPS): Record<string, any> {
  if (typeof doc !== 'object' || doc === null || Array.isArray(doc)) throw new HttpError(422, `${kind} file is not a JSON object.`);
  let d = doc as Record<string, any>;
  let v = d.schemaVersion;
  if (!Number.isInteger(v) || v < 1) throw new HttpError(422, `${kind} file has no valid "schemaVersion".`);
  if (v > current) throw new HttpError(422, `${kind} file uses schemaVersion ${v}, newer than this app supports (${current}). Upgrade the app.`);
  while (v < current) {
    const step = steps[kind]?.[v];
    d = step ? step(d) : { ...d, schemaVersion: v + 1 };
    if (d.schemaVersion !== v + 1) throw new HttpError(500, `Migration step ${kind} v${v} did not set schemaVersion.`);
    v += 1;
  }
  return d;
}
