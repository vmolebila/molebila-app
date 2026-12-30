import { useCallback, useEffect, useState } from 'react';
import { liteDbaApi } from './liteDbaApi';
interface Entry {
  names: string[];
  error: string;
}
/** Database names per connection, kept while the page is open so the navigator and the editor share one request. */
const cache = new Map<string, Entry>();
const inflight = new Map<string, Promise<Entry>>();
async function load(connectionId: string, force: boolean): Promise<Entry> {
  if (!force) {
    const hit = cache.get(connectionId);
    if (hit) return hit;
    const pending = inflight.get(connectionId);
    if (pending) return pending;
  }
  const p = liteDbaApi
    .listNavigator(connectionId, { level: 'databases' })
    .then((r): Entry => ({ names: r.nodes.map((n) => n.name), error: '' }))
    .catch((e: unknown): Entry => ({ names: [], error: e instanceof Error ? e.message : String(e) }))
    .then((entry) => {
      inflight.delete(connectionId);
      if (!entry.error) cache.set(connectionId, entry);
      return entry;
    });
  inflight.set(connectionId, p);
  return p;
}
export function forgetDatabases(connectionId?: string) {
  if (connectionId) cache.delete(connectionId);
  else cache.clear();
}
/** The databases on the server of one connection (`enabled` false: nothing is requested). */
export function useDatabases(connectionId: string | null | undefined, enabled = true) {
  const [state, setState] = useState<{ names: string[]; loading: boolean; error: string }>({ names: [], loading: false, error: '' });
  const run = useCallback(
    (force: boolean) => {
      if (!connectionId || !enabled) {
        setState({ names: [], loading: false, error: '' });
        return () => {};
      }
      let alive = true;
      const hit = !force ? cache.get(connectionId) : undefined;
      setState({ names: hit?.names ?? [], loading: !hit, error: '' });
      if (!hit) {
        void load(connectionId, force).then((e) => {
          if (alive) setState({ names: e.names, loading: false, error: e.error });
        });
      }
      return () => {
        alive = false;
      };
    },
    [connectionId, enabled],
  );
  useEffect(() => run(false), [run]);
  const reload = useCallback(() => {
    run(true);
  }, [run]);
  return { ...state, reload };
}
