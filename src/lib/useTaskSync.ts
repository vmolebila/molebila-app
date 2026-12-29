import { useCallback, useEffect, useRef, useState } from 'react';
import type { BitbucketInfo, JiraInfo, PublicSettings } from '../../shared/task';
import { taskApi } from './taskApi';

/**
 * Manual and automatic sync of Jira and Bitbucket (R11.2, R13.5). The timer lives in the browser, only while the Task page is open,
 * and pauses while the tab is hidden. A second trigger during a run is ignored: the server shares one run anyway.
 */
export function useTaskSync({ jira, bitbucket, settings, reload, notify }: { jira: JiraInfo; bitbucket: BitbucketInfo; settings: PublicSettings | null; reload: () => Promise<void>; notify: (kind: 'ok' | 'error', text: string) => void }) {
  const [running, setRunning] = useState(false);
  const runningRef = useRef(false);
  const lastSync = [jira.lastSyncAt, bitbucket.lastSyncAt].filter(Boolean).sort().at(-1);
  const lastRef = useRef<string | undefined>(lastSync);
  lastRef.current = lastSync;
  // A failed run does not move `lastSyncAt`, so remember attempts too: a bad token must not be retried every tick.
  const attemptRef = useRef(0);

  const syncNow = useCallback(
    async (quiet = false) => {
      if (runningRef.current) return;
      runningRef.current = true;
      attemptRef.current = Date.now();
      setRunning(true);
      try {
        const r = await taskApi.sync();
        await reload();
        const parts: string[] = [];
        if (r.jira) parts.push(`Jira: ${r.jira.created} baru, ${r.jira.updated} diperbarui, ${r.jira.missing} diarsipkan, ${r.jira.restored} dipulihkan${r.jira.capped ? ' (dibatasi 2.000 issue)' : ''}`);
        if (r.bitbucket) parts.push(`Bitbucket: ${r.bitbucket.prs} PR dan ${r.bitbucket.branches} branch tertaut ke ${r.bitbucket.tasks} task`);
        const changed = r.jira && (r.jira.created || r.jira.updated || r.jira.missing || r.jira.restored);
        if (r.errors.length) notify('error', `Sync sebagian gagal. ${r.errors.join(' | ')}`);
        else if (!quiet || changed) notify('ok', `Sync selesai. ${parts.join('. ')}.`);
      } catch (e) {
        await reload().catch(() => {});
        notify('error', (e as Error).message);
      } finally {
        runningRef.current = false;
        setRunning(false);
      }
    },
    [reload, notify],
  );

  const auto = Boolean((jira.configured || bitbucket.configured) && settings?.jira.autoSync);
  const intervalMin = settings?.jira.intervalMin ?? 15;
  useEffect(() => {
    if (!auto) return;
    const stale = () => {
      const last = Math.max(lastRef.current ? Date.parse(lastRef.current) : 0, attemptRef.current);
      return Date.now() - last >= intervalMin * 60_000;
    };
    const tick = () => {
      if (document.visibilityState === 'visible' && stale()) void syncNow(true);
    };
    tick();
    const id = window.setInterval(tick, 30_000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [auto, intervalMin, syncNow]);

  return { running, syncNow };
}

/** True when a Jira task has not been synced for more than twice the interval (R8.6). */
export const isStale = (lastSyncedAt: string | undefined, intervalMin: number, now = Date.now()): boolean => {
  const t = lastSyncedAt ? Date.parse(lastSyncedAt) : NaN;
  return Number.isNaN(t) || now - t > 2 * intervalMin * 60_000;
};
