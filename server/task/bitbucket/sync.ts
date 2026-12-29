import { HttpError } from '../../fsutil.js';
import type { BitbucketInfo, BranchLink, NotificationKind, PrLink, Task } from '../../../shared/task.js';
import { checkBaseUrl } from '../../../shared/taskNet.js';
import type { TaskStore } from '../store.js';
import { BitbucketClient, BitbucketError } from './client.js';
import { mapBranch, mapCommits, mapPr, matchKeys } from './link.js';

type Counts = NonNullable<BitbucketInfo['counts']>;
export interface BitbucketResult extends Counts {
  at: string;
  full: boolean;
}
interface Note {
  key: string;
  kind: NotificationKind;
  taskId?: string;
  title: string;
  message: string;
}

const HOUR = 3_600_000;
const FULL_EVERY_MS = 24 * HOUR;
const MAX_SCOPE = 5000;
const prKey = (p: { repo: string; id: number }) => `${p.repo}#${p.id}`;
const brKey = (b: { repo: string; name: string }) => `${b.repo}:${b.name}`;

export interface BitbucketSyncOptions {
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => Date;
}

/** Reads pull requests and branches of the chosen repositories and links them to Jira tasks by key (R13). */
export class BitbucketSync {
  private inflight: Promise<BitbucketResult> | null = null;
  constructor(private store: TaskStore, private opts: BitbucketSyncOptions = {}) {}

  private async client(requireEnabled: boolean) {
    const cfg = await this.store.getBitbucketConfig();
    if (requireEnabled && !cfg.enabled) throw new HttpError(400, 'Sync Bitbucket belum diaktifkan di Pengaturan.');
    if (!cfg.workspace || !cfg.email) throw new HttpError(400, 'Lengkapi workspace dan email Bitbucket di Pengaturan.');
    const url = checkBaseUrl('bitbucket', cfg.baseUrl);
    if (!url.ok) throw new HttpError(400, url.error);
    const token = await this.store.getToken('bitbucket');
    if (!token) throw new HttpError(400, 'Token Bitbucket belum diisi di Pengaturan.');
    const client = new BitbucketClient({ baseUrl: url.url, email: cfg.email, fetchImpl: this.opts.fetchImpl, sleep: this.opts.sleep }, token);
    return { client, cfg };
  }

  async test(): Promise<{ displayName: string }> {
    try {
      return await (await this.client(false)).client.user();
    } catch (e) {
      throw asHttp(e);
    }
  }

  async repos(): Promise<{ slug: string; name: string }[]> {
    try {
      const { client, cfg } = await this.client(false);
      return await client.repositories(cfg.workspace);
    } catch (e) {
      throw asHttp(e);
    }
  }

  run(): Promise<BitbucketResult> {
    if (this.inflight) return this.inflight;
    const p = this.doRun().finally(() => {
      this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  private async doRun(): Promise<BitbucketResult> {
    try {
      const { client, cfg } = await this.client(true);
      const nowDate = this.opts.now?.() ?? new Date();
      const at = nowDate.toISOString();
      const st = await this.store.getBitbucketState();
      const first = !st.lastSyncAt;
      const tasksNow = await this.store.getTasksSnapshot();
      const known = new Set(tasksNow.filter((t) => t.jira).map((t) => t.jira!.key));
      // A run may read only recent changes when everything older was already covered by a full run:
      // same repositories, no task that the last full run did not know, and not older than a day.
      const scope = tasksNow.filter((t) => t.jira).map((t) => `${t.id}|${t.jira!.key}`);
      const sig = `${cfg.workspace}|${[...cfg.repos].sort().join(',')}`;
      const covered = new Set(st.fullScope);
      const full =
        first ||
        !st.lastFullAt ||
        nowDate.getTime() - Date.parse(st.lastFullAt) > FULL_EVERY_MS ||
        st.fullSig !== sig ||
        scope.length > MAX_SCOPE ||
        scope.some((x) => !covered.has(x));
      const since = !full && st.lastSyncAt ? new Date(Date.parse(st.lastSyncAt) - HOUR).toISOString() : null;
      const prevPrs = new Map<string, PrLink>();
      for (const t of tasksNow) for (const p of t.bitbucket?.prs ?? []) prevPrs.set(prKey(p), p);

      // key -> links found in this run
      const prsByKey = new Map<string, Map<string, PrLink>>();
      const brsByKey = new Map<string, Map<string, BranchLink>>();
      const add = <T,>(m: Map<string, Map<string, T>>, key: string, id: string, v: T) => (m.get(key) ?? m.set(key, new Map()).get(key)!).set(id, v);
      let prCount = 0;
      let brCount = 0;

      for (const repo of cfg.repos) {
        const rawPrs = await client.pullRequests(cfg.workspace, repo, since ? (pr) => typeof pr?.updated_on === 'string' && pr.updated_on < since : undefined);
        for (const raw of rawPrs) {
          const link = mapPr(repo, raw);
          if (!link) continue;
          const keys = matchKeys(`${link.title} ${link.sourceBranch}`, known);
          if (!keys.length) continue;
          const old = prevPrs.get(prKey(link));
          // Commits are read only when the PR is new or changed.
          if (old && old.updatedAt === link.updatedAt) link.commits = old.commits;
          else link.commits = mapCommits(await client.prCommits(cfg.workspace, repo, link.id));
          for (const k of keys) add(prsByKey, k, prKey(link), link);
          prCount++;
        }
        const rawBr = await client.branches(cfg.workspace, repo, since ? (b) => typeof b?.target?.date === 'string' && b.target.date < since : undefined);
        for (const raw of rawBr) {
          const link = mapBranch(repo, raw);
          if (!link) continue;
          for (const k of matchKeys(link.name, known)) {
            add(brsByKey, k, brKey(link), link);
            brCount++;
          }
        }
      }

      const notes: Note[] = [];
      const counts = await this.store.applyBitbucketSync(
        (tasks) => {
          let linkedTasks = 0;
          for (const t of tasks) {
            if (!t.jira) continue;
            const k = t.jira.key;
            const newPrs = prsByKey.get(k);
            const newBrs = brsByKey.get(k);
            const prev = t.bitbucket;
            if (!newPrs && !newBrs && !(full && prev)) {
              if (prev?.prs.length || prev?.branches.length) linkedTasks++;
              continue;
            }
            // Full run: the found links are the truth. Incremental run: merge into what is stored.
            const prs = new Map<string, PrLink>(full ? [] : (prev?.prs ?? []).map((p) => [prKey(p), p]));
            const brs = new Map<string, BranchLink>(full ? [] : (prev?.branches ?? []).map((b) => [brKey(b), b]));
            for (const [id, p] of newPrs ?? []) {
              const old = (prev?.prs ?? []).find((x) => prKey(x) === id);
              // Links found for a task for the first time (new task, new repository) are not "new" pull requests.
              if (!first && covered.has(`${t.id}|${k}`)) {
                if (!old) notes.push({ key: `pr-new:${id}`, kind: 'pr-new', taskId: t.id, title: 'Pull request baru', message: `${k}: ${p.title} (${p.repo} #${p.id})` });
                if (p.state === 'MERGED' && old && old.state !== 'MERGED') notes.push({ key: `pr-merged:${id}`, kind: 'pr-merged', taskId: t.id, title: 'Pull request di-merge', message: `${k}: ${p.title} (${p.repo} #${p.id})` });
              }
              prs.set(id, p);
            }
            for (const [id, b] of newBrs ?? []) brs.set(id, b);
            const prList = [...prs.values()].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
            if (prList.length || brs.size) {
              t.bitbucket = { prs: prList, branches: [...brs.values()], lastSyncedAt: at };
              linkedTasks++;
            } else delete t.bitbucket;
          }
          return { tasks, counts: { prs: prCount, branches: brCount, tasks: linkedTasks } };
        },
        at,
        full ? { scope: scope.length > MAX_SCOPE ? [] : scope, sig } : null,
      );
      await this.store.addNotificationsFiltered(notes);
      return { ...counts, at, full };
    } catch (e) {
      const err = asHttp(e);
      await this.store.setBitbucketError(err.message).catch(() => {});
      throw err;
    }
  }
}

function asHttp(e: unknown): HttpError {
  if (e instanceof HttpError) return e;
  if (e instanceof BitbucketError) return new HttpError(e.kind === 'config' ? 400 : 502, e.message);
  return new HttpError(500, 'Sync Bitbucket gagal karena kesalahan internal.');
}
