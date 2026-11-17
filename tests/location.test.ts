import { describe, expect, it } from 'vitest';
import { ancestorIds, buildLocationIndex, expandFor, indexCollection, locate, locateFolder, nodeKey, revealKeyOf } from '../src/lib/location';
import { addItem, duplicateItem, removeItem, renameItem } from '../src/lib/tree';
import type { Doc } from '../src/lib/types';

const req = (id: string, name = id): Doc => ({ id, name, request: { method: 'GET', url: { raw: `http://x/${id}` } } });
const col = (id: string, name: string, item: Doc[]): Doc => ({ info: { _postman_id: id, name }, item });

const connect = () =>
  col('c1', 'Connect', [
    req('r-top', 'Request-A'),
    { id: 'f1', name: 'Users', item: [req('r-users'), { id: 'f2', name: 'Admin', item: [{ id: 'f3', name: 'Deep', item: [req('r-deep', 'Deep one')] }] }] },
  ]);
const other = () => col('c2', 'Other', [req('r-o1', 'Request-A')]);

describe('location index', () => {
  it('1. request in a top-level collection', () => {
    const idx = buildLocationIndex([connect(), other()]);
    expect(locate(idx, { collectionId: 'c1', itemId: 'r-top' })).toEqual({ collectionId: 'c1', collectionName: 'Connect', folders: [], itemId: 'r-top', name: 'Request-A' });
  });

  it('2. nested folders resolve the full path', () => {
    const idx = buildLocationIndex([connect()]);
    const loc = locate(idx, { collectionId: 'c1', itemId: 'r-deep' })!;
    expect(loc.folders.map((f) => f.name)).toEqual(['Users', 'Admin', 'Deep']);
    expect(ancestorIds(loc)).toEqual(['c1', 'f1', 'f2', 'f3']);
    expect(locateFolder(idx, 'c1', 'f2')).toMatchObject({ name: 'Admin', folders: [{ id: 'f1' }] });
  });

  it('duplicate names in different collections are matched by id', () => {
    const idx = buildLocationIndex([connect(), other()]);
    expect(locate(idx, { collectionId: 'c2', itemId: 'r-o1' })!.collectionName).toBe('Other');
    expect(locate(idx, { collectionId: 'c2', itemId: 'r-top' })).toBeNull();
  });

  it('3. stays in sync after rename, move, duplicate and delete', () => {
    let a = connect();
    let b = other();
    let idx = buildLocationIndex([a, b]);
    const first = idx.get('c2');

    a = renameItem(a, 'r-users', 'Users list');
    idx = buildLocationIndex([a, b]);
    expect(locate(idx, { collectionId: 'c1', itemId: 'r-users' })!.name).toBe('Users list');
    expect(idx.get('c2')).toBe(first); // unchanged collection is not re-indexed

    // move r-deep from c1/Users/Admin/Deep to c2 root
    const moved = req('r-deep', 'Deep one');
    a = removeItem(a, 'r-deep');
    b = addItem(b, null, moved);
    idx = buildLocationIndex([a, b]);
    expect(locate(idx, { collectionId: 'c1', itemId: 'r-deep' })).toBeNull();
    expect(locate(idx, { collectionId: 'c2', itemId: 'r-deep' })).toMatchObject({ collectionName: 'Other', folders: [] });

    const dup = duplicateItem(a, 'f1');
    idx = buildLocationIndex([dup.doc, b]);
    const copyUsers = [...idx.get('c1')!.items.values()].filter((l) => l.name === 'Users list');
    expect(copyUsers).toHaveLength(2);
    expect(copyUsers[1].folders[0]).toEqual({ id: dup.id, name: 'Users copy' });

    a = removeItem(dup.doc, 'f1');
    idx = buildLocationIndex([a, b]);
    expect(locate(idx, { collectionId: 'c1', itemId: 'r-users' })).toBeNull();
    expect(locateFolder(idx, 'c1', 'f2')).toBeNull();
    expect(locate(idx, { collectionId: 'c1', itemId: 'r-top' })).not.toBeNull();
  });

  it('4. no collection resolves to null', () => {
    const idx = buildLocationIndex([connect()]);
    expect(locate(idx, undefined)).toBeNull();
    expect(locate(idx, null)).toBeNull();
    expect(locate(idx, { collectionId: 'missing', itemId: 'r-top' })).toBeNull();
    expect(locate(buildLocationIndex([]), { collectionId: 'c1', itemId: 'r-top' })).toBeNull();
    expect(revealKeyOf('tab1', null)).toBeNull();
  });

  it('tolerates malformed items', () => {
    const idx = indexCollection(col('c9', 'Bad', [null as unknown as Doc, { name: 'no id' }, { id: 'ok', name: 'ok' }, { id: 'f', item: 'nope' } as Doc]));
    expect([...idx.items.keys()]).toEqual(['ok', 'f']);
  });

  it('large collections index fast and look up in O(1)', () => {
    const folders = Array.from({ length: 50 }, (_, f) => ({ id: `f${f}`, name: `Folder ${f}`, item: Array.from({ length: 100 }, (_, r) => req(`r${f}-${r}`)) }));
    const big = col('big', 'Big', folders);
    const t0 = performance.now();
    const idx = buildLocationIndex([big]);
    const built = performance.now() - t0;
    expect(idx.get('big')!.items.size).toBe(5000);
    expect(built).toBeLessThan(200);
    const t1 = performance.now();
    for (let i = 0; i < 10_000; i++) locate(idx, { collectionId: 'big', itemId: `r${i % 50}-${i % 100}` });
    expect(performance.now() - t1).toBeLessThan(50);
  });
});

describe('reveal helpers', () => {
  it('expandFor removes only the given ids and keeps identity when unchanged', () => {
    const collapsed = ['c1', 'f2', 'cX'];
    expect(expandFor(collapsed, ['c1', 'f1', 'f2'])).toEqual(['cX']);
    const same = ['cX'];
    expect(expandFor(same, ['c1'])).toBe(same);
  });
  it('keys', () => {
    expect(nodeKey('c1')).toBe('c1');
    expect(nodeKey('c1', 'r1')).toBe('c1/r1');
    const loc = locate(buildLocationIndex([connect()]), { collectionId: 'c1', itemId: 'r-top' });
    expect(revealKeyOf('t1', loc)).toBe('t1|c1|r-top');
  });
});
