import { mkdirSync, mkdtempSync } from 'node:fs';
import path from 'node:path';

/** Temp folder inside the workspace (`.tmp-tests/`, git-ignored) instead of the OS temp folder. */
export function workspaceTmp(prefix: string): string {
  const root = path.resolve('.tmp-tests');
  mkdirSync(root, { recursive: true });
  return mkdtempSync(path.join(root, prefix));
}
