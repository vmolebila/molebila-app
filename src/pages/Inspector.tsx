import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { DASHBOARD_DAYS, type OverviewResult } from '../../shared/inspector';
import { HBars, TrendChart } from '../components/inspector/BarChart';
import InspectorShell, { useClusters } from '../components/inspector/Shell';
import { btnGhost } from '../components/ui';
import { inspectorApi } from '../lib/inspectorApi';
import { discoverUrl } from '../lib/inspectorLinks';

const dayLabel = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
const dayTitle = (ms: number) => new Date(ms).toLocaleDateString('en-GB', { weekday: 'short', day: '2-digit', month: 'short', year: 'numeric' });

function StatTile({ label, value, hint, tone }: { label: string; value: string; hint: string; tone?: 'error' | 'success' }) {
  return (
    <div className="rounded-[10px] border border-outline-variant bg-surface-lowest p-5">
      <p className="text-[12px] text-on-surface-variant">{label}</p>
      <p className={`tnum mt-1 font-mono text-[26px] font-semibold leading-8 ${tone === 'error' ? 'text-error' : tone === 'success' ? 'text-success' : ''}`}>{value}</p>
      <p className="mt-0.5 text-[12px] text-on-surface-variant">{hint}</p>
    </div>
  );
}
export default function Inspector() {
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const { clusters, setClusters, selected, select, cluster } = useClusters(params.get('cluster'));
  const [data, setData] = useState<OverviewResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    document.title = 'Server Monitoring · molebila';
  }, []);

  const load = useCallback(() => {
    if (!selected) return;
    setLoading(true);
    setError('');
    setData(null);
    inspectorApi
      .overview(selected)
      .then(setData)
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false));
  }, [selected]);

  useEffect(load, [load]);

  const onSelect = (id: string) => {
    select(id);
    setParams({ cluster: id }, { replace: true });
  };

  const trendBars = (data?.trend ?? []).map((b) => ({ label: dayLabel(b.from), value: b.count, title: `${dayTitle(b.from)}: ${b.count} errors. Open in Discover.` }));
  const groupBars = (data?.groups ?? []).map((g) => ({ label: g.key, value: g.count, title: `${g.count}x ${g.key}` }));

  return (
    <InspectorShell
      title="Dashboard"
      clusters={clusters}
      selected={selected}
      onSelect={onSelect}
      onClustersChange={setClusters}
      actions={
        <button type="button" className={`${btnGhost} !py-1 text-xs`} onClick={load} disabled={!selected || loading}>
          {loading ? 'Loading…' : 'Refresh'}
        </button>
      }
    >
      {clusters && clusters.length === 0 && (
        <p className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6 text-sm text-pm-mute" data-testid="no-clusters">
          No cluster configured. Press <b>Clusters</b> to add your OpenSearch clusters.
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded border border-error/40 bg-error/10 p-3 text-sm text-error">
          {error}
        </p>
      )}
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <h2 className="font-display text-[28px] font-semibold leading-9">Dashboard</h2>
          <p className="text-[14px] text-on-surface-variant">
            {cluster ? `Error logs of ${cluster.name} over the last ${DASHBOARD_DAYS} days.` : 'Pick or add an OpenSearch cluster to see its error logs.'}
          </p>
        </div>
      </div>
      {cluster && (
        <div className="mb-4 grid grid-cols-2 gap-4 lg:grid-cols-4" data-testid="stat-tiles">
          <StatTile label="Errors" value={data ? String(data.total) : '–'} hint={`last ${DASHBOARD_DAYS} days`} tone={data && data.total > 0 ? 'error' : 'success'} />
          <StatTile label="Services affected" value={data?.services ? String(data.services.length + (data.servicesOther ? 1 : 0)) : '–'} hint={cluster.services.length ? `of ${cluster.services.length} watched` : 'all services'} />
          <StatTile label="Error groups" value={data ? String(data.groups.length + (data.otherCount > 0 ? 1 : 0)) : '–'} hint="distinct messages" />
          <StatTile label="Peak day" value={data ? String(Math.max(0, ...data.trend.map((t) => t.count))) : '–'} hint="most errors in one day" />
        </div>
      )}
      {cluster && (
        <div className="grid gap-4 lg:grid-cols-[3fr_2fr]">
          <section className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6" aria-labelledby="trend-h">
            <div className="mb-2 flex items-baseline justify-between gap-2">
              <h2 id="trend-h" className="font-display text-[16px] font-semibold">
                Error log trend, last {DASHBOARD_DAYS} days
              </h2>
              {data && (
                <span className="text-xs text-pm-mute" data-testid="total-errors">
                  {data.total} errors{cluster.services.length ? ` in ${cluster.services.length} services` : ' in all services'}
                </span>
              )}
            </div>
            {loading && <p className="py-10 text-center text-xs text-pm-mute">Loading…</p>}
            {data && (
              <TrendChart
                bars={trendBars}
                onSelect={(i) => {
                  const b = data.trend[i];
                  nav(discoverUrl({ cluster: cluster.id, from: b.from, to: b.to - 1, filters: data.baseFilters }));
                }}
              />
            )}
          </section>
          <section className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6" aria-labelledby="groups-h">
            <h2 id="groups-h" className="mb-3 font-display text-[16px] font-semibold">
              Errors by occurrence
            </h2>
            {loading && <p className="py-10 text-center text-xs text-pm-mute">Loading…</p>}
            {data?.groupsError && (
              <p role="alert" className="text-xs text-error">
                {data.groupsError}
              </p>
            )}
            {data && groupBars.length === 0 && !data.groupsError && <p className="py-6 text-center text-xs text-pm-mute">No errors in this period.</p>}
            {data && groupBars.length > 0 && (
              <>
                <HBars
                  rows={groupBars}
                  onSelect={(i) =>
                    nav(
                      discoverUrl({
                        cluster: cluster.id,
                        from: data.range.from,
                        to: data.range.to,
                        filters: [
                          ...data.baseFilters,
                          cluster.groupField
                            ? { field: cluster.groupField, op: 'is', value: data.groups[i].key }
                            : { field: cluster.messageField, op: 'is', value: data.groups[i].phrase ?? data.groups[i].key },
                        ],
                      }),
                    )
                  }
                />
                {data.sampled !== undefined && (
                  <p className="mt-2 text-[11px] text-pm-mute">Grouped from the newest {data.sampled} errors. Numbers and ids in messages are ignored.</p>
                )}
                {data.otherCount > 0 && <p className="mt-2 text-[11px] text-pm-mute">+ {data.otherCount} more in other messages</p>}
              </>
            )}
          </section>
          {cluster.serviceField && (
            <section className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6 lg:col-span-2" aria-labelledby="services-h">
              <h2 id="services-h" className="mb-3 font-display text-[16px] font-semibold">
                Errors by service
              </h2>
              {loading && <p className="py-6 text-center text-xs text-pm-mute">Loading…</p>}
              {data?.servicesError && (
                <p role="alert" className="text-xs text-error">
                  Cannot load services: {data.servicesError}
                </p>
              )}
              {data?.services && data.services.length === 0 && <p className="py-6 text-center text-xs text-pm-mute">No errors in this period.</p>}
              {data?.services && data.services.length > 0 && (
                <>
                  <HBars
                    name="service"
                    rows={data.services.map((g) => ({ label: g.key, value: g.count, title: `${g.count} errors in ${g.key}` }))}
                    onSelect={(i) =>
                      nav(
                        discoverUrl({
                          cluster: cluster.id,
                          from: data.range.from,
                          to: data.range.to,
                          filters: [...data.baseFilters, { field: data.servicesField ?? cluster.serviceField, op: 'is', value: data.services![i].key }],
                        }),
                      )
                    }
                  />
                  {!!data.servicesOther && <p className="mt-2 text-[11px] text-pm-mute">+ {data.servicesOther} more in other services</p>}
                </>
              )}
            </section>
          )}
        </div>
      )}
    </InspectorShell>
  );
}
