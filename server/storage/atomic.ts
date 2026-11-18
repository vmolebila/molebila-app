import { randomBytes } from 'node:crypto';
import { mkdir, open, rename, rm } from 'node:fs/promises';
import path from 'node:path';

/**
 * Write `text` to `file` atomically: temp file in the same folder, fsync, rename over the target.
 * A crash leaves either the old file or the new one, never a partial file.
 */
export async function atomicWriteFile(file: string, text: string, mode = 0o600): Promise<void> {
  const dir = path.dirname(file);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const tmp = path.join(dir, `.${path.basename(file)}.${randomBytes(6).toString('hex')}.tmp`);
  try {
    const fh = await open(tmp, 'w', mode);
    try {
      await fh.writeFile(text, 'utf8');
      await fh.sync();
    } finally {
      await fh.close();
    }
    await rename(tmp, file);
  } catch (e) {
    await rm(tmp, { force: true });
    throw e;
  }
}

/** Pretty JSON (2 spaces) with a trailing newline. */
export const toJsonText = (data: unknown): string => `${JSON.stringify(data, null, 2)}\n`;
