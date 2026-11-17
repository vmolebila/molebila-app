import { randomUUID } from 'node:crypto';

export const SCHEMA_V21 = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const SCHEMA_RE = /^https?:\/\/schema\.getpostman\.com\/json\/collection\/v2\.[01]\.\d+\/collection\.json$/;
const MAX_DEPTH = 40;
const MAX_ITEMS = 20000;

export const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
export const isValidId = (id: unknown): id is string => typeof id === 'string' && ID_RE.test(id);
export const newId = () => randomUUID();

type Obj = Record<string, any>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export type ValidationResult = { ok: true; collection: Obj } | { ok: false; error: string };

/**
 * Validate a Postman Collection v2.0/v2.1 document and normalise it to v2.1.
 * Unknown fields are preserved. Items without `id` receive one (allowed by the schema).
 */
export function validateCollection(input: unknown): ValidationResult {
  if (!isObj(input)) return { ok: false, error: 'The file is not a JSON object. A Postman collection must be a JSON object.' };
  if (!isObj(input.info)) return { ok: false, error: 'Missing "info" section. This does not look like a Postman collection.' };
  const info = input.info;
  if (typeof info.name !== 'string' || !info.name.trim()) return { ok: false, error: 'Collection "info.name" is missing or empty.' };
  if (typeof info.schema !== 'string') return { ok: false, error: 'Missing "info.schema". Only Postman Collection v2.0 and v2.1 are supported.' };
  if (!SCHEMA_RE.test(info.schema)) {
    return { ok: false, error: `Unsupported collection schema "${info.schema}". Only Postman Collection v2.0 and v2.1 are supported.` };
  }
  if (!Array.isArray(input.item)) return { ok: false, error: 'Collection "item" must be an array.' };
  if (input.variable !== undefined && !Array.isArray(input.variable)) return { ok: false, error: 'Collection "variable" must be an array.' };

  let count = 0;
  const walk = (items: unknown[], depth: number, path: string): string | null => {
    if (depth > MAX_DEPTH) return 'Folders are nested too deeply.';
    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const here = `${path}[${i}]`;
      if (++count > MAX_ITEMS) return 'Collection has too many items.';
      if (!isObj(it)) return `Item ${here} is not an object.`;
      if (it.name !== undefined && typeof it.name !== 'string') return `Item ${here} has a non-string "name".`;
      if (Array.isArray(it.item)) {
        const err = walk(it.item, depth + 1, `${here}.item`);
        if (err) return err;
      } else if (it.request !== undefined) {
        if (typeof it.request !== 'string' && !isObj(it.request)) return `Item ${here} has an invalid "request".`;
      } else {
        return `Item ${here} ("${it.name ?? 'unnamed'}") is neither a folder nor a request.`;
      }
    }
    return null;
  };
  const err = walk(input.item, 0, 'item');
  if (err) return { ok: false, error: err };

  const collection = structuredClone(input) as Obj;
  collection.info.schema = SCHEMA_V21;
  const assign = (items: Obj[]) => {
    for (const it of items) {
      if (typeof it.id !== 'string' || !it.id) it.id = newId();
      if (typeof it.name !== 'string') it.name = 'Untitled';
      if (typeof it.request === 'string') it.request = { method: 'GET', url: { raw: it.request } };
      if (Array.isArray(it.item)) assign(it.item);
    }
  };
  assign(collection.item);
  return { ok: true, collection };
}

export function makeCollection(name: string): Obj {
  return { info: { _postman_id: newId(), name, schema: SCHEMA_V21 }, item: [], variable: [] };
}
