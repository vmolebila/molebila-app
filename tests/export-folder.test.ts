import { describe, expect, it } from 'vitest';
import { exportFileName, exportFolder } from '../src/lib/tree';

const SCHEMA = 'https://schema.getpostman.com/json/collection/v2.1.0/collection.json';
const req = (id: string, name: string) => ({ id, name, request: { method: 'GET', header: [], url: { raw: `{{base}}/${id}` } } });
const col = () => ({
  info: { _postman_id: 'col-1', name: 'Shop', schema: SCHEMA, _exporter_id: '42' },
  variable: [{ key: 'base', value: 'http://127.0.0.1' }],
  auth: { type: 'bearer', bearer: [{ key: 'token', value: '{{tok}}', type: 'string' }] },
  event: [{ listen: 'prerequest', script: { exec: ['//x'] } }],
  item: [
    { id: 'f-a', name: 'Orders', auth: { type: 'noauth' }, item: [req('r1', 'List'), { id: 'f-b', name: 'Admin', item: [req('r2', 'Purge')] }] },
    req('r3', 'Health'),
  ],
});

describe('exportFolder', () => {
  it('wraps the folder as the only item and keeps collection variables, auth and scripts', () => {
    const src = col();
    const out = exportFolder(src, 'f-a')!;
    expect(out.info.name).toBe('Shop - Orders');
    expect(out.info.schema).toBe(SCHEMA);
    expect(out.info._postman_id).not.toBe('col-1');
    expect(out.info._exporter_id).toBeUndefined();
    expect(out.item).toEqual([src.item[0]]);
    expect(out.variable).toEqual(src.variable);
    expect(out.auth).toEqual(src.auth);
    expect(out.event).toEqual(src.event);
  });
  it('exports a nested folder', () => {
    const out = exportFolder(col(), 'f-b')!;
    expect(out.info.name).toBe('Shop - Admin');
    expect(out.item.map((i: { id: string }) => i.id)).toEqual(['f-b']);
  });
  it('does not mutate the source and returns a deep copy', () => {
    const src = col();
    const before = structuredClone(src);
    const out = exportFolder(src, 'f-a')!;
    out.item[0].name = 'changed';
    out.variable[0].value = 'changed';
    expect(src).toEqual(before);
  });
  it('returns null for unknown ids and for requests', () => {
    expect(exportFolder(col(), 'nope')).toBeNull();
    expect(exportFolder(col(), 'r3')).toBeNull();
  });
  it('builds a safe file name', () => {
    expect(exportFileName('Shop - Orders')).toBe('Shop_-_Orders.postman_collection.json');
    expect(exportFileName('a/b:c')).toBe('a_b_c.postman_collection.json');
    expect(exportFileName('')).toBe('collection.postman_collection.json');
  });
});
