import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);

/** Resolve `<dir>/<id>.json`, refusing anything that is not a plain id inside `dir`. */
export function safeJsonFile(dir: string, id: string): string {
  if (!isValidId(id)) throw new HttpError(400, 'Invalid id.');
  const root = path.resolve(dir);
  const file = path.resolve(root, `${id}.json`);
  if (path.dirname(file) !== root) throw new HttpError(400, 'Invalid id.');
  return file;
}

/** Write JSON atomically: temp file in the same directory, then rename over the target. */
export async function atomicWriteJson(file: string, data: unknown): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    await writeFile(tmp, typeof data === 'string' ? data : JSON.stringify(data, null, 2), 'utf8');
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}
