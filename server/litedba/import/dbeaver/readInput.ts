import { strFromU8, unzipSync } from 'fflate';
import type { ImportUploadFile } from '../../../../shared/litedba.js';
import { HttpError } from '../../../fsutil.js';

export const LIMITS = {
  /** Total decoded size of all uploaded files. */
  maxUploadBytes: 25 * 1024 * 1024,
  /** Total uncompressed size of the entries that are read from archives. */
  maxUnpackedBytes: 100 * 1024 * 1024,
  maxEntries: 10_000,
  /** One JSON or SQL file. */
  maxFileBytes: 10 * 1024 * 1024,
};
export type Limits = typeof LIMITS;

/** One DBeaver project: file contents keyed by path relative to the project root. */
export interface RawProject {
  name: string;
  files: Map<string, string>;
}
export interface InputResult {
  projects: RawProject[];
  ignored: string[];
  /** Project names found in a .dbp meta.xml. */
}

const DATA_SOURCES = /^\.dbeaver\/data-sources[^/]*\.json$/;
const METADATA = /^\.dbeaver\/project-(metadata|settings)\.json$/;
const ALLOWED_IN_ARCHIVE = [
  /(^|\/)\.dbeaver\/data-sources[^/]*\.json$/,
  /(^|\/)\.dbeaver\/project-(metadata|settings)\.json$/,
  /(^|\/)meta\.xml$/,
  /(^|\/)Scripts\/.+\.sql$/,
];
const CREDENTIALS = /(^|\/)credentials-config\.json$/;
export const isProjectFile = (rel: string) => DATA_SOURCES.test(rel) || METADATA.test(rel) || /^Scripts\/.+\.sql$/.test(rel);

const tooLarge = (what: string) => new HttpError(413, what);
const MB = (n: number) => `${Math.round(n / 1024 / 1024)} MB`;

/** `/`-separated, or null when the name could escape (traversal, absolute, drive letter, NUL). */
export function safeEntryName(name: string): string | null {
  const n = name.replace(/\\/g, '/');
  if (n.includes('\0') || n.startsWith('/') || /^[A-Za-z]:/.test(n)) return null;
  const parts = n.split('/');
  if (parts.some((p) => p === '..')) return null;
  return parts.filter((p) => p !== '' && p !== '.').join('/');
}

const decode = (bytes: Uint8Array) => strFromU8(bytes).replace(/^\uFEFF/, '');
const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
const baseName = (n: string) => n.replace(/\\/g, '/').split('/').pop() ?? n;
const stripExt = (n: string) => baseName(n).replace(/\.(zip|dbp|json)$/i, '');

/** Project names from a .dbp `meta.xml`. A regex over attributes: no XML parser, no DTD, no entities beyond the 5 predefined ones. */
export function metaXmlProjectNames(xml: string): string[] {
  const unescape = (s: string) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_m, e: string) => ({ lt: '<', gt: '>', quot: '"', apos: "'", amp: '&' })[e]!);
  const out: string[] = [];
  for (const m of xml.matchAll(/<project\b[^>]*?\bname\s*=\s*"([^"]*)"/g)) if (m[1].trim()) out.push(unescape(m[1].trim()));
  return out;
}

function readArchive(upload: string, bytes: Uint8Array, limits: Limits, ignored: string[]): RawProject[] {
  let count = 0;
  let total = 0;
  let limitError: HttpError | null = null;
  let entries: Record<string, Uint8Array>;
  try {
    entries = unzipSync(bytes, {
      filter: (f) => {
        if (f.name.endsWith('/')) return false;
        count += 1;
        if (count > limits.maxEntries) {
          limitError = tooLarge(`${upload}: the archive has more than ${limits.maxEntries} entries.`);
          throw limitError;
        }
        const name = safeEntryName(f.name);
        if (name === null) {
          ignored.push(`${upload}: ${f.name} (unsafe path)`);
          return false;
        }
        if (name.startsWith('__MACOSX/')) return false;
        if (CREDENTIALS.test(name)) {
          ignored.push(`${upload}: ${name} (passwords are not imported)`);
          return false;
        }
        if (!ALLOWED_IN_ARCHIVE.some((r) => r.test(name))) return false;
        if (f.originalSize > limits.maxFileBytes) {
          limitError = tooLarge(`${upload}: ${name} is larger than ${MB(limits.maxFileBytes)}.`);
          throw limitError;
        }
        total += f.originalSize;
        if (total > limits.maxUnpackedBytes) {
          limitError = tooLarge(`${upload}: the archive is larger than ${MB(limits.maxUnpackedBytes)} when unpacked.`);
          throw limitError;
        }
        return true;
      },
    });
  } catch (e) {
    if (limitError) throw limitError;
    throw new HttpError(400, `${upload}: not a valid zip archive (${(e as Error).message}).`);
  }
  const texts = new Map<string, string>();
  for (const [rawName, data] of Object.entries(entries)) {
    const name = safeEntryName(rawName);
    // The declared size can lie; check the real size too.
    if (data.length > limits.maxFileBytes) throw tooLarge(`${upload}: ${name} is larger than ${MB(limits.maxFileBytes)}.`);
    if (name) texts.set(name, decode(data));
  }
  // Project roots: folders that contain `.dbeaver/`.
  const roots = new Set<string>();
  for (const n of texts.keys()) {
    const i = n.lastIndexOf('.dbeaver/');
    if (i >= 0 && (i === 0 || n[i - 1] === '/')) roots.add(n.slice(0, i));
  }
  const metaNames = [...texts.entries()].filter(([n]) => /(^|\/)meta\.xml$/.test(n)).flatMap(([, x]) => metaXmlProjectNames(x));
  const sortedRoots = [...roots].sort((a, b) => b.length - a.length); // longest first
  const projects = new Map<string, RawProject>();
  for (const root of roots) {
    const folder = root.replace(/\/$/, '').split('/').pop() ?? '';
    const fromMeta = metaNames.find((m) => m.toLowerCase() === folder.toLowerCase());
    const name = fromMeta ?? (folder || (metaNames.length === 1 ? metaNames[0] : stripExt(upload) || 'DBeaver'));
    projects.set(root, { name, files: new Map() });
  }
  for (const [n, text] of texts) {
    if (/(^|\/)meta\.xml$/.test(n)) continue;
    const root = sortedRoots.find((r) => n.startsWith(r) && isProjectFile(n.slice(r.length)));
    if (root === undefined) {
      ignored.push(`${upload}: ${n} (not inside a DBeaver project)`);
      continue;
    }
    projects.get(root)!.files.set(n.slice(root.length), text);
  }
  if (projects.size === 0) throw new HttpError(400, `Not a DBeaver project file: ${upload} (no .dbeaver/data-sources.json inside).`);
  return [...projects.values()];
}

/**
 * Turn uploads into DBeaver projects. Archives (zip / .dbp) are detected by magic bytes, JSON by content.
 * Loose JSON uploads (data-sources*.json + optional project-metadata.json) form one project named "DBeaver".
 * Only allow-listed archive entries are decompressed; `credentials-config.json` is never read.
 */
export function readInput(files: ImportUploadFile[], limits: Limits = LIMITS): InputResult {
  if (!Array.isArray(files) || files.length === 0) throw new HttpError(400, 'No files uploaded.');
  const ignored: string[] = [];
  const projects: RawProject[] = [];
  const loose: RawProject = { name: 'DBeaver', files: new Map() };
  let uploaded = 0;
  const decoded = files.map((f) => {
    if (typeof f?.name !== 'string' || typeof f?.base64 !== 'string') throw new HttpError(400, 'Each file needs a name and base64 content.');
    // Credentials are skipped before decoding.
    if (CREDENTIALS.test(baseName(f.name))) {
      ignored.push(`${baseName(f.name)} (passwords are not imported)`);
      return null;
    }
    uploaded += Math.floor((f.base64.length * 3) / 4);
    if (uploaded > limits.maxUploadBytes) throw tooLarge(`The upload is larger than ${MB(limits.maxUploadBytes)}.`);
    return { name: baseName(f.name), bytes: new Uint8Array(Buffer.from(f.base64, 'base64')) };
  });
  for (const f of decoded) {
    if (!f) continue;
    if (isZip(f.bytes)) {
      projects.push(...readArchive(f.name, f.bytes, limits, ignored));
      continue;
    }
    if (f.bytes.length > limits.maxFileBytes) throw tooLarge(`${f.name} is larger than ${MB(limits.maxFileBytes)}.`);
    const text = decode(f.bytes);
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      throw new HttpError(400, `Not a DBeaver project file: ${f.name}`);
    }
    const obj = json && typeof json === 'object' && !Array.isArray(json) ? (json as Record<string, unknown>) : null;
    if (obj && obj.connections && typeof obj.connections === 'object') {
      let key = /^data-sources[^/]*\.json$/.test(f.name) ? f.name : 'data-sources.json';
      for (let i = 2; loose.files.has(`.dbeaver/${key}`); i++) key = `data-sources-upload${i}.json`;
      loose.files.set(`.dbeaver/${key}`, text);
    } else if (obj && /^project-(metadata|settings)\.json$/.test(f.name)) {
      loose.files.set(`.dbeaver/${f.name}`, text);
    } else {
      throw new HttpError(400, `Not a DBeaver project file: ${f.name}`);
    }
  }
  if (loose.files.size > 0) {
    if (![...loose.files.keys()].some((k) => DATA_SOURCES.test(k))) throw new HttpError(400, 'project-metadata.json needs a data-sources.json in the same upload.');
    projects.push(loose);
  }
  if (projects.length === 0) throw new HttpError(400, 'No DBeaver project found in the upload.');
  // Same project name twice (e.g. two uploads): keep both, make names unique.
  const seen = new Map<string, number>();
  for (const p of projects) {
    const n = (seen.get(p.name) ?? 0) + 1;
    seen.set(p.name, n);
    if (n > 1) p.name = `${p.name} ${n}`;
  }
  return { projects, ignored };
}
