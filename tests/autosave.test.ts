import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  AutoSaver,
  LS_BACKUP_KEY,
  LS_KEY,
  installLifecycleFlush,
  readLocal,
  serializeSnapshot,
  shouldWarnBeforeUnload,
  type SnapshotData,
  type StorageLike,
} from '../src/lib/autosave';
import { draftToTab, restoreSession, tabToDraft } from '../src/lib/session';
import { mkKV } from '../src/lib/kv';
import { newDraft } from '../src/lib/postman';
import { pickNewest, type WorkspaceSnapshot } from '../shared/workspace';

class MemStorage implements StorageLike {
  m = new Map<string, string>();
  getItem(k: string) {
    return this.m.has(k) ? this.m.get(k)! : null;
  }
  setItem(k: string, v: string) {
    this.m.set(k, v);
  }
  removeItem(k: string) {
    this.m.delete(k);
  }
}

const data = (url = 'http://x'): SnapshotData => {
  const d = newDraft('http://o', { url });
  return { tabs: [draftToTab(d)], activeUid: d.uid, environmentId: null, collapsed: [], autoSaveToCollection: false };
};

const okSave = () => vi.fn(async (_s: WorkspaceSnapshot, base: number) => ({ revision: base + 1, conflict: false }));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('AutoSaver debounce', () => {
  it('mirrors to storage synchronously and debounces server writes (500 ms)', async () => {
    const storage = new MemStorage();
    const save = okSave();
    const statuses: string[] = [];
    const s = new AutoSaver({ save, storage, onStatus: (x) => statuses.push(x.state) });
    s.schedule(data('http://a'));
    expect(JSON.parse(storage.getItem(LS_KEY)!).tabs[0].url).toBe('http://a');
    s.schedule(data('http://b'));
    s.schedule(data('http://c'));
    expect(JSON.parse(storage.getItem(LS_KEY)!).tabs[0].url).toBe('http://c');
    await vi.advanceTimersByTimeAsync(499);
    expect(save).not.toHaveBeenCalled();
    expect(s.hasUnsaved()).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][0].tabs[0].url).toBe('http://c');
    expect(s.baseRevision).toBe(1);
    expect(s.status.state).toBe('saved');
    expect(s.hasUnsaved()).toBe(false);
    expect(statuses).toContain('saving');
  });

  it('flush sends immediately (unmount / pagehide) with keepalive', async () => {
    const save = okSave();
    const s = new AutoSaver({ save, storage: new MemStorage() });
    s.schedule(data());
    await s.flush({ keepalive: true });
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][2]).toEqual({ keepalive: true });
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).toHaveBeenCalledTimes(1); // debounce timer was cancelled
    await s.flush();
    expect(save).toHaveBeenCalledTimes(1); // nothing pending
  });

  it('failed saves show error, keep the snapshot and retry with backoff', async () => {
    let fail = true;
    const save = vi.fn(async (_s: WorkspaceSnapshot, base: number) => {
      if (fail) throw new Error('offline');
      return { revision: base + 1, conflict: false };
    });
    const s = new AutoSaver({ save, storage: new MemStorage(), retryDelays: [100, 200] });
    s.schedule(data());
    await vi.advanceTimersByTimeAsync(500);
    expect(s.status).toMatchObject({ state: 'error', message: 'offline' });
    expect(shouldWarnBeforeUnload(s)).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(save).toHaveBeenCalledTimes(2);
    fail = false;
    await vi.advanceTimersByTimeAsync(200);
    expect(save).toHaveBeenCalledTimes(3);
    expect(s.status.state).toBe('saved');
    expect(shouldWarnBeforeUnload(s)).toBe(false);
  });

  it('reports conflicts (another tab wrote a newer revision)', async () => {
    const onConflict = vi.fn();
    const s = new AutoSaver({ save: async () => ({ revision: 7, conflict: true }), storage: new MemStorage(), onConflict });
    s.schedule(data());
    await s.flush();
    expect(onConflict).toHaveBeenCalledOnce();
    expect(s.baseRevision).toBe(7);
  });

  it('savedAt is strictly increasing and revision carries the base revision', async () => {
    const s = new AutoSaver({ save: okSave(), storage: new MemStorage(), now: () => 5 });
    const a = s.schedule(data())!;
    const b = s.schedule(data())!;
    expect(b.savedAt).toBeGreaterThan(a.savedAt);
    await s.flush();
    expect(s.schedule(data())!.revision).toBe(1);
  });
});

describe('size cap', () => {
  it('serializeSnapshot enforces the limit', () => {
    const snap = { version: 1, savedAt: 1, revision: 0, ...data() } as WorkspaceSnapshot;
    expect(serializeSnapshot(snap).ok).toBe(true);
    expect(serializeSnapshot(snap, 10)).toMatchObject({ ok: false });
  });
  it('oversized workspaces are neither mirrored nor sent', async () => {
    const storage = new MemStorage();
    const save = okSave();
    const s = new AutoSaver({ save, storage, maxBytes: 2000 });
    const big = data();
    big.tabs[0].body.raw = 'x'.repeat(5000);
    expect(s.schedule(big)).toBeNull();
    expect(s.status.state).toBe('too-large');
    expect(storage.getItem(LS_KEY)).toBeNull();
    await vi.advanceTimersByTimeAsync(1000);
    expect(save).not.toHaveBeenCalled();
  });
});

describe('lifecycle flush', () => {
  it('flushes on pagehide, visibilitychange=hidden and on cleanup (unmount); warns only when unsaved', async () => {
    const save = okSave();
    const s = new AutoSaver({ save, storage: new MemStorage() });
    const win = new EventTarget();
    const doc = Object.assign(new EventTarget(), { visibilityState: 'visible' });
    const stop = installLifecycleFlush(s, win, doc);

    s.schedule(data('http://1'));
    win.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    expect(save.mock.calls[0][2]).toEqual({ keepalive: true });

    s.schedule(data('http://2'));
    doc.dispatchEvent(new Event('visibilitychange')); // still visible: no flush
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(1);
    doc.visibilityState = 'hidden';
    doc.dispatchEvent(new Event('visibilitychange'));
    await vi.advanceTimersByTimeAsync(0);
    expect(save).toHaveBeenCalledTimes(2);

    // beforeunload: no warning when everything is saved
    const clean = new Event('beforeunload', { cancelable: true });
    win.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);
    // ...but a warning while a snapshot is pending
    s.schedule(data('http://3'));
    const dirty = new Event('beforeunload', { cancelable: true });
    win.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(0);

    s.schedule(data('http://4'));
    stop(); // unmount / route change
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.at(-1)![0].tabs[0].url).toBe('http://4');
    const n = save.mock.calls.length;
    win.dispatchEvent(new Event('pagehide'));
    s.schedule(data('http://5'));
    win.dispatchEvent(new Event('pagehide'));
    await vi.advanceTimersByTimeAsync(0);
    expect(save.mock.calls.length).toBe(n); // listeners removed
  });
});

describe('localStorage mirror reading', () => {
  it('reads a valid snapshot', () => {
    const st = new MemStorage();
    const snap = { version: 1, savedAt: 1, revision: 0, ...data() };
    st.setItem(LS_KEY, JSON.stringify(snap));
    expect(readLocal(st).snapshot?.savedAt).toBe(1);
  });
  it.each([
    ['invalid JSON', '{nope'],
    ['wrong shape', JSON.stringify({ version: 1, tabs: 3 })],
    ['wrong version', JSON.stringify({ version: 99 })],
  ])('corrupted data (%s) is backed up, removed and reported', (_n, text) => {
    const st = new MemStorage();
    st.setItem(LS_KEY, text);
    const r = readLocal(st);
    expect(r.snapshot).toBeNull();
    expect(r.notice).toMatch(/could not be restored/);
    expect(st.getItem(LS_KEY)).toBeNull();
    expect(st.getItem(LS_BACKUP_KEY)).toBe(text);
    expect(readLocal(st)).toEqual({ snapshot: null }); // one-time notice
  });
  it('oversized data is ignored', () => {
    const st = new MemStorage();
    st.setItem(LS_KEY, 'x'.repeat(3000));
    expect(readLocal(st, 1000).notice).toMatch(/5 MB/);
  });
  it('a throwing storage never crashes', () => {
    const bad: StorageLike = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('quota'); }, removeItem: () => {} };
    expect(readLocal(bad)).toEqual({ snapshot: null });
    const s = new AutoSaver({ save: okSave(), storage: bad });
    expect(() => s.schedule(data())).not.toThrow();
  });
  it('newest snapshot wins between local and server', () => {
    const local = { version: 1 as const, savedAt: 200, revision: 3, ...data('http://local') };
    const server = { version: 1 as const, savedAt: 100, revision: 9, ...data('http://server') };
    expect(pickNewest(local, server)?.tabs[0].url).toBe('http://local');
    expect(pickNewest({ ...local, savedAt: 50 }, server)?.tabs[0].url).toBe('http://server');
  });
});

describe('session conversion', () => {
  it('round-trips drafts and drops response bodies', () => {
    const d = newDraft('http://o', { method: 'POST', url: 'http://h/{{x}}?a=1', name: 'N', dirty: true, ref: { collectionId: 'c', itemId: 'i' } });
    d.headers = [mkKV('H', '{{v}}'), mkKV('Off', '1', false)];
    d.auth = { ...d.auth, type: 'basic', username: 'u', password: 'p' };
    d.body = { ...d.body, mode: 'raw', raw: '{"a":"{{b}}"}' };
    d.corsOrigin = 'http://origin.test';
    d.response = { ok: true, status: 201, statusText: 'Created', headers: [], body: 'SECRET BODY', isBinary: false, size: 11, timeMs: 3, requestUrl: '' };
    const tab = draftToTab(d);
    expect(JSON.stringify(tab)).not.toContain('SECRET BODY');
    expect(tab.responseMeta).toEqual({ ok: true, status: 201, statusText: 'Created', timeMs: 3, size: 11 });
    const back = tabToDraft(JSON.parse(JSON.stringify(tab)), 'http://o');
    expect(back).toMatchObject({ uid: d.uid, method: 'POST', url: 'http://h/{{x}}?a=1', name: 'N', dirty: true, ref: { collectionId: 'c', itemId: 'i' }, corsOrigin: 'http://origin.test' });
    expect(back.headers.filter((h) => h.key).map((h) => [h.key, h.value, h.enabled])).toEqual([['H', '{{v}}', true], ['Off', '1', false]]);
    expect(back.auth).toMatchObject({ type: 'basic', username: 'u', password: 'p' });
    expect(back.body.raw).toBe('{"a":"{{b}}"}');
    expect(back.response).toBeUndefined();
    expect(back.restoredMeta?.status).toBe(201);
  });
  it('restoreSession fixes bad tabs and active id', () => {
    const s = { version: 1 as const, savedAt: 1, revision: 0, ...data() };
    s.tabs.push({ ...s.tabs[0] }); // duplicate uid
    (s.tabs[0] as any).method = 'BOGUS';
    (s.tabs[0] as any).auth = 'x';
    s.activeUid = 'missing';
    const r = restoreSession(s, 'http://o');
    expect(r.tabs).toHaveLength(1);
    expect(r.tabs[0].method).toBe('GET');
    expect(r.tabs[0].auth.type).toBe('none');
    expect(r.activeUid).toBe(r.tabs[0].uid);
    const empty = restoreSession({ ...s, tabs: [] }, 'http://o');
    expect(empty.tabs).toHaveLength(1);
  });
});
