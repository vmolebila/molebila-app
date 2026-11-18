import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { HttpError } from '../fsutil.js';

export const USER_ID_RE = /^usr_[a-f0-9]{20}$/;
/** Same pattern the app already uses for collection/environment ids. */
export const DOC_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const MAX_SLUG = 48;
/** `<slug>--<id>.json`. The slug never contains `--`, so the first `--` is the separator. */
export const DOC_FILE_RE = /^([a-z0-9]+(?:-[a-z0-9]+)*)--([A-Za-z0-9_-]{1,64})\.json$/;

export const newUserId = () => `usr_${randomBytes(10).toString('hex')}`;
export const isUserId = (v: unknown): v is string => typeof v === 'string' && USER_ID_RE.test(v);
export const isDocId = (v: unknown): v is string => typeof v === 'string' && DOC_ID_RE.test(v);

export function assertUserId(v: unknown): asserts v is string {
  if (!isUserId(v)) throw new HttpError(400, 'Invalid user id.');
}
export function assertDocId(v: unknown, what = 'id'): asserts v is string {
  if (!isDocId(v)) throw new HttpError(400, `Invalid ${what}.`);
}

/** Lower-case ASCII slug from a human name (for file names only). */
export function slugify(name: unknown): string {
  const s = String(name ?? '')
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_SLUG)
    .replace(/-+$/g, '');
  return s || 'untitled';
}

export const docFileName = (slug: string, id: string) => `${slug}--${id}.json`;

export function parseDocFileName(name: string): { slug: string; id: string } | null {
  const m = DOC_FILE_RE.exec(name);
  return m ? { slug: m[1], id: m[2] } : null;
}

/** Join `segments` under `root` and refuse any result that escapes it. */
export function resolveInside(root: string, ...segments: string[]): string {
  const base = path.resolve(root);
  const target = path.resolve(base, ...segments);
  if (target !== base && !target.startsWith(base + path.sep)) throw new HttpError(400, 'Path escapes the data folder.');
  return target;
}
