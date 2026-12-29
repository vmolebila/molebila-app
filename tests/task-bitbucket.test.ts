import { describe, expect, it } from 'vitest';
import { mapBranch, mapCommits, mapPr, matchKeys } from '../server/task/bitbucket/link.js';
import { BitbucketClient } from '../server/task/bitbucket/client.js';
import { validateBitbucketConfig, defaultBitbucketConfig, type PrLink } from '../shared/task.js';
import { checkBaseUrl } from '../shared/taskNet.js';
import { emptyRepo, newBbState, startMockBitbucket } from './helpers/mockBitbucket.js';

describe('matchKeys', () => {
  const known = new Set(['PRJ-1', 'PRJ-12', 'AB_C-7']);
  it('finds known keys in titles and branch names, case-insensitive, no partial numbers', () => {
    expect(matchKeys('PRJ-1: fix login', known)).toEqual(['PRJ-1']);
    expect(matchKeys('feature/prj-12-new-form', known)).toEqual(['PRJ-12']);
    expect(matchKeys('PRJ-12 and PRJ-1 together PRJ-1', known).sort()).toEqual(['PRJ-1', 'PRJ-12']);
    expect(matchKeys('AB_C-7 works', known)).toEqual(['AB_C-7']);
    expect(matchKeys('PRJ-123 is another issue', known)).toEqual([]);
    expect(matchKeys('nothing here, XYZ-9 unknown', known)).toEqual([]);
    expect(matchKeys('', known)).toEqual([]);
  });
});

describe('mapping', () => {
  it('maps a pull request with reviewers, approval and only http links', () => {
    const pr = mapPr('api', {
      id: 5, title: 'PRJ-1 fix', state: 'MERGED', author: { display_name: 'Siti' }, source: { branch: { name: 'feature/PRJ-1' } }, destination: { branch: { name: 'main' } }, updated_on: '2025-01-01T00:00:00Z',
      links: { html: { href: 'https://bitbucket.org/a/b/pull-requests/5' } },
      participants: [{ role: 'REVIEWER', approved: true, user: { display_name: 'Budi' } }, { role: 'PARTICIPANT', approved: false, user: { display_name: 'Eve' } }],
    })!;
    expect(pr).toMatchObject({ id: 5, repo: 'api', state: 'MERGED', author: 'Siti', sourceBranch: 'feature/PRJ-1', destinationBranch: 'main', url: 'https://bitbucket.org/a/b/pull-requests/5', reviewers: [{ name: 'Budi', approved: true }] });
    const evil = mapPr('api', { id: 6, title: 't', state: 'WEIRD', links: { html: { href: 'javascript:alert(1)' } } })!;
    expect(evil.url).toBe('');
    expect(evil.state).toBe('OPEN');
    expect(mapPr('api', { id: 'x' })).toBeNull();
    expect(mapPr('api', { id: -1 })).toBeNull();
    expect(mapPr('api', { id: 7, title: 'x', reviewers: [{ display_name: 'R1' }] })!.reviewers).toEqual([{ name: 'R1', approved: false }]);
  });
  it('maps branches and commits (first message line, short hash, capped)', () => {
    expect(mapBranch('api', { name: 'feature/PRJ-1', links: { html: { href: 'https://x/y' } } })).toEqual({ repo: 'api', name: 'feature/PRJ-1', url: 'https://x/y' });
    expect(mapBranch('api', {})).toBeNull();
    const commits = mapCommits([{ hash: 'abcdef1234567890abcdef', message: 'Judul\n\nIsi panjang', author: { raw: 'Budi <b@x.co>' }, date: '2025-01-01' }, { hash: 'not a hash', message: 'x' }, ...Array.from({ length: 30 }, () => ({ hash: 'abcdef1', message: 'm', date: 'd' }))]);
    expect(commits).toHaveLength(20);
    expect(commits[0]).toEqual({ hash: 'abcdef123456', message: 'Judul', author: 'Budi', date: '2025-01-01' });
  });
});

describe('config validation', () => {
  it('requires workspace, repos, email and a stored token to enable; validates slugs and URL', () => {
    const cur = defaultBitbucketConfig();
    expect(validateBitbucketConfig({ enabled: true }, cur, true).ok).toBe(false);
    expect(validateBitbucketConfig({ enabled: true, workspace: 'acme', repos: ['api'], email: 'a@b.co' }, cur, false).ok).toBe(false);
    const ok = validateBitbucketConfig({ enabled: true, workspace: 'acme', repos: ['api', 'web', 'api'], email: 'a@b.co' }, cur, true);
    expect(ok).toMatchObject({ ok: true, value: { workspace: 'acme', repos: ['api', 'web'], baseUrl: 'https://api.bitbucket.org/2.0' } });
    for (const bad of [{ workspace: '../x' }, { workspace: 'a b' }, { repos: ['ok', 'bad/slug'] }, { repos: Array.from({ length: 51 }, (_, i) => `r${i}`) }, { baseUrl: 'https://evil.com' }, { baseUrl: 'https://api.bitbucket.org/1.0' }, { email: 'nope' }]) {
      expect(validateBitbucketConfig(bad, cur).ok, JSON.stringify(bad).slice(0, 60)).toBe(false);
    }
    expect(validateBitbucketConfig({ baseUrl: '' }, { ...cur, baseUrl: 'http://127.0.0.1:5/2.0' })).toMatchObject({ ok: true, value: { baseUrl: 'https://api.bitbucket.org/2.0' } });
  });
  it('Jira URLs outside loopback may not carry a path', () => {
    expect(checkBaseUrl('jira', 'https://acme.atlassian.net/wiki').ok).toBe(false);
    expect(checkBaseUrl('jira', 'https://acme.atlassian.net/').ok).toBe(true);
  });
});

describe('BitbucketClient against a local mock', () => {
  it('pages with the server-provided next URL, stops early, and sends only GET', async () => {
    const prs = Array.from({ length: 120 }, (_, i) => ({ id: i + 1, title: `PR ${i + 1}`, source: `b${i}`, updated: `2025-01-01T00:${String(Math.floor(i / 60)).padStart(2, '0')}:${String(i % 60).padStart(2, '0')}Z` }));
    const state = newBbState({ repos: { api: emptyRepo({ prs }) }, pageSize: 50 });
    const srv = await startMockBitbucket(state);
    try {
      const c = new BitbucketClient({ baseUrl: srv.url, email: state.email, sleep: async () => {} }, state.token);
      const all = await c.pullRequests('acme', 'api');
      expect(all).toHaveLength(120);
      expect(state.requests.filter((r) => r.path.endsWith('/pullrequests'))).toHaveLength(3);
      state.requests.length = 0;
      const recent = await c.pullRequests('acme', 'api', (pr) => pr.updated_on < '2025-01-01T00:01:00Z');
      expect(recent.length).toBeLessThan(120);
      expect(recent.length).toBeGreaterThan(0);
      expect(state.requests.filter((r) => r.path.endsWith('/pullrequests'))).toHaveLength(2);
      expect(state.requests.every((r) => r.method === 'GET')).toBe(true);
      expect(await c.user()).toEqual({ displayName: 'Budi BB' });
      expect((await c.repositories('acme')).map((r) => r.slug)).toEqual(['api']);
      await expect(c.repositories('nope')).rejects.toMatchObject({ kind: 'not-found' });
      await expect(new BitbucketClient({ baseUrl: srv.url, email: state.email }, 'wrong').user()).rejects.toMatchObject({ kind: 'auth' });
      expect(() => c.pullRequests('acme', '../x')).rejects.toMatchObject({ kind: 'config' });
    } finally {
      await srv.close();
    }
  });
  it('does not follow a next link that leaves the origin', async () => {
    const state = newBbState({ repos: { api: emptyRepo({ prs: [{ id: 1, title: 'a', source: 'a', updated: '2025-01-01T00:00:00Z' }, { id: 2, title: 'b', source: 'b', updated: '2025-01-01T00:00:01Z' }] }) }, pageSize: 1 });
    const srv = await startMockBitbucket(state);
    try {
      const c = new BitbucketClient({ baseUrl: srv.url, email: state.email, fetchImpl: async (u, i) => {
        const res = await fetch(u, i);
        const j = await res.json();
        if (j.next) j.next = 'https://evil.example/steal';
        return new Response(JSON.stringify(j), { status: res.status, headers: { 'Content-Type': 'application/json' } });
      } }, state.token);
      expect(await c.pullRequests('acme', 'api')).toHaveLength(1);
    } finally {
      await srv.close();
    }
  });
});

export type { PrLink };
