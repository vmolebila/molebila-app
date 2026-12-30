import { beforeEach, describe, expect, it } from 'vitest';
import { restoreTabs, saveTabs } from '../src/lib/liteDbaTabs';
import type { SqlTab } from '../src/components/litedba/SqlEditorPane';
const store = new Map<string, string>();
let full = false;
beforeEach(() => {
  store.clear();
  full = false;
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (full) throw new Error('QuotaExceededError');
      store.set(k, v);
    },
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});
const tab = (id: string, sql: string, extra: Partial<SqlTab> = {}): SqlTab => ({ id, title: `Query ${id}`, connectionId: 'c1', sql, ...extra });
describe('Lite DBA tabs autosave', () => {
  it('nothing saved yet', () => {
    expect(restoreTabs('p1')).toBeNull();
  });
  it('round trip: sql, connection, database, script and the active tab', () => {
    const t = [tab('a', 'SELECT 1'), tab('b', 'SELECT * FROM users', { database: 'shop', scriptId: 's1', dirty: true }), tab('c', '', { connectionId: null })];
    expect(saveTabs('p1', t, 'b', 1700000000000)).toBe(1700000000000);
    const r = restoreTabs('p1')!;
    expect(r.activeTabId).toBe('b');
    expect(r.savedAt).toBe(1700000000000);
    expect(r.tabs).toEqual(t);
  });
  it('projects are kept apart', () => {
    saveTabs('p1', [tab('a', 'one')], 'a');
    saveTabs('p2', [tab('x', 'two')], 'x');
    expect(restoreTabs('p1')!.tabs[0].sql).toBe('one');
    expect(restoreTabs('p2')!.tabs[0].sql).toBe('two');
  });
  it('a full or unavailable storage is reported as null and does not throw', () => {
    full = true;
    expect(saveTabs('p1', [tab('a', 'x')], 'a')).toBeNull();
  });
  it('damaged or odd data is ignored: bad json, wrong version, duplicate ids, missing fields, unknown active tab', () => {
    store.set('molebila.litedba.tabs.v1.p1', '{nope');
    expect(restoreTabs('p1')).toBeNull();
    store.set('molebila.litedba.tabs.v1.p1', JSON.stringify({ v: 2, tabs: [] }));
    expect(restoreTabs('p1')).toBeNull();
    store.set('molebila.litedba.tabs.v1.p1', JSON.stringify({ v: 1, activeTabId: 'zzz', savedAt: 5, tabs: [{ id: 'a', sql: 'x' }, { id: 'a', sql: 'dup' }, { sql: 'no id' }, 7, { id: 'b', title: 5, sql: 9, connectionId: 3 }] }));
    const r = restoreTabs('p1')!;
    expect(r.tabs.map((t) => t.id)).toEqual(['a', 'b']);
    expect(r.tabs[0]).toMatchObject({ title: 'Query 1', sql: 'x', connectionId: null });
    expect(r.tabs[1]).toMatchObject({ sql: '', connectionId: null });
    expect(r.activeTabId).toBe('a'); // unknown active tab -> the first one
    store.set('molebila.litedba.tabs.v1.p1', JSON.stringify({ v: 1, tabs: [] }));
    expect(restoreTabs('p1')).toBeNull();
  });
  it('limits: at most 30 tabs and 500,000 characters of SQL per tab', () => {
    const many = Array.from({ length: 40 }, (_, i) => tab(`t${i}`, 'x'));
    saveTabs('p1', many, 't0');
    expect(restoreTabs('p1')!.tabs).toHaveLength(30);
    saveTabs('p1', [tab('big', 'y'.repeat(600_000))], 'big');
    expect(restoreTabs('p1')!.tabs[0].sql).toHaveLength(500_000);
  });
});
