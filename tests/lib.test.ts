import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { dayPart, greetingText, pickSubline, SUBLINES } from '../src/lib/greeting';
import { displayName } from '../src/lib/user';
import { mkKV, paramsFromUrl, splitUrl, urlFromParams } from '../src/lib/kv';
import { draftToItem, itemToDraft, newDraft } from '../src/lib/postman';
import { addFolder, addItem, duplicateItem, filterTree, findItem, removeItem } from '../src/lib/tree';
import { substitute, unresolved, varsFromCollection } from '../src/lib/vars';
import { menus } from '../src/menus';

const fixture = JSON.parse(readFileSync(path.join(__dirname, 'fixtures', 'sample.postman_collection.json'), 'utf8'));

describe('greeting', () => {
  it.each([
    [0, 'malam'], [3, 'malam'], [4, 'pagi'], [10, 'pagi'], [11, 'siang'], [14, 'siang'], [15, 'sore'], [17, 'sore'], [18, 'malam'], [23, 'malam'],
  ])('hour %i -> %s', (h, w) => {
    expect(dayPart(h as number)).toBe(w);
  });
  it('addresses the signed-in user by name, never a hardcoded one', () => {
    for (let h = 0; h < 24; h++) expect(greetingText(new Date(2026, 0, 1, h), 'Nurvadli')).toMatch(/^Selamat (pagi|siang|sore|malam), Nurvadli\.$/);
    expect(greetingText(new Date(2026, 0, 1, 7), '  Nurvadli  ')).toBe('Selamat pagi, Nurvadli.');
  });
  it('uses the neutral form without a name', () => {
    expect(greetingText(new Date(2026, 0, 1, 7), null)).toBe('Selamat pagi.');
    expect(greetingText(new Date(2026, 0, 1, 21), '   ')).toBe('Selamat malam.');
  });
  it('keeps markup as plain text (React renders it as a text node)', () => {
    expect(greetingText(new Date(2026, 0, 1, 7), '<img src=x onerror=alert(1)>')).toBe('Selamat pagi, <img src=x onerror=alert(1)>.');
  });
  it('picks a sub-line from the list', () => {
    expect(SUBLINES).toContain(pickSubline());
    expect(pickSubline(() => 0.9999999)).toBe(SUBLINES[SUBLINES.length - 1]);
  });
});

describe('menus registry', () => {
  it('contains TEST API, Secret Manager, Code Review, and Lite DBA menus', () => {
    expect(menus).toHaveLength(4);
    expect(menus[0]).toMatchObject({ id: 'test-api', title: 'TEST API', route: '/test-api' });
    expect(menus[1]).toMatchObject({ id: 'secret-manager', title: 'Secret Manager', route: '/secret-manager' });
    expect(menus[2]).toMatchObject({ id: 'code-review', title: 'Code Review', route: '/code-review' });
    expect(menus[3]).toMatchObject({ id: 'lite-dba', title: 'Lite DBA', route: '/lite-dba' });
  });
});

describe('params <-> url sync', () => {
  it('splitUrl', () => {
    expect(splitUrl('http://x/a?b=1&c=2#h')).toEqual({ base: 'http://x/a', query: 'b=1&c=2', hash: '#h' });
    expect(splitUrl('http://x/a')).toEqual({ base: 'http://x/a', query: null, hash: '' });
  });
  it('url -> params keeps disabled rows and row ids', () => {
    const existing = [mkKV('a', '1'), mkKV('off', 'x', false), mkKV('', '')];
    const out = paramsFromUrl('http://x?a=2&b=3', existing);
    expect(out.map((r) => [r.key, r.value, r.enabled])).toEqual([['a', '2', true], ['off', 'x', false], ['b', '3', true]]);
    expect(out[0].id).toBe(existing[0].id);
  });
  it('params -> url ignores disabled and keeps hash', () => {
    const rows = [mkKV('a', '1'), mkKV('b', '2', false), mkKV('c', 'x&y')];
    expect(urlFromParams('http://x/p?old=1#frag', rows)).toBe('http://x/p?a=1&c=x%26y#frag');
    expect(urlFromParams('http://x/p?old=1', [mkKV('', '')])).toBe('http://x/p');
  });
  it('removing the query from the url drops enabled params', () => {
    expect(paramsFromUrl('http://x', [mkKV('a', '1')])).toEqual([]);
  });
});

describe('variables', () => {
  it('substitutes known and leaves unknown', () => {
    expect(substitute('{{a}}/x/{{ b }}/{{zz}}', { a: '1', b: '2' })).toBe('1/x/2/{{zz}}');
    expect(unresolved('{{a}} {{zz}}', { a: '1' })).toEqual(['zz']);
    expect(varsFromCollection(fixture)).toEqual({ baseUrl: 'http://127.0.0.1:9999', token: 'abc' });
  });
});

describe('postman mapping', () => {
  it('maps fixture items to drafts', () => {
    const list = fixture.item[0].item[0];
    const d = itemToDraft({ ...list, id: 'x' }, { collectionId: 'c', itemId: 'x' }, 'http://o');
    expect(d.method).toBe('GET');
    expect(d.url).toBe('{{baseUrl}}/users?page=1&limit=10');
    expect(d.params.filter((p) => p.key).map((p) => [p.key, p.value])).toEqual([['page', '1'], ['limit', '10']]);
    expect(d.headers[0]).toMatchObject({ key: 'Accept', value: 'application/json', enabled: true });

    const create = itemToDraft({ ...fixture.item[0].item[1], id: 'y' }, { collectionId: 'c', itemId: 'y' }, 'http://o');
    expect(create.method).toBe('POST');
    expect(create.body).toMatchObject({ mode: 'raw', rawType: 'json', raw: '{"name":"Vadli"}' });
    expect(create.auth).toMatchObject({ type: 'bearer', token: '{{token}}' });

    const health = itemToDraft({ ...fixture.item[1], id: 'z' }, { collectionId: 'c', itemId: 'z' }, 'http://o');
    expect(health.url).toBe('{{baseUrl}}/health');
  });

  it('draft -> item -> draft round trip and preserves unknown fields', () => {
    const orig = { ...fixture.item[1], id: 'z' };
    const d = itemToDraft(orig, { collectionId: 'c', itemId: 'z' }, 'http://o');
    d.url = 'http://127.0.0.1:1/new?q=1';
    d.params = paramsFromUrl(d.url, d.params);
    d.method = 'PUT';
    d.headers = [mkKV('X-A', '1'), mkKV('X-B', '2', false)];
    d.body = { ...d.body, mode: 'urlencoded', urlencoded: [mkKV('k', 'v')] };
    d.auth = { ...d.auth, type: 'apikey', key: 'k', value: 'v', in: 'query' };
    const item = draftToItem(d, orig);
    expect(item.event).toEqual(orig.event); // unknown field kept
    expect(item.request.method).toBe('PUT');
    expect(item.request.url.raw).toBe('http://127.0.0.1:1/new?q=1');
    expect(item.request.url.protocol).toBe('http');
    expect(item.request.url.host).toEqual(['127', '0', '0', '1']);
    expect(item.request.url.port).toBe('1');
    expect(item.request.url.path).toEqual(['new']);
    expect(item.request.url.query).toEqual([{ key: 'q', value: '1' }]);
    expect(item.request.header).toEqual([{ key: 'X-A', value: '1' }, { key: 'X-B', value: '2', disabled: true }]);
    expect(item.request.body).toEqual({ mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v' }] });
    expect(item.request.auth.apikey.map((x: any) => [x.key, x.value])).toEqual([['key', 'k'], ['value', 'v'], ['in', 'query']]);
    const back = itemToDraft(item, { collectionId: 'c', itemId: 'z' }, 'http://o');
    expect(back.method).toBe('PUT');
    expect(back.headers.map((h) => [h.key, h.enabled])).toEqual([['X-A', true], ['X-B', false]]);
    expect(back.auth).toMatchObject({ type: 'apikey', key: 'k', value: 'v', in: 'query' });
  });

  it('keeps unsupported bodies/auth verbatim', () => {
    const orig = { id: 'q', name: 'g', request: { method: 'POST', url: 'http://x', body: { mode: 'graphql', graphql: { query: '{a}' } }, auth: { type: 'oauth2', oauth2: [] } } };
    const d = itemToDraft(orig, { collectionId: 'c', itemId: 'q' }, 'http://o');
    expect(d.keepBody).toEqual(orig.request.body);
    expect(d.keepAuth).toEqual(orig.request.auth);
    const item = draftToItem(d, orig);
    expect(item.request.body).toEqual(orig.request.body);
    expect(item.request.auth).toEqual(orig.request.auth);
  });

  it('new drafts have sane defaults', () => {
    const d = newDraft('http://o');
    expect(d).toMatchObject({ method: 'GET', url: '', timeoutMs: 30000, corsOrigin: 'http://o' });
  });
});

describe('tree helpers', () => {
  const doc = () => structuredClone({ ...fixture, item: fixture.item.map((i: any) => ({ ...i, id: i.name })) });
  it('find, add folder, add item, duplicate, remove, filter', () => {
    let d = doc();
    expect(findItem(d.item, 'Health')?.item.name).toBe('Health');
    const { doc: d2, id } = addFolder(d, null, 'New');
    d = addItem(d2, id, { id: 'r1', name: 'inner', request: { method: 'GET', url: 'http://x' } });
    expect(findItem(d.item, 'r1')).not.toBeNull();
    const dup = duplicateItem(d, 'r1');
    expect(dup.id).not.toBeNull();
    expect(findItem(dup.doc.item, dup.id!)?.item.name).toBe('inner copy');
    expect(findItem(removeItem(d, 'r1').item, 'r1')).toBeNull();
    expect(filterTree(d.item, 'health').map((i: any) => i.name)).toEqual(['Health']);
    expect(filterTree(d.item, 'create')[0].name).toBe('Users');
  });
});

describe('displayName (shared by Test API header and landing greeting)', () => {
  it('resolves display name/username/name -> first name -> email prefix -> null', () => {
    expect(displayName({ displayName: 'Nurvadli', username: 'nv', name: 'N V', email: 'x@y.z' })).toBe('Nurvadli');
    expect(displayName({ username: 'nurvadli', name: 'N V' })).toBe('nurvadli');
    expect(displayName({ name: '  Nurvadli   Molebila ' })).toBe('Nurvadli Molebila');
    expect(displayName({ name: '', firstName: 'Nurvadli', email: 'x@y.z' })).toBe('Nurvadli');
    expect(displayName({ name: ' ', email: 'nurvadli.molebila@example.com' })).toBe('nurvadli.molebila');
    expect(displayName({ email: '@example.com' })).toBeNull();
    expect(displayName({ name: 42, email: 7 })).toBeNull();
    expect(displayName(null)).toBeNull();
  });
});
