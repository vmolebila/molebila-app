import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { PublicCluster } from '../../../shared/inspector';
import { ShellActions, ShellNav, useShellTitle } from '../shell/ShellContext';
import { NavLinkItem, NavSection } from '../shell/nav';
import { btnGhost } from '../ui';
import { inspectorApi } from '../../lib/inspectorApi';
import ClusterSettings from './ClusterSettings';

const LAST_KEY = 'molebila.inspector.cluster.v1';

/** Loads the clusters and tracks the selected one. `preferred` (from the URL) wins over the last used one. */
export function useClusters(preferred: string | null) {
  const [clusters, setClusters] = useState<PublicCluster[] | null>(null);
  const [selected, setSelected] = useState<string>(preferred ?? '');
  const [error, setError] = useState('');

  useEffect(() => {
    inspectorApi
      .clusters()
      .then(setClusters)
      .catch((e: Error) => {
        setError(e.message);
        setClusters([]);
      });
  }, []);

  useEffect(() => {
    if (!clusters) return;
    setSelected((cur) => {
      const ids = clusters.map((c) => c.id);
      if (cur && ids.includes(cur)) return cur;
      if (preferred && ids.includes(preferred)) return preferred;
      const last = localStorage.getItem(LAST_KEY);
      if (last && ids.includes(last)) return last;
      return ids[0] ?? '';
    });
  }, [clusters, preferred]);

  const select = useCallback((id: string) => {
    setSelected(id);
    try {
      localStorage.setItem(LAST_KEY, id);
    } catch {
      /* storage unavailable */
    }
  }, []);

  return { clusters, setClusters, selected, select, cluster: clusters?.find((c) => c.id === selected) ?? null, error };
}

interface Props {
  title: string;
  clusters: PublicCluster[] | null;
  selected: string;
  onSelect: (id: string) => void;
  onClustersChange: (c: PublicCluster[]) => void;
  /** Extra controls on the right side of the header. */
  actions?: ReactNode;
  /** Query string to keep when switching tab (cluster only). */
  children: ReactNode;
}

export default function InspectorShell({ title, clusters, selected, onSelect, onClustersChange, actions, children }: Props) {
  const [settings, setSettings] = useState(false);
  const q = selected ? `?cluster=${encodeURIComponent(selected)}` : '';
  useShellTitle(title);
  return (
    <div className="min-h-full bg-surface p-6 text-on-surface">
      <ShellNav>
        <NavSection label="Server Monitoring">
          <nav aria-label="Server Monitoring sections" className="space-y-0.5">
            <NavLinkItem to={`/server-monitoring${q}`} end>
              Dashboard
            </NavLinkItem>
            <NavLinkItem to={`/server-monitoring/discover${q}`}>Discover</NavLinkItem>
          </nav>
        </NavSection>
      </ShellNav>
      <ShellActions>
        <label className="flex items-center gap-1.5 text-xs text-on-surface-variant">
          Cluster
          <select
            aria-label="Cluster"
            className="rounded-[10px] border border-outline-variant bg-surface-lowest px-2 py-1 text-xs text-on-surface focus:border-accent focus:outline-none"
            value={selected}
            disabled={!clusters?.length}
            onChange={(e) => onSelect(e.target.value)}
          >
            {!clusters?.length && <option value="">No cluster</option>}
            {clusters?.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {actions}
        <button type="button" className={`${btnGhost} !py-1 text-xs`} onClick={() => setSettings(true)}>
          Clusters
        </button>
      </ShellActions>
      <div>{children}</div>
      {settings && clusters && <ClusterSettings clusters={clusters} onClose={() => setSettings(false)} onSaved={onClustersChange} />}
    </div>
  );
}
