import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import type { ImportUploadFile } from '../shared/litedba.js';

export const FIXTURES = path.resolve('tests/fixtures/dbeaver');
/** Every fake secret that appears in the fixtures. None of them may ever show up in output or storage. */
export const FAKE_SECRETS = ['fake-pass-in-datasources', 'fake-pass-prop', 'fake-pass-ssh', 'fake-pass-credentials'];

/** Files under a fixture folder, keyed by `/`-relative path. */
export function readTree(rel: string, prefix = ''): Record<string, Uint8Array> {
  const root = path.join(FIXTURES, rel);
  const out: Record<string, Uint8Array> = {};
  const walk = (dir: string) => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) walk(p);
      else out[prefix + path.relative(root, p).split(path.sep).join('/')] = new Uint8Array(readFileSync(p));
    }
  };
  walk(root);
  return out;
}
export const upload = (name: string, bytes: Uint8Array | string): ImportUploadFile => ({
  name,
  base64: Buffer.from(typeof bytes === 'string' ? strToU8(bytes) : bytes).toString('base64'),
});
export const fixtureText = (rel: string) => readFileSync(path.join(FIXTURES, rel), 'utf8');

/** A zipped DBeaver workspace with two projects plus unrelated workspace files. */
export const workspaceZip = () =>
  zipSync({
    ...readTree('Shop', 'workspace6/Shop/'),
    ...readTree('Analytics', 'workspace6/Analytics/'),
    'workspace6/.metadata/dbeaver.log': strToU8('log line'),
    '__MACOSX/workspace6/Shop/.dbeaver/._data-sources.json': strToU8('junk'),
  });
/** A `.dbp` export: project files at the archive root and a meta.xml naming the project. */
export const dbpArchive = () => zipSync({ ...readTree('Shop'), 'meta.xml': new Uint8Array(readFileSync(path.join(FIXTURES, 'meta.xml'))) });
/** Entry names that try to escape. */
export const traversalZip = () =>
  zipSync({
    '../evil/.dbeaver/data-sources.json': strToU8('{"connections":{}}'),
    '/abs/.dbeaver/data-sources.json': strToU8('{"connections":{}}'),
    ...readTree('Analytics', 'ok/'),
  });
