import { Fragment, useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { MAX_RESULT_WINDOW, type FilterOp, type InspectorFilter, type SearchResult, type SortSpec } from '../../shared/inspector';
import InspectorShell, { useClusters } from '../components/inspector/Shell';
import { btnGhost, btnPrimary } from '../components/ui';
import { useAuth } from '../lib/auth';
import { inspectorApi } from '../lib/inspectorApi';
import { RANGE_PRESETS, describeFilter, parseFilters } from '../lib/inspectorLinks';

const PAGE_SIZE = 100;

type Range = { kind: 'preset'; id: string } | { kind: 'abs'; from: number; to: number };

interface Applied {
  q: string;
  filters: InspectorFilter[];
  range: Range;
  sort: SortSpec | null;
  page: number;
}

interface SavedFilter {
  id: string;
  name: string;
  q: string;
  filters: InspectorFilter[];
  sort: SortSpec | null;
}

const savedKey = (user: string) => `molebila.inspector.saved.v1:${user}`;
const colsKey = (user: string, cluster: string) => `molebila.inspector.cols.v1:${user}:${cluster}`;

function readJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}
function writeJson(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* storage full or blocked: the setting just does not persist */
  }
}

const pad = (n: number) => String(n).padStart(2, '0');
const toLocalInput = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
};

const resolveRange = (r: Range, now: number) => {
  if (r.kind === 'abs') return { from: r.from, to: r.to };
  const ms = RANGE_PRESETS.find((p) => p.id === r.id)?.ms ?? 86_400_000;
  return { from: now - ms, to: now };
};

const cell = (v: unknown): string => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

function initialApplied(p: URLSearchParams): Applied {
  const from = Number(p.get('from'));
  const to = Number(p.get('to'));
  const preset = p.get('range');
  let range: Range = { kind: 'preset', id: '24h' };
  if (p.get('from') && p.get('to') && Number.isFinite(from) && Number.isFinite(to) && from <= to) range = { kind: 'abs', from, to };
  else if (preset && RANGE_PRESETS.some((r) => r.id === preset)) range = { kind: 'preset', id: preset };
  const [field, order] = (p.get('sort') ?? '').split(':');
  const sort: SortSpec | null = field && (order === 'asc' || order === 'desc') ? { field, order } : null;
  return { q: p.get('q') ?? '', filters: parseFilters(p.get('f')), range, sort, page: 1 };
}

export default function Discover() {
  const { user } = useAuth();
  const userKey = user?.email ?? 'local';
  const [params, setParams] = useSearchParams();
  const { clusters, setClusters, selected, select, cluster } = useClusters(params.get('cluster'));

  const [applied, setApplied] = useState<Applied>(() => initialApplied(params));
  const [draftQ, setDraftQ] = useState(applied.q);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [mappingFields, setMappingFields] = useState<string[]>([]);
  const [fieldsError, setFieldsError] = useState('');
  const [columns, setColumns] = useState<string[]>([]);
  const [fieldSearch, setFieldSearch] = useState('');
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [saved, setSaved] = useState<SavedFilter[]>(() => readJson<SavedFilter[]>(savedKey(userKey), []));
  const [runKey, setRunKey] = useState(0);

  useEffect(() => {
    document.title = 'Server Monitoring · Discover · molebila';
  }, []);

  // Columns: the saved choice for this cluster, otherwise only the message field.
  useEffect(() => {
    if (!cluster) return;
    const stored = readJson<string[] | null>(colsKey(userKey, cluster.id), null);
    setColumns(stored && stored.length ? stored : [cluster.messageField]);
    setMappingFields([]);
    setFieldsError('');
    inspectorApi.fields(cluster.id).then(setMappingFields).catch((e: Error) => {
      setMappingFields([]);
      setFieldsError(e.message);
    });
  }, [cluster?.id, cluster?.messageField, userKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const changeColumns = (next: string[]) => {
    setColumns(next);
    if (cluster) writeJson(colsKey(userKey, cluster.id), next);
  };

  // URL mirrors the state, so a Discover page can be shared and reloaded.
  useEffect(() => {
    if (!selected) return;
    const p = new URLSearchParams({ cluster: selected });
    if (applied.range.kind === 'abs') {
      p.set('from', String(applied.range.from));
      p.set('to', String(applied.range.to));
    } else p.set('range', applied.range.id);
    if (applied.q) p.set('q', applied.q);
    if (applied.filters.length) p.set('f', JSON.stringify(applied.filters));
    if (applied.sort) p.set('sort', `${applied.sort.field}:${applied.sort.order}`);
    setParams(p, { replace: true });
  }, [selected, applied, setParams]);

  // Search.
  useEffect(() => {
    if (!selected) return;
    let stale = false;
    const { from, to } = resolveRange(applied.range, Date.now());
    setLoading(true);
    setError('');
    inspectorApi
      .search(selected, { from, to, q: applied.q || undefined, filters: applied.filters, sort: applied.sort ?? undefined, page: applied.page, size: PAGE_SIZE })
      .then((r) => !stale && (setResult(r), setOpen(new Set())))
      .catch((e: Error) => {
        if (stale) return;
        setResult(null);
        setError(e.message);
      })
      .finally(() => !stale && setLoading(false));
    return () => {
      stale = true;
    };
  }, [selected, applied, runKey]);

  const update = (p: Partial<Applied>) => setApplied((a) => ({ ...a, page: 1, ...p }));

  const fields = useMemo(() => {
    const s = new Set<string>([...mappingFields, ...columns]);
    for (const h of result?.hits ?? []) for (const k of Object.keys(h.doc)) s.add(k);
    return [...s].sort();
  }, [mappingFields, columns, result]);

  const timeField = cluster?.timeField ?? '@timestamp';
  const effectiveSort: SortSpec = applied.sort ?? { field: timeField, order: 'desc' };

  const toggleSort = (field: string) => {
    if (effectiveSort.field !== field) update({ sort: { field, order: 'asc' } });
    else if (effectiveSort.order === 'asc') update({ sort: { field, order: 'desc' } });
    else update({ sort: field === timeField ? { field, order: 'asc' } : null });
  };

  const addFilter = (f: InspectorFilter) => update({ filters: [...applied.filters, f] });

  const submitQuery = (e: FormEvent) => {
    e.preventDefault();
    if (draftQ === applied.q) setRunKey((k) => k + 1);
    else update({ q: draftQ });
  };

  const persistSaved = (next: SavedFilter[]) => {
    setSaved(next);
    writeJson(savedKey(userKey), next);
  };
  const saveCurrent = () => {
    const name = window.prompt('Name for this filter');
    if (!name || !name.trim()) return;
    persistSaved([...saved, { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, name: name.trim().slice(0, 60), q: applied.q, filters: applied.filters, sort: applied.sort }]);
  };
  const applySaved = (s: SavedFilter) => {
    setDraftQ(s.q);
    update({ q: s.q, filters: s.filters, sort: s.sort });
  };

  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= columns.length) return;
    const next = [...columns];
    [next[i], next[j]] = [next[j], next[i]];
    changeColumns(next);
  };
  const toggleColumn = (f: string) => {
    if (columns.includes(f)) {
      if (columns.length > 1) changeColumns(columns.filter((c) => c !== f));
    } else changeColumns([...columns, f]);
  };

  const onSelectCluster = useCallback(
    (id: string) => {
      select(id);
      setApplied((a) => ({ ...a, filters: [], page: 1, sort: null }));
      setResult(null);
    },
    [select],
  );

  const range = applied.range;
  const shownFields = fields.filter((f) => !columns.includes(f) && f.toLowerCase().includes(fieldSearch.toLowerCase()));
  const lastPage = result ? Math.max(1, Math.ceil(Math.min(result.total, MAX_RESULT_WINDOW) / PAGE_SIZE)) : 1;

  return (
    <InspectorShell title="Discover" clusters={clusters} selected={selected} onSelect={onSelectCluster} onClustersChange={setClusters}>
      {clusters && clusters.length === 0 && (
        <p className="rounded-[10px] border border-outline-variant bg-surface-lowest p-6 text-sm text-pm-mute" data-testid="no-clusters">
          No cluster configured. Press <b>Clusters</b> to add your OpenSearch clusters.
        </p>
      )}
      {cluster && (
        <div className="grid gap-4 md:grid-cols-[240px_1fr]">
          {/* Fields */}
          <aside className="space-y-3 rounded-[10px] border border-outline-variant bg-surface-lowest p-3 text-xs" aria-label="Fields">
            <div>
              <h2 className="mb-1 font-semibold">Selected columns</h2>
              <ul className="space-y-0.5" data-testid="selected-columns">
                {columns.map((c, i) => (
                  <li key={c} className="flex items-center gap-1">
                    <span className="min-w-0 flex-1 truncate font-mono" title={c}>
                      {c}
                    </span>
                    <button type="button" aria-label={`Move ${c} up`} className="px-1 text-pm-mute hover:text-on-surface disabled:opacity-30" disabled={i === 0} onClick={() => move(i, -1)}>
                      ↑
                    </button>
                    <button type="button" aria-label={`Move ${c} down`} className="px-1 text-pm-mute hover:text-on-surface disabled:opacity-30" disabled={i === columns.length - 1} onClick={() => move(i, 1)}>
                      ↓
                    </button>
                    <button type="button" aria-label={`Remove column ${c}`} className="px-1 text-pm-mute hover:text-error disabled:opacity-30" disabled={columns.length === 1} onClick={() => toggleColumn(c)}>
                      ✕
                    </button>
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <h2 className="mb-1 font-semibold">Available fields</h2>
              <input
                aria-label="Search fields"
                placeholder="Search fields"
                value={fieldSearch}
                onChange={(e) => setFieldSearch(e.target.value)}
                className="mb-1 w-full rounded border border-pm-border bg-pm-bg px-2 py-1 text-xs focus:border-pm-orange focus:outline-none"
              />
              <ul className="max-h-[50vh] space-y-0.5 overflow-auto" data-testid="available-fields">
                {shownFields.map((f) => (
                  <li key={f}>
                    <button type="button" className="flex w-full items-center gap-1 rounded px-1 py-0.5 text-left hover:bg-surface-high" onClick={() => toggleColumn(f)} title={`Add column ${f}`}>
                      <span className="text-pm-mute">+</span>
                      <span className="truncate font-mono">{f}</span>
                    </button>
                  </li>
                ))}
                {shownFields.length === 0 && <li className="text-pm-mute">No fields.</li>}
                {fieldsError && (
                  <li role="alert" className="text-error">
                    Cannot load fields: {fieldsError}
                  </li>
                )}
              </ul>
            </div>
          </aside>

          <section className="min-w-0 space-y-3">
            {/* Query bar */}
            <div className="space-y-2 rounded-[10px] border border-outline-variant bg-surface-lowest p-3">
              <form onSubmit={submitQuery} className="flex flex-wrap items-center gap-2">
                <input
                  aria-label="Search query"
                  placeholder='Search, e.g. timeout AND service:"payment"'
                  value={draftQ}
                  onChange={(e) => setDraftQ(e.target.value)}
                  className="min-w-[14rem] flex-1 rounded border border-pm-border bg-pm-bg px-2 py-1.5 text-xs focus:border-pm-orange focus:outline-none"
                />
                <select
                  aria-label="Time range"
                  value={range.kind === 'abs' ? 'custom' : range.id}
                  onChange={(e) => {
                    const v = e.target.value;
                    if (v === 'custom') {
                      const r = resolveRange(range, Date.now());
                      update({ range: { kind: 'abs', from: r.from, to: r.to } });
                    } else update({ range: { kind: 'preset', id: v } });
                  }}
                  className="rounded border border-pm-border bg-pm-bg px-2 py-1.5 text-xs focus:border-pm-orange focus:outline-none"
                >
                  {RANGE_PRESETS.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.label}
                    </option>
                  ))}
                  <option value="custom">Custom range</option>
                </select>
                {range.kind === 'abs' && (
                  <>
                    <input
                      type="datetime-local"
                      aria-label="From"
                      value={toLocalInput(range.from)}
                      onChange={(e) => {
                        const t = new Date(e.target.value).getTime();
                        if (Number.isFinite(t) && t <= range.to) update({ range: { kind: 'abs', from: t, to: range.to } });
                      }}
                      className="rounded border border-pm-border bg-pm-bg px-2 py-1 text-xs"
                    />
                    <input
                      type="datetime-local"
                      aria-label="To"
                      value={toLocalInput(range.to)}
                      onChange={(e) => {
                        const t = new Date(e.target.value).getTime();
                        if (Number.isFinite(t) && t >= range.from) update({ range: { kind: 'abs', from: range.from, to: t + 59_999 } });
                      }}
                      className="rounded border border-pm-border bg-pm-bg px-2 py-1 text-xs"
                    />
                  </>
                )}
                <button type="submit" className={`${btnPrimary} !py-1.5`}>
                  Search
                </button>
              </form>

              <FilterBar fields={fields} onAdd={addFilter} />

              {applied.filters.length > 0 && (
                <ul className="flex flex-wrap gap-1.5" aria-label="Active filters" data-testid="filter-chips">
                  {applied.filters.map((f, i) => (
                    <li key={i} className="flex max-w-full items-center gap-1 rounded-full border border-pm-border bg-pm-bg px-2 py-0.5 text-[11px]">
                      <span className="truncate font-mono" title={describeFilter(f)}>
                        {describeFilter(f)}
                      </span>
                      <button type="button" aria-label={`Remove filter ${describeFilter(f)}`} className="text-pm-mute hover:text-error" onClick={() => update({ filters: applied.filters.filter((_, j) => j !== i) })}>
                        ✕
                      </button>
                    </li>
                  ))}
                </ul>
              )}

              <div className="flex flex-wrap items-center gap-2 text-xs">
                <button type="button" className={`${btnGhost} !py-1 text-xs`} onClick={saveCurrent} disabled={!applied.q && applied.filters.length === 0}>
                  Save filter
                </button>
                <select
                  aria-label="Saved filters"
                  value=""
                  onChange={(e) => {
                    const s = saved.find((x) => x.id === e.target.value);
                    if (s) applySaved(s);
                  }}
                  className="rounded border border-pm-border bg-pm-bg px-2 py-1 text-xs focus:border-pm-orange focus:outline-none"
                  disabled={saved.length === 0}
                >
                  <option value="">{saved.length ? `Saved filters (${saved.length})` : 'No saved filters'}</option>
                  {saved.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                {saved.length > 0 && (
                  <details className="relative">
                    <summary className="cursor-pointer list-none rounded border border-pm-border px-2 py-1 text-pm-mute hover:text-on-surface">Manage</summary>
                    <ul className="absolute z-10 mt-1 w-64 space-y-1 rounded-[10px] border border-outline-variant bg-surface-lowest p-2 shadow-xl">
                      {saved.map((s) => (
                        <li key={s.id} className="flex items-center gap-2">
                          <span className="min-w-0 flex-1 truncate">{s.name}</span>
                          <button type="button" aria-label={`Delete saved filter ${s.name}`} className="text-pm-mute hover:text-error" onClick={() => persistSaved(saved.filter((x) => x.id !== s.id))}>
                            Delete
                          </button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
                <span className="ml-auto text-pm-mute" data-testid="result-count" aria-live="polite">
                  {loading ? 'Loading…' : result ? `${result.totalRelation === 'gte' ? '≥' : ''}${result.total.toLocaleString('en-US')} hits` : ''}
                </span>
              </div>
            </div>

            {error && (
              <p role="alert" className="rounded border border-error/40 bg-error/10 p-3 text-sm text-error">
                {error}
              </p>
            )}

            {/* Results */}
            <div className="overflow-auto rounded-[10px] border border-outline-variant bg-surface-lowest">
              <table className="w-full border-collapse text-xs" data-testid="results">
                <thead>
                  <tr className="border-b border-pm-border text-left text-pm-mute">
                    <th className="w-8 px-2 py-2" aria-label="Expand" />
                    {columns.map((c) => {
                      const active = effectiveSort.field === c;
                      return (
                        <th key={c} className="px-2 py-2 font-semibold" aria-sort={active ? (effectiveSort.order === 'asc' ? 'ascending' : 'descending') : 'none'}>
                          <button type="button" className="flex items-center gap-1 hover:text-on-surface" onClick={() => toggleSort(c)} title={`Sort by ${c}`}>
                            <span className="font-mono">{c}</span>
                            <span aria-hidden="true">{active ? (effectiveSort.order === 'asc' ? '▲' : '▼') : ''}</span>
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {result?.hits.map((h) => {
                    const isOpen = open.has(h.id);
                    return (
                      <Fragment key={`${h.index}/${h.id}`}>
                        <tr className="border-b border-pm-border/60 align-top hover:bg-surface-container" data-testid="row">
                          <td className="px-2 py-1.5">
                            <button
                              type="button"
                              aria-expanded={isOpen}
                              aria-label={isOpen ? 'Collapse document' : 'Expand document'}
                              className="text-pm-mute hover:text-on-surface"
                              onClick={() =>
                                setOpen((s) => {
                                  const n = new Set(s);
                                  if (n.has(h.id)) n.delete(h.id);
                                  else n.add(h.id);
                                  return n;
                                })
                              }
                            >
                              {isOpen ? '▾' : '▸'}
                            </button>
                          </td>
                          {columns.map((c) => (
                            <td key={c} className="max-w-[40rem] px-2 py-1.5 font-mono">
                              <div className="line-clamp-3 whitespace-pre-wrap break-words">{cell(h.doc[c])}</div>
                            </td>
                          ))}
                        </tr>
                        {isOpen && (
                          <tr className="border-b border-pm-border/60 bg-pm-bg" data-testid="row-detail">
                            <td />
                            <td colSpan={Math.max(1, columns.length)} className="px-2 py-2">
                              <table className="w-full text-xs">
                                <tbody>
                                  {Object.keys(h.doc)
                                    .sort()
                                    .map((k) => (
                                      <tr key={k} className="align-top">
                                        <td className="w-24 whitespace-nowrap py-0.5 pr-2">
                                          <button type="button" aria-label={`Filter for ${k}`} title="Filter for value" className="px-1 text-pm-mute hover:text-success" onClick={() => addFilter({ field: k, op: 'is', value: cell(h.doc[k]) })}>
                                            +
                                          </button>
                                          <button type="button" aria-label={`Filter out ${k}`} title="Filter out value" className="px-1 text-pm-mute hover:text-error" onClick={() => addFilter({ field: k, op: 'is_not', value: cell(h.doc[k]) })}>
                                            −
                                          </button>
                                          <button type="button" aria-label={`Toggle column ${k}`} title="Toggle column" className="px-1 text-pm-mute hover:text-on-surface" onClick={() => toggleColumn(k)}>
                                            ▥
                                          </button>
                                        </td>
                                        <td className="w-56 py-0.5 pr-2 font-mono text-pm-mute">{k}</td>
                                        <td className="whitespace-pre-wrap break-words py-0.5 font-mono">{cell(h.doc[k])}</td>
                                      </tr>
                                    ))}
                                </tbody>
                              </table>
                            </td>
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
              {result && result.hits.length === 0 && !loading && <p className="p-6 text-center text-xs text-pm-mute">No results for this time range and filters.</p>}
            </div>

            {result && result.total > 0 && (
              <div className="flex items-center justify-end gap-2 text-xs">
                <span className="text-pm-mute">
                  Page {applied.page} of {lastPage}
                </span>
                <button type="button" className={`${btnGhost} !py-1 text-xs`} disabled={applied.page <= 1 || loading} onClick={() => setApplied((a) => ({ ...a, page: a.page - 1 }))}>
                  Previous
                </button>
                <button type="button" className={`${btnGhost} !py-1 text-xs`} disabled={applied.page >= lastPage || loading} onClick={() => setApplied((a) => ({ ...a, page: a.page + 1 }))}>
                  Next
                </button>
              </div>
            )}
          </section>
        </div>
      )}
    </InspectorShell>
  );
}

const OPS: { id: FilterOp; label: string; needsValue: boolean }[] = [
  { id: 'is', label: 'is', needsValue: true },
  { id: 'is_not', label: 'is not', needsValue: true },
  { id: 'exists', label: 'exists', needsValue: false },
  { id: 'not_exists', label: 'does not exist', needsValue: false },
];

function FilterBar({ fields, onAdd }: { fields: string[]; onAdd: (f: InspectorFilter) => void }) {
  const [field, setField] = useState('');
  const [op, setOp] = useState<FilterOp>('is');
  const [value, setValue] = useState('');
  const needsValue = OPS.find((o) => o.id === op)?.needsValue ?? true;
  const ok = field.trim() !== '' && (!needsValue || value !== '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!ok) return;
    onAdd(needsValue ? { field: field.trim(), op, value } : { field: field.trim(), op });
    setValue('');
  };
  return (
    <form onSubmit={submit} className="flex flex-wrap items-center gap-2 text-xs" aria-label="Add filter">
      <input
        aria-label="Filter field"
        list="inspector-fields"
        placeholder="Field"
        value={field}
        onChange={(e) => setField(e.target.value)}
        className="w-44 rounded border border-pm-border bg-pm-bg px-2 py-1 font-mono focus:border-pm-orange focus:outline-none"
      />
      <datalist id="inspector-fields">
        {fields.map((f) => (
          <option key={f} value={f} />
        ))}
      </datalist>
      <select aria-label="Filter operator" value={op} onChange={(e) => setOp(e.target.value as FilterOp)} className="rounded border border-pm-border bg-pm-bg px-2 py-1 focus:border-pm-orange focus:outline-none">
        {OPS.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
      {needsValue && (
        <input
          aria-label="Filter value"
          placeholder="Value"
          value={value}
          onChange={(e) => setValue(e.target.value)}
          className="w-52 rounded border border-pm-border bg-pm-bg px-2 py-1 font-mono focus:border-pm-orange focus:outline-none"
        />
      )}
      <button type="submit" className={`${btnGhost} !py-1 text-xs`} disabled={!ok}>
        Add filter
      </button>
    </form>
  );
}
