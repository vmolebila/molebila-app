import { rmSync } from 'node:fs';
import path from 'node:path';
import { strToU8, zipSync } from 'fflate';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { parseJdbcUrl } from '../server/litedba/import/dbeaver/jdbcUrl.js';
import { driverOf, mapConnection, rgbToHex, sanitize } from '../server/litedba/import/dbeaver/map.js';
import { parseProject } from '../server/litedba/import/dbeaver/parse.js';
import { buildPlan } from '../server/litedba/import/dbeaver/plan.js';
import { LIMITS, metaXmlProjectNames, readInput, safeEntryName } from '../server/litedba/import/dbeaver/readInput.js';
import { LiteDbaJsonStore } from '../server/litedba/storage/jsonStore.js';
import { dbpArchive, FAKE_SECRETS, fixtureText, readTree, traversalZip, upload, workspaceZip } from './dbeaverFixtures.js';

const noSecrets = (v: unknown) => {
  const s = JSON.stringify(v);
  for (const secret of FAKE_SECRETS) expect(s).not.toContain(secret);
};
const shopProject = () => {
  const { projects } = readInput([upload('ws.zip', workspaceZip())]);
  return parseProject(projects.find((p) => p.name === 'Shop')!);
};

describe('readInput', () => {
  it('finds every project in a zipped workspace and reads only allow-listed files', () => {
    const { projects, ignored } = readInput([upload('workspace.zip', workspaceZip())]);
    expect(projects.map((p) => p.name).sort()).toEqual(['Analytics', 'Shop']);
    const shop = projects.find((p) => p.name === 'Shop')!;
    expect([...shop.files.keys()].sort()).toEqual([
      '.dbeaver/data-sources-2.json',
      '.dbeaver/data-sources.json',
      '.dbeaver/project-metadata.json',
      'Scripts/hello.sql',
      'Scripts/reports/daily.sql',
    ]);
    expect(ignored.join('\n')).toMatch(/credentials-config\.json \(passwords are not imported\)/);
    // The credentials file itself is never decompressed.
    expect([...shop.files.values()].join('')).not.toContain('fake-pass-credentials');
  });

  it('reads a .dbp export and takes the project name from meta.xml', () => {
    const { projects } = readInput([upload('export.dbp', dbpArchive())]);
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('Shop & Co');
    expect(projects[0].files.has('Scripts/reports/daily.sql')).toBe(true);
  });

  it('accepts loose data-sources*.json + project-metadata.json as one project, detected by content', () => {
    const { projects, ignored } = readInput([
      upload('data-sources.json', fixtureText('Shop/.dbeaver/data-sources.json')),
      upload('data-sources-2.json', fixtureText('Shop/.dbeaver/data-sources-2.json')),
      upload('project-metadata.json', fixtureText('Shop/.dbeaver/project-metadata.json')),
      upload('credentials-config.json', 'fake-pass-credentials'),
      upload('renamed.txt', fixtureText('Analytics/.dbeaver/data-sources.json')),
    ]);
    expect(projects).toHaveLength(1);
    expect(projects[0].name).toBe('DBeaver');
    expect(projects[0].files.size).toBe(4);
    expect(ignored[0]).toMatch(/credentials-config\.json/);
    expect(parseProject(projects[0]).connections.length).toBe(6);
  });

  it('rejects files that are not DBeaver projects', () => {
    expect(() => readInput([upload('x.json', '{"hello":1}')])).toThrow(/Not a DBeaver project file: x.json/);
    expect(() => readInput([upload('x.txt', 'plain text')])).toThrow(/Not a DBeaver project file/);
    expect(() => readInput([upload('x.zip', zipSync({ 'a.txt': strToU8('a') }))])).toThrow(/no \.dbeaver/);
    expect(() => readInput([upload('broken.zip', new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3]))])).toThrow(/not a valid zip/);
    expect(() => readInput([])).toThrow(/No files/);
  });

  it('drops traversal and absolute entry names and never uses them as paths', () => {
    const { projects, ignored } = readInput([upload('t.zip', traversalZip())]);
    expect(projects.map((p) => p.name)).toEqual(['ok']);
    expect(ignored.filter((i) => i.includes('unsafe path'))).toHaveLength(2);
    expect(safeEntryName('a/../../b')).toBeNull();
    expect(safeEntryName('C:\\x')).toBeNull();
    expect(safeEntryName('a\\b\\.dbeaver\\x.json')).toBe('a/b/.dbeaver/x.json');
  });

  it('enforces upload, entry count, unpacked and per-file limits', () => {
    const zip = workspaceZip();
    expect(() => readInput([upload('ws.zip', zip)], { ...LIMITS, maxUploadBytes: 100 })).toThrow(/larger than/);
    expect(() => readInput([upload('ws.zip', zip)], { ...LIMITS, maxEntries: 3 })).toThrow(/more than 3 entries/);
    expect(() => readInput([upload('ws.zip', zip)], { ...LIMITS, maxUnpackedBytes: 500 })).toThrow(/when unpacked/);
    expect(() => readInput([upload('ws.zip', zip)], { ...LIMITS, maxFileBytes: 100 })).toThrow(/larger than/);
    // A highly compressible bomb is refused before it is inflated.
    const bomb = zipSync({ 'p/.dbeaver/data-sources.json': new Uint8Array(LIMITS.maxFileBytes + 1) });
    expect(bomb.length).toBeLessThan(100_000);
    expect(() => readInput([upload('bomb.zip', bomb)])).toThrow(/larger than 10 MB/);
  });

  it('meta.xml reader decodes only the predefined entities', () => {
    expect(metaXmlProjectNames('<!DOCTYPE x [<!ENTITY e "boom">]><project name="A &amp; &e;"/><project  name="B"/>')).toEqual(['A & &e;', 'B']);
  });
});

describe('parseProject', () => {
  it('merges split data-sources files, normalises folders and links scripts', () => {
    const p = shopProject();
    expect(p.connections.map((c) => c.id).sort()).toEqual(['mariaDB-bad-url', 'mysql8-orders', 'oracle-legacy', 'postgres-jdbc-shop-main', 'sqlite-local']);
    expect(p.folders).toEqual(['Local', 'Prod', 'Prod/EU']);
    expect(p.types['staging-custom']).toMatchObject({ color: '120,200,80', confirmExecute: true });
    expect(p.scripts).toEqual([
      { path: 'hello.sql', sql: 'SELECT 1;\n' },
      { path: 'reports/daily.sql', sql: expect.stringContaining('FROM orders'), datasourceId: 'postgres-jdbc-shop-main' },
    ]);
    expect(p.warnings.join('\n')).toMatch(/hello\.sql" refers to a connection that is not in the file/);
  });

  it('names the file on invalid JSON', () => {
    expect(() => parseProject({ name: 'X', files: new Map([['.dbeaver/data-sources.json', '{bad']]) })).toThrow(/data-sources\.json: invalid JSON/);
  });

  it('normalises legacy folder keys with a separate parent', () => {
    const p = parseProject({ name: 'X', files: new Map([['.dbeaver/data-sources.json', JSON.stringify({ folders: { Child: { parent: 'Top' } }, connections: {} })]]) });
    expect(p.folders).toEqual(['Top', 'Top/Child']);
  });
});

describe('mapConnection', () => {
  const p = shopProject();
  const m = (id: string) => mapConnection(p.connections.find((c) => c.id === id)!, p.types);

  it('maps PostgreSQL with env, colour, flags, SSH, SSL and properties; never a password', () => {
    const r = m('postgres-jdbc-shop-main');
    expect(r.folderPath).toBe('Prod/EU');
    expect(r.input).toMatchObject({
      name: 'Shop PG (EU)', driver: 'postgresql', originalDriver: 'postgresql/postgres-jdbc', envType: 'prod', color: '#f79f81',
      confirmBeforeWrite: true, readOnly: true, host: 'pg.eu.internal', port: 5433, database: 'shop', disabled: false,
      ssl: { mode: 'verify-full' },
      ssh: { enabled: true, host: 'bastion.eu', port: 2222, username: '', authMethod: 'privateKey' },
      properties: { '@dbeaver-show-non-default-db@': 'true', ApplicationName: 'molebila-test' },
    });
    expect(r.input.password).toBeUndefined();
    expect(r.input.username).toBeUndefined();
    expect(r.warnings.join('\n')).toMatch(/SSH private key again/);
    expect(r.warnings.join('\n')).toMatch(/SSL certificate files again/);
    expect(r.warnings.join('\n')).toMatch(/Username is not in the file/);
    expect(r.input.raw).toBeTruthy();
    noSecrets(r);
  });

  it('maps a URL-configured MySQL connection and a custom connection type', () => {
    expect(m('mysql8-orders').input).toMatchObject({ driver: 'mysql', host: 'orders.db', port: 3307, database: 'orders', username: 'orders_ro', envType: 'prod', color: '#78c850', confirmBeforeWrite: true });
  });

  it('maps SQLite with the file path as database', () => {
    expect(m('sqlite-local').input).toMatchObject({ driver: 'sqlite', database: '/tmp/cache.sqlite', envType: 'dev', color: '#ffffff' });
    expect(m('sqlite-local').input.host).toBeUndefined();
  });

  it('imports unsupported drivers and unreadable URLs as disabled', () => {
    expect(m('oracle-legacy').input).toMatchObject({ driver: 'unsupported', disabled: true, originalDriver: 'oracle/oracle_thin', host: 'ora.internal', port: 1521, database: 'ORCL' });
    expect(m('mariaDB-bad-url').input).toMatchObject({ driver: 'mysql', disabled: true });
    expect(m('mariaDB-bad-url').warnings.join()).toMatch(/Could not read JDBC URL/);
  });

  it('helpers', () => {
    expect(driverOf('generic', 'sqlite_jdbc')).toBe('sqlite');
    expect(driverOf('mssql', 'x')).toBe('unsupported');
    expect(rgbToHex('0,128,255')).toBe('#0080ff');
    expect(rgbToHex('300,0,0')).toBeUndefined();
    expect(sanitize({ a: 1, password: 'x', nested: [{ sshPassphrase: 'y', ok: true }] })).toEqual({ a: 1, nested: [{ ok: true }] });
    expect(parseJdbcUrl('jdbc:postgresql://[::1]:5432/db%20x?ssl=true', 'postgresql')).toEqual({ host: '::1', port: 5432, database: 'db x' });
    expect(parseJdbcUrl('jdbc:mariadb://h/db', 'mysql')).toEqual({ host: 'h', database: 'db' });
    expect(parseJdbcUrl('jdbc:mysql://h1,h2/db', 'mysql')).toBeNull();
    expect(parseJdbcUrl('jdbc:sqlite:/a/b.db', 'sqlite')).toEqual({ database: '/a/b.db' });
  });
});

describe('buildPlan', () => {
  let dir: string;
  beforeEach(() => {
    dir = workspaceTmp('litedba-plan-');
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('plans new projects with suffixes on name clashes and a stable hash; writes nothing', async () => {
    const store = new LiteDbaJsonStore(dir);
    await store.createProject('Shop');
    const input = readInput([upload('ws.zip', workspaceZip())]);
    const projects = input.projects.map(parseProject);
    const before = store.listProjects().length;
    const plan = buildPlan(store, projects, input.ignored);
    expect(store.listProjects().length).toBe(before);
    const shop = plan.projects.find((p) => p.dbeaverName === 'Shop')!;
    expect(shop.target).toEqual({ kind: 'new', name: 'Shop (DBeaver)' });
    expect(shop.connections.every((c) => c.kind === 'create')).toBe(true);
    expect(shop.folders).toEqual(['Local', 'Prod', 'Prod/EU']);
    expect(shop.scripts.map((s) => s.kind)).toEqual(['create', 'create']);
    expect(buildPlan(store, projects, input.ignored).planHash).toBe(plan.planHash);
    noSecrets(plan);
  });

  it('readTree helper sanity', () => {
    expect(Object.keys(readTree('Analytics'))).toEqual(['.dbeaver/data-sources.json']);
  });
});
