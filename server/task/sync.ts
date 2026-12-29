import { HttpError } from '../fsutil.js';
import type { BitbucketResult, BitbucketSync } from './bitbucket/sync.js';
import type { JiraSync, SyncResult } from './jira/sync.js';
import type { TaskStore } from './store.js';

export interface CombinedSyncResult {
  jira?: SyncResult;
  bitbucket?: BitbucketResult;
  /** Parts that failed while another part worked (R13.7). */
  errors: string[];
}

/**
 * One "Sync" for the UI: Jira first (so new issue keys are known), then Bitbucket.
 * A failing part never undoes the other one. When every enabled part fails, the call fails.
 */
export class TaskSync {
  private inflight: Promise<CombinedSyncResult> | null = null;
  constructor(private store: TaskStore, private jira: JiraSync, private bitbucket: BitbucketSync) {}

  run(): Promise<CombinedSyncResult> {
    if (this.inflight) return this.inflight;
    const p = this.doRun().finally(() => {
      this.inflight = null;
    });
    this.inflight = p;
    return p;
  }

  private async doRun(): Promise<CombinedSyncResult> {
    const settings = (await this.store.bootstrap()).settings;
    const useJira = settings.jira.enabled;
    const useBb = settings.bitbucket.enabled;
    if (!useJira && !useBb) throw new HttpError(400, 'Aktifkan sync Jira atau Bitbucket di Pengaturan.');
    const out: CombinedSyncResult = { errors: [] };
    let attempted = 0;
    if (useJira) {
      attempted++;
      try {
        out.jira = await this.jira.run();
      } catch (e) {
        out.errors.push(`Jira: ${(e as Error).message}`);
      }
    }
    if (useBb) {
      attempted++;
      try {
        out.bitbucket = await this.bitbucket.run();
      } catch (e) {
        out.errors.push(`Bitbucket: ${(e as Error).message}`);
      }
    }
    if (out.errors.length === attempted) throw new HttpError(502, out.errors.join(' | '));
    return out;
  }
}
