import { beforeEach, describe, expect, it } from 'vitest';
import type { ConnectionFolder } from '../shared/litedba';
import { folderChain, readNav, writeNav } from '../src/lib/liteDbaNavState';
const store = new Map<string, string>();
beforeEach(() => {
  store.clear();
  (globalThis as unknown as { localStorage: Storage }).localStorage = {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  } as Storage;
});
const f = (id: string, parentId: string | null): ConnectionFolder => ({ id, name: id, parentId, sortOrder: 0 }) as ConnectionFolder;
describe('Lite DBA sidebar memory', () => {
  it('starts collapsed with no connection', () => {
    expect(readNav('p1')).toEqual({ openFolders: [], connectionId: null });
  });
  it('remembers open folders and the connection per project, and a patch keeps the other field', () => {
    writeNav('p1', { openFolders: ['a', 'b'] });
    writeNav('p1', { connectionId: 'c9' });
    writeNav('p2', { openFolders: ['z'] });
    expect(readNav('p1')).toEqual({ openFolders: ['a', 'b'], connectionId: 'c9' });
    expect(readNav('p2')).toEqual({ openFolders: ['z'], connectionId: null });
  });
  it('ignores damaged storage', () => {
    store.set('molebila.litedba.nav.v1.p1', '{nope');
    expect(readNav('p1')).toEqual({ openFolders: [], connectionId: null });
    store.set('molebila.litedba.nav.v1.p1', JSON.stringify({ openFolders: [1, 'ok', null], connectionId: 5 }));
    expect(readNav('p1')).toEqual({ openFolders: ['ok'], connectionId: null });
  });
  it('folderChain lists a folder and all its parents, and survives cycles and unknown ids', () => {
    const folders = [f('root', null), f('mid', 'root'), f('leaf', 'mid')];
    expect(folderChain(folders, 'leaf')).toEqual(['leaf', 'mid', 'root']);
    expect(folderChain(folders, null)).toEqual([]);
    expect(folderChain(folders, 'ghost')).toEqual([]);
    expect(folderChain([f('a', 'b'), f('b', 'a')], 'a')).toEqual(['a', 'b']);
  });
});
