import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { dataApi, download, logsApi } from '../lib/api';
import { formatSize } from '../lib/format';
import type { Doc } from '../lib/types';
import { btn, btnGhost, btnPrimary } from './ui';

type Section = 'general' | 'data';

interface Props {
  initialSection?: Section;
  autoSaveToCollection: boolean;
  onAutoSaveToCollection: (v: boolean) => void;
  autoReveal: boolean;
  onAutoReveal: (v: boolean) => void;
  onClearWorkspace: () => void;
  settings: Doc | null;
  onSettings: (patch: Doc) => Promise<void>;
  onImport: () => void;
  onRestore: (backupId: string) => void;
  onLogCleared: () => void;
  /** Bumped after imports so counts and backups refresh. */
  refreshKey: number;
  onClose: () => void;
  /** Render in the page instead of a floating dialog. */
  embedded?: boolean;
}

const outlined = `${btnGhost} whitespace-nowrap`;

function Row({ label, desc, children, testId }: { label: string; desc: ReactNode; children?: ReactNode; testId?: string }) {
  return (
    <div className="flex flex-col gap-3 border-b border-pm-border py-4 sm:flex-row sm:items-center" data-testid={testId}>
      <div className="min-w-0 flex-1">
        <div className="font-semibold text-on-surface">{label}</div>
        <div className="mt-0.5 text-[12.5px] text-pm-mute">{desc}</div>
      </div>
      {children && <div className="flex shrink-0 flex-wrap gap-2">{children}</div>}
    </div>
  );
}

const TYPES = [
  { id: 'collections', label: 'Collections', def: true },
  { id: 'environments', label: 'Environments', def: true },
  { id: 'globals', label: 'Globals', def: true },
  { id: 'settings', label: 'Settings', def: true },
  { id: 'workspace', label: 'Workspace drafts', def: false },
  { id: 'logs', label: 'Request logs', def: false },
] as const;

/** Postman-style Settings: left navigation (General, Data), right pane with labelled rows. */
export default function SettingsModal(p: Props) {
  const [section, setSection] = useState<Section>(p.initialSection ?? 'general');
  const [customize, setCustomize] = useState(false);
  const [include, setInclude] = useState<Record<string, boolean>>(() => Object.fromEntries(TYPES.map((t) => [t.id, t.def])));
  const [format, setFormat] = useState<'json' | 'zip'>('json');
  const [secrets, setSecrets] = useState(false);
  const [summary, setSummary] = useState<Doc | null>(null);
  const [backups, setBackups] = useState<Doc[]>([]);
  const [confirmClearLog, setConfirmClearLog] = useState(false);
  const [msg, setMsg] = useState('');

  useEffect(() => {
    if (p.embedded) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !document.querySelector('[data-testid="import-dialog"]') && p.onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [p]);

  const refresh = useCallback(async () => {
    try {
      const [s, b] = await Promise.all([dataApi.summary(), dataApi.backups()]);
      setSummary(s);
      setBackups(b.backups);
    } catch {
      /* shown as empty */
    }
  }, []);
  useEffect(() => {
    if (section === 'data') void refresh();
  }, [section, refresh, p.refreshKey]);

  const logging = p.settings?.logging ?? { enabled: true, maxEntries: 100, maxBytes: 20 * 1024 * 1024, storeSensitive: true };
  const setLogging = (patch: Doc) => void p.onSettings({ logging: patch });
  const flash = (m: string) => {
    setMsg(m);
    window.setTimeout(() => setMsg((x) => (x === m ? '' : x)), 2500);
  };

  const exportNow = (custom: boolean) => {
    const inc = custom ? TYPES.filter((t) => include[t.id]).map((t) => t.id) : undefined;
    download(dataApi.exportUrl({ include: inc, secrets: custom ? secrets : false, format: custom ? format : 'json' }));
  };

  const nav = (id: Section, label: string) => (
    <li>
      <button onClick={() => setSection(id)} aria-current={section === id ? 'page' : undefined} data-testid={`settings-nav-${id}`} className={`w-full rounded-md px-3 py-1.5 text-left text-[13px] ${section === id ? 'bg-surface-high font-semibold text-on-surface' : 'text-pm-mute hover:bg-surface-container hover:text-on-surface'}`}>
        {label}
      </button>
    </li>
  );

  const dialog = (
      <div role={p.embedded ? 'region' : 'dialog'} aria-modal={p.embedded ? undefined : true} aria-label="Workspace settings" data-testid="settings-dialog" className={p.embedded ? 'flex min-h-[34rem] w-full flex-col overflow-hidden rounded-[10px] border border-outline-variant bg-surface-lowest text-pm-text sm:flex-row' : 'flex h-[min(44rem,92vh)] w-full max-w-4xl flex-col overflow-hidden rounded-xl border border-pm-border bg-surface-container text-pm-text shadow-2xl sm:flex-row'}>
        <nav aria-label="Settings sections" className="shrink-0 border-b border-pm-border bg-surface p-3 sm:w-48 sm:border-b-0 sm:border-r">
          <h2 className="mb-3 px-3 text-sm font-semibold text-on-surface">Settings</h2>
          <ul className="flex gap-1 sm:flex-col">
            {nav('general', 'General')}
            {nav('data', 'Data')}
          </ul>
        </nav>
        <div className="flex min-h-0 min-w-0 flex-1 flex-col">
          <div className="flex items-center border-b border-pm-border px-6 py-3">
            <h3 className="text-[15px] font-semibold text-on-surface">{section === 'general' ? 'General' : 'Data'}</h3>
            {msg && <span role="status" className="ml-3 text-xs text-success">{msg}</span>}
            {!p.embedded && <button aria-label="Close" onClick={p.onClose} className="ml-auto rounded px-2 text-xl leading-none text-pm-mute hover:bg-surface-high hover:text-on-surface">×</button>}
          </div>
          <div className="pm-scroll min-h-0 flex-1 overflow-y-auto px-6 text-[13px]">
            {section === 'general' && (
              <>
                <h4 className="pt-4 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">Requests</h4>
                <Row label="Auto-save changes into collection" desc="Off (default): edits are kept as auto-saved drafts and the collection file only changes when you press Save (Ctrl/Cmd+S). On: edits to a request that belongs to a collection are written to its collection file automatically.">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input type="checkbox" data-testid="autosave-collection-toggle" className="h-4 w-4 accent-pm-orange" checked={p.autoSaveToCollection} onChange={(e) => p.onAutoSaveToCollection(e.target.checked)} />
                    <span className="sr-only">Auto-save changes into collection</span>
                  </label>
                </Row>
                <Row label="Auto-reveal active request in Collections" desc="On (default): opening or switching to a saved request expands its collection and folders in the sidebar, highlights it and scrolls it into view. Off: use the Locate button in the sidebar.">
                  <label className="flex cursor-pointer items-center gap-2">
                    <input type="checkbox" data-testid="auto-reveal-toggle" className="h-4 w-4 accent-pm-orange" checked={p.autoReveal} onChange={(e) => p.onAutoReveal(e.target.checked)} />
                    <span className="sr-only">Auto-reveal active request in Collections</span>
                  </label>
                </Row>
                <h4 className="pt-5 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">Workspace</h4>
                <Row label="Clear workspace" desc="Open tabs and unsaved drafts are auto-saved to this browser and to data/workspace.json. Clearing resets all tabs and drafts. Saved collections and environments are not affected.">
                  <button className={`${btn} border border-error/60 text-error hover:bg-error/10`} data-testid="clear-workspace" onClick={p.onClearWorkspace}>
                    Clear workspace
                  </button>
                </Row>
              </>
            )}

            {section === 'data' && (
              <>
                <h4 className="pt-4 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">Import / Export</h4>
                <Row label="Import data" desc="Import a Molebila backup or Postman files. This may overwrite existing data." testId="row-import">
                  <button className={outlined} onClick={p.onImport} data-testid="import-data-btn">Import Data File</button>
                </Row>
                <Row label="Export data" desc="Export all your data into a single backup file." testId="row-export">
                  <button className={outlined} onClick={() => exportNow(false)} data-testid="export-all-btn">Export All Data</button>
                  <button className={outlined} onClick={() => setCustomize((c) => !c)} aria-expanded={customize} data-testid="export-customize-btn">Customize...</button>
                </Row>
                {customize && (
                  <div className="space-y-3 border-b border-pm-border py-4" data-testid="export-customize">
                    <fieldset>
                      <legend className="mb-2 text-xs text-pm-mute">Include</legend>
                      <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                        {TYPES.map((t) => (
                          <label key={t.id} className="flex cursor-pointer items-center gap-2">
                            <input type="checkbox" data-testid={`export-include-${t.id}`} className="accent-pm-orange" checked={include[t.id]} onChange={(e) => setInclude((x) => ({ ...x, [t.id]: e.target.checked }))} disabled={format === 'zip' && !['collections', 'environments', 'globals'].includes(t.id)} />
                            {t.label}
                            <span className="text-xs text-pm-mute">({summary ? summary[t.id] : '…'})</span>
                          </label>
                        ))}
                      </div>
                    </fieldset>
                    {(include.logs || include.workspace) && format === 'json' && <p className="text-xs text-warning">Request logs and drafts may contain sensitive data (URLs, bodies, headers).</p>}
                    <div className="flex flex-wrap items-center gap-3">
                      <label className="flex items-center gap-2">
                        <span className="text-xs text-pm-mute">Format</span>
                        <select aria-label="Export format" data-testid="export-format" className="pm-input" value={format} onChange={(e) => setFormat(e.target.value as 'json' | 'zip')}>
                          <option value="json">Single backup file (.json)</option>
                          <option value="zip">Postman-compatible ZIP</option>
                        </select>
                      </label>
                      <label className="flex cursor-pointer items-center gap-2">
                        <input type="checkbox" data-testid="export-secrets" className="accent-pm-orange" checked={secrets} onChange={(e) => setSecrets(e.target.checked)} />
                        Include secret values
                      </label>
                    </div>
                    {format === 'zip' && <p className="text-xs text-pm-mute">The ZIP contains native Postman files only (collections/, environments/, globals.json). Settings, drafts and logs are not included.</p>}
                    {secrets ? (
                      <p className="text-xs text-error" data-testid="export-secrets-warning">The file will contain secret values as plain text. Store and share it carefully.</p>
                    ) : (
                      <p className="text-xs text-pm-mute">Secret values are exported as empty strings (the variable names are kept).</p>
                    )}
                    <button className={btnPrimary} onClick={() => exportNow(true)} data-testid="export-custom-btn">Export</button>
                  </div>
                )}

                <h4 className="pt-5 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">Request log</h4>
                <Row label="Enable request logging" desc="Every request sent from TEST API (and each CORS check call) is saved to data/logs.">
                  <input type="checkbox" aria-label="Enable request logging" data-testid="log-enabled" className="h-4 w-4 accent-pm-orange" checked={logging.enabled} onChange={(e) => setLogging({ enabled: e.target.checked })} />
                </Row>
                <Row label="Retention" desc="At most 100 requests are kept. When a new request is logged and there are more, the oldest are deleted.">
                  <label className="flex items-center gap-1 text-xs">
                    Max entries
                    <input type="number" min={1} max={100} aria-label="Max log entries" data-testid="log-max-entries" className="pm-input w-24" defaultValue={logging.maxEntries} onBlur={(e) => setLogging({ maxEntries: Math.min(100, Number(e.target.value) || 100) })} />
                  </label>
                  <label className="flex items-center gap-1 text-xs">
                    Max size (MB)
                    <input type="number" min={1} aria-label="Max log size in MB" data-testid="log-max-mb" className="pm-input w-20" defaultValue={Math.round(logging.maxBytes / 1024 / 1024)} onBlur={(e) => setLogging({ maxBytes: (Number(e.target.value) || 20) * 1024 * 1024 })} />
                  </label>
                </Row>
                <Row label="Store sensitive values in log" desc={logging.storeSensitive ? 'On (default): the real values of Authorization, cookies, API keys, HMAC headers and secret variables are saved, so you can inspect them. The Logs panel hides them behind an eye button.' : <span className="text-warning">Off: tokens, passwords, API keys, cookies and secret variable values are replaced with •••••• before saving. They cannot be shown later.</span>}>
                  <input type="checkbox" aria-label="Store sensitive values in log" data-testid="log-store-sensitive" className="h-4 w-4 accent-pm-orange" checked={logging.storeSensitive} onChange={(e) => setLogging({ storeSensitive: e.target.checked })} />
                </Row>
                <Row label="Clear log" desc="Delete every saved request/response entry.">
                  {confirmClearLog ? (
                    <span className="flex items-center gap-2">
                      <button className={`${btn} bg-error text-on-primary`} data-testid="settings-clear-log-confirm" onClick={async () => { await logsApi.clear(); setConfirmClearLog(false); p.onLogCleared(); flash('Log cleared'); void refresh(); }}>Yes, clear log</button>
                      <button className={btnGhost} onClick={() => setConfirmClearLog(false)}>Cancel</button>
                    </span>
                  ) : (
                    <button className={`${outlined} text-error`} onClick={() => setConfirmClearLog(true)} data-testid="settings-clear-log">Clear log</button>
                  )}
                </Row>

                <h4 className="pt-5 text-[11px] font-semibold uppercase tracking-wider text-pm-mute">Backups</h4>
                <div className="py-3" data-testid="backups">
                  <p className="mb-2 text-[12.5px] text-pm-mute">A snapshot is saved automatically before every Overwrite / Replace import (newest 10 kept, in data/backups).</p>
                  {backups.length === 0 ? (
                    <p className="text-[12.5px] text-pm-mute">No backups yet.</p>
                  ) : (
                    <table className="w-full border-collapse text-[12.5px]" aria-label="Backups">
                      <tbody>
                        {backups.map((b) => (
                          <tr key={b.id} data-testid="backup-row">
                            <td className="border-b border-pm-border py-2 pr-2 font-mono">{b.name}</td>
                            <td className="border-b border-pm-border py-2 pr-2 text-pm-mute">{new Date(b.createdAt).toLocaleString()}</td>
                            <td className="border-b border-pm-border py-2 pr-2 text-pm-mute">{formatSize(b.size)}</td>
                            <td className="border-b border-pm-border py-2 text-right">
                              <span className="inline-flex gap-1">
                                <button className={`${btnGhost} !py-0.5 text-xs`} onClick={() => download(dataApi.backupUrl(b.id))}>Download</button>
                                <button className={`${btnGhost} !py-0.5 text-xs`} onClick={() => p.onRestore(b.id)} data-testid="backup-restore">Restore</button>
                                <button className={`${btnGhost} !py-0.5 text-xs text-error`} onClick={async () => { await dataApi.deleteBackup(b.id); void refresh(); }} data-testid="backup-delete">Delete</button>
                              </span>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </div>
              </>
            )}
          </div>
        </div>
      </div>
  );
  if (p.embedded) return dialog;
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-3" onMouseDown={(e) => e.target === e.currentTarget && p.onClose()}>
      {dialog}
    </div>
  );
}
