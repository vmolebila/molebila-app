import { useEffect, useMemo, useRef, useState } from 'react';
import { buildVarMap, maskValue } from '../../shared/resolver';
import { download, envApi } from '../lib/api';
import { uid } from '../lib/kv';
import type { Doc } from '../lib/types';
import { Modal, btn, btnGhost, btnPrimary } from './ui';

export const SECRET_NOTE = 'Secret values are only masked on screen. They are stored as plain text in the local JSON files under data/environments/.';
const MANAGE = '__manage__';

// ---------- selector + quick look ----------

export function EnvSelector({ environments, value, onChange, onManage }: { environments: Doc[]; value: string | null; onChange: (id: string | null) => void; onManage: () => void }) {
  return (
    <select
      aria-label="Environment"
      data-testid="env-select"
      className="pm-input max-w-[11rem] !py-1 sm:max-w-[14rem]"
      value={value ?? ''}
      onChange={(e) => {
        if (e.target.value === MANAGE) onManage();
        else onChange(e.target.value || null);
      }}
    >
      <option value="">No Environment</option>
      {environments.map((e) => (
        <option key={e.id} value={e.id}>
          {e.name}
        </option>
      ))}
      <option value={MANAGE}>Manage environments…</option>
    </select>
  );
}

interface ScopeRows {
  scope: 'environment' | 'collection' | 'globals';
  title: string;
  empty: string;
  values: Doc[];
}

export function QuickLook({ env, globals, collection, onManage }: { env: Doc | null; globals: Doc; collection: Doc | null; onManage: () => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', onDoc);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDoc);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const map = useMemo(() => buildVarMap({ environment: env?.values, collection: collection?.variable, globals: globals.values }), [env, collection, globals]);
  const sections: ScopeRows[] = [
    { scope: 'environment', title: env ? `Environment · ${env.name}` : 'Environment', empty: env ? 'No variables.' : 'No environment selected.', values: env?.values ?? [] },
    { scope: 'collection', title: collection ? `Collection · ${collection.info?.name}` : 'Collection', empty: collection ? 'No variables.' : 'Active request is not in a collection.', values: collection?.variable ?? [] },
    { scope: 'globals', title: 'Globals', empty: 'No variables.', values: globals.values ?? [] },
  ];

  return (
    <div ref={ref} className="relative">
      <button aria-label="Environment quick look" aria-expanded={open} data-testid="env-quicklook" onClick={() => setOpen((o) => !o)} className="flex h-7 w-8 items-center justify-center rounded border border-pm-border text-pm-mute hover:bg-surface-high hover:text-on-surface">
        <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
          <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
          <circle cx="12" cy="12" r="3" />
        </svg>
      </button>
      {open && (
        <div role="dialog" aria-label="Variables quick look" data-testid="quicklook-panel" className="pm-scroll absolute right-0 top-full z-50 mt-1 max-h-[70vh] w-[22rem] max-w-[92vw] overflow-y-auto rounded border border-pm-border bg-surface-low p-3 text-[12.5px] shadow-2xl">
          {sections.map((s) => (
            <section key={s.title} className="mb-3">
              <h3 className="mb-1 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">{s.title}</h3>
              {s.values.length === 0 ? (
                <p className="text-pm-mute">{s.empty}</p>
              ) : (
                <table className="w-full border-collapse">
                  <tbody>
                    {s.values.map((v, i) => {
                      const off = v.enabled === false || v.disabled === true;
                      const overridden = !off && map.get(v.key)?.scope !== s.scope;
                      return (
                        <tr key={`${v.key}-${i}`} className={off ? 'opacity-40' : ''}>
                          <td className="w-2/5 truncate py-0.5 pr-2 font-mono text-warning">{v.key}</td>
                          <td className="break-all py-0.5 font-mono">
                            {v.type === 'secret' ? maskValue(String(v.value ?? '')) : String(v.value ?? '')}
                            {off && <span className="ml-1 text-[11px] text-pm-mute">(disabled)</span>}
                            {overridden && <span className="ml-1 text-[11px] text-pm-mute">(overridden)</span>}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </section>
          ))}
          <p className="text-[11px] text-pm-mute">Precedence: environment, then collection, then globals.</p>
          <button
            className={`${btnGhost} mt-2 w-full !py-1 text-xs`}
            onClick={() => {
              setOpen(false);
              onManage();
            }}
          >
            Manage environments
          </button>
        </div>
      )}
    </div>
  );
}

// ---------- manager ----------

interface Row {
  id: string;
  key: string;
  value: string;
  type: string;
  enabled: boolean;
  extra: Doc;
  reveal: boolean;
}
const empty = (): Row => ({ id: uid(), key: '', value: '', type: 'default', enabled: true, extra: {}, reveal: false });
const toRows = (values: Doc[] = []): Row[] => [
  ...values.map((v) => {
    const { key, value, type, enabled, ...extra } = v;
    return { id: uid(), key: String(key ?? ''), value: String(value ?? ''), type: type === 'secret' ? 'secret' : 'default', enabled: enabled !== false, extra, reveal: false };
  }),
  empty(),
];
const fromRows = (rows: Row[]) => rows.filter((r) => r.key.trim() !== '').map((r) => ({ ...r.extra, key: r.key.trim(), value: r.value, type: r.type, enabled: r.enabled }));
const trailing = (rows: Row[]) => {
  const l = rows[rows.length - 1];
  return l && !l.key && !l.value ? rows : [...rows, empty()];
};

interface ManagerProps {
  environments: Doc[];
  globals: Doc;
  initialId?: string | null;
  onClose: () => void;
  /** Called after any change on disk so the page reloads environments/globals. */
  onChanged: () => Promise<void>;
  onDeleted: (id: string) => void;
  /** Render in the page instead of a floating dialog. */
  embedded?: boolean;
}

export function EnvironmentManager({ environments, globals, initialId, onClose, onChanged, onDeleted, embedded }: ManagerProps) {
  const [sel, setSel] = useState<string>(initialId ?? environments[0]?.id ?? 'globals');
  const [name, setName] = useState('');
  const [rows, setRows] = useState<Row[]>([empty()]);
  const [dirty, setDirty] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [msg, setMsg] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importText, setImportText] = useState('');

  const current = sel === 'globals' ? globals : environments.find((e) => e.id === sel);

  // Load the working copy when the selection (or the saved doc) changes and nothing is being edited.
  const loadedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!current) return;
    if (loadedFor.current === sel && dirty) return;
    loadedFor.current = sel;
    setName(String(current.name ?? ''));
    setRows(toRows(current.values));
    setDirty(false);
    setConfirmDelete(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sel, current]);

  useEffect(() => {
    if (!current && sel !== 'globals') setSel(environments[0]?.id ?? 'globals');
  }, [current, sel, environments]);

  const flash = (m: string) => {
    setMsg(m);
    window.setTimeout(() => setMsg((x) => (x === m ? '' : x)), 2500);
  };

  const save = async (): Promise<boolean> => {
    if (!current) return true;
    setErr('');
    if (sel !== 'globals' && !name.trim()) {
      setErr('Environment name is required.');
      return false;
    }
    setBusy(true);
    try {
      if (sel === 'globals') await envApi.saveGlobals({ ...globals, values: fromRows(rows) });
      else await envApi.save(sel, { ...current, name: name.trim(), values: fromRows(rows) });
      setDirty(false);
      await onChanged();
      flash('Saved');
      return true;
    } catch (e) {
      setErr((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };

  const select = async (id: string) => {
    if (id === sel) return;
    if (dirty && !(await save())) return; // auto-save edits before switching
    setImporting(false);
    setSel(id);
  };

  const create = async () => {
    if (dirty && !(await save())) return;
    const names = new Set(environments.map((e) => e.name));
    let n = 'New Environment';
    for (let i = 2; names.has(n); i++) n = `New Environment ${i}`;
    try {
      const env = await envApi.create(n);
      await onChanged();
      setImporting(false);
      setSel(env.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const duplicate = async () => {
    if (dirty && !(await save())) return;
    try {
      const env = await envApi.duplicate(sel);
      await onChanged();
      setSel(env.id);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const remove = async () => {
    try {
      await envApi.remove(sel);
      onDeleted(sel);
      setDirty(false);
      setSel('globals');
      await onChanged();
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const doImport = async () => {
    setErr('');
    if (!importText.trim()) {
      setErr('Choose a file or paste the environment JSON first.');
      return;
    }
    try {
      const env = await envApi.importData(importText);
      await onChanged();
      setImporting(false);
      setImportText('');
      setSel(env.id);
      flash(`Imported "${env.name}"`);
    } catch (e) {
      setErr((e as Error).message);
    }
  };

  const update = (id: string, patch: Partial<Row>) => {
    setRows((rs) => trailing(rs.map((r) => (r.id === id ? { ...r, ...patch } : r))));
    if (!('reveal' in patch && Object.keys(patch).length === 1)) setDirty(true);
  };

  const item = (id: string, label: string, testid: string) => (
    <li key={id}>
      <button
        onClick={() => void select(id)}
        data-testid={testid}
        aria-current={sel === id && !importing}
        className={`block w-full truncate rounded-[10px] px-2.5 py-1.5 text-left text-[13px] ${sel === id && !importing ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-pm-text hover:bg-surface-container'}`}
      >
        {label}
      </button>
    </li>
  );

  // In the page there is no Close button: leaving the section saves pending edits.
  const latest = useRef({ dirty, save });
  latest.current = { dirty, save };
  useEffect(() => {
    if (!embedded) return;
    return () => {
      if (latest.current.dirty) void latest.current.save();
    };
  }, [embedded]);
  // Closing never loses edits: pending changes are saved first.
  const close = async () => {
    if (dirty && !(await save())) return;
    onClose();
  };

  const content = (
    <>
      <div className={embedded ? 'flex min-h-[26rem] flex-col gap-4 sm:flex-row' : '-mx-1 flex max-h-[75vh] min-h-[22rem] flex-col gap-3 sm:flex-row'} data-testid="env-manager">
        <nav aria-label="Environments" className="flex shrink-0 flex-col sm:w-48">
          <div className="mb-2 flex gap-2">
            <button className={`${btnGhost} flex-1 !py-1 text-xs`} onClick={() => void create()} data-testid="env-new">New</button>
            <button className={`${btnGhost} flex-1 !py-1 text-xs`} onClick={() => { setErr(''); setImporting(true); }} data-testid="env-import">Import</button>
          </div>
          <ul className="pm-scroll max-h-40 overflow-y-auto sm:max-h-none sm:flex-1">
            {item('globals', 'Globals', 'env-item-globals')}
            {environments.length === 0 && <li className="px-2 py-1 text-xs text-pm-mute">No environments yet.</li>}
            {environments.map((e) => item(e.id, e.name, `env-item-${e.name}`))}
          </ul>
        </nav>

        <div className="min-w-0 flex-1 overflow-y-auto pm-scroll">
          {importing ? (
            <div className="space-y-2 text-[13px]">
              <h3 className="font-semibold">Import environment</h3>
              <p className="text-xs text-pm-mute">Postman environment or globals export (.json).</p>
              <label htmlFor="env-import-file" className="block text-xs text-pm-mute">Upload file</label>
              <input id="env-import-file" type="file" accept=".json,application/json" onChange={async (e) => { const f = e.target.files?.[0]; if (f) setImportText(await f.text()); }} className="block w-full text-xs file:mr-3 file:rounded file:border file:border-pm-border file:bg-pm-bg file:px-3 file:py-1 file:text-pm-text" />
              <label htmlFor="env-import-text" className="block text-xs text-pm-mute">…or paste JSON</label>
              <textarea id="env-import-text" data-testid="env-import-text" className="pm-input h-40 w-full font-mono text-xs" value={importText} onChange={(e) => setImportText(e.target.value)} spellCheck={false} />
              <div className="flex justify-end gap-2">
                <button className={btnGhost} onClick={() => setImporting(false)}>Cancel</button>
                <button className={btnPrimary} onClick={() => void doImport()} data-testid="env-import-submit">Import</button>
              </div>
            </div>
          ) : current ? (
            <div className="space-y-3 text-[13px]">
              <div className="flex flex-wrap items-end gap-2">
                {sel === 'globals' ? (
                  <h3 className="mr-auto text-base font-semibold">Globals</h3>
                ) : (
                  <div className="mr-auto min-w-[12rem] flex-1">
                    <label htmlFor="env-name" className="mb-1 block text-xs text-pm-mute">Environment name</label>
                    <input id="env-name" data-testid="env-name" className="pm-input w-full" value={name} onChange={(e) => { setName(e.target.value); setDirty(true); }} />
                  </div>
                )}
                {sel !== 'globals' && <button className={`${btnGhost} !py-1 text-xs`} onClick={() => void duplicate()} data-testid="env-duplicate">Duplicate</button>}
                <button className={`${btnGhost} !py-1 text-xs`} onClick={() => download(sel === 'globals' ? envApi.globalsExportUrl() : envApi.exportUrl(sel))} data-testid="env-export">Export</button>
                {sel !== 'globals' &&
                  (confirmDelete ? (
                    <span className="flex items-center gap-1 text-xs">
                      Delete?
                      <button className={`${btn} bg-error !py-1 text-xs text-on-primary`} onClick={() => void remove()} data-testid="env-delete-confirm">Yes, delete</button>
                      <button className={`${btnGhost} !py-1 text-xs`} onClick={() => setConfirmDelete(false)}>No</button>
                    </span>
                  ) : (
                    <button className={`${btnGhost} !py-1 text-xs text-error`} onClick={() => setConfirmDelete(true)} data-testid="env-delete">Delete</button>
                  ))}
              </div>

              <table className="w-full border-collapse" aria-label="Environment variables">
                <thead>
                  <tr className="text-left text-xs text-pm-mute">
                    <th className="w-8 border border-pm-border p-1.5 font-normal"><span className="sr-only">Enabled</span></th>
                    <th className="border border-pm-border p-1.5 font-normal">Variable</th>
                    <th className="border border-pm-border p-1.5 font-normal">Value</th>
                    <th className="w-24 border border-pm-border p-1.5 font-normal">Type</th>
                    <th className="w-8 border border-pm-border p-1.5 font-normal"><span className="sr-only">Remove</span></th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r, i) => {
                    const last = i === rows.length - 1;
                    const n = i + 1;
                    return (
                      <tr key={r.id} className={r.enabled ? '' : 'opacity-50'}>
                        <td className="border border-pm-border text-center">
                          {!last && <input type="checkbox" aria-label={`Variable ${n} enabled`} checked={r.enabled} onChange={(e) => update(r.id, { enabled: e.target.checked })} className="accent-pm-orange" />}
                        </td>
                        <td className="border border-pm-border p-0">
                          <input aria-label={`Variable ${n} name`} className="w-full bg-transparent px-2 py-1.5 font-mono text-[12px] outline-none focus:bg-surface-container" placeholder="Add variable" value={r.key} onChange={(e) => update(r.id, { key: e.target.value })} spellCheck={false} />
                        </td>
                        <td className="border border-pm-border p-0">
                          <div className="flex items-center">
                            <input
                              aria-label={`Variable ${n} value`}
                              type={r.type === 'secret' && !r.reveal ? 'password' : 'text'}
                              className="min-w-0 flex-1 bg-transparent px-2 py-1.5 font-mono text-[12px] outline-none focus:bg-surface-container"
                              value={r.value}
                              onChange={(e) => update(r.id, { value: e.target.value })}
                              spellCheck={false}
                              autoComplete="off"
                            />
                            {r.type === 'secret' && (
                              <button aria-label={`${r.reveal ? 'Hide' : 'Show'} value of variable ${n}`} aria-pressed={r.reveal} className="px-1.5 text-[11px] text-pm-mute hover:text-on-surface" onClick={() => update(r.id, { reveal: !r.reveal })}>
                                {r.reveal ? 'Hide' : 'Show'}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="border border-pm-border p-0">
                          <select aria-label={`Variable ${n} type`} className="w-full bg-transparent px-1 py-1.5 text-[12px] outline-none" value={r.type} onChange={(e) => update(r.id, { type: e.target.value, reveal: false })}>
                            <option value="default">default</option>
                            <option value="secret">secret</option>
                          </select>
                        </td>
                        <td className="border border-pm-border text-center">
                          {!last && <button aria-label={`Remove variable ${n}`} className="px-1.5 text-pm-mute hover:text-on-surface" onClick={() => { setRows((rs) => trailing(rs.filter((x) => x.id !== r.id))); setDirty(true); }}>×</button>}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p className="text-[11px] text-warning" data-testid="secret-note">{SECRET_NOTE}</p>
            </div>
          ) : null}
          {err && <p role="alert" data-testid="env-error" className="mt-2 rounded border border-error/50 bg-error/10 p-2 text-xs text-error">{err}</p>}
        </div>
      </div>
      <div className="mt-4 flex items-center justify-end gap-2">
        {msg && <span role="status" className="mr-auto text-xs text-success">{msg}</span>}
        {dirty && !msg && <span className="mr-auto text-xs text-pm-orange">Unsaved changes</span>}
        {!embedded && <button className={btnGhost} onClick={() => void close()} data-testid="env-close">Close</button>}
        {!importing && current && (
          <button className={btnPrimary} onClick={() => void save()} disabled={busy || !dirty} data-testid="env-save">
            {busy ? 'Saving…' : 'Save'}
          </button>
        )}
      </div>
    </>
  );
  if (embedded) return <section aria-label="Manage environments" className="rounded-[10px] border border-outline-variant bg-surface-lowest p-5">{content}</section>;
  return (
    <Modal title="Manage environments" onClose={() => void close()} wide>
      {content}
    </Modal>
  );
}
