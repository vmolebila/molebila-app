import { useEffect, useState } from 'react';
import { dataApi, fileToBase64, type ImportSource } from '../lib/api';
import type { Doc } from '../lib/types';
import { btn, btnGhost, btnPrimary } from './ui';

type Step = 'select' | 'preview' | 'result';
const STRATS = [
  { id: 'merge', label: 'Merge', desc: 'Keep existing items and add the imported ones (new ids on conflict).' },
  { id: 'overwrite', label: 'Overwrite matching', desc: 'Replace items that have the same id; add the rest.' },
  { id: 'replace', label: 'Replace everything included in the file', desc: 'Delete current items of each type the file contains, then import. Type REPLACE to confirm.' },
] as const;

interface Props {
  /** Restore a backup instead of choosing files. */
  backupId?: string;
  onClose: () => void;
  onImported: (result: Doc) => void;
}

/** Import data: Select -> Preview (writes nothing) -> Result. */
export default function DataImport({ backupId, onClose, onImported }: Props) {
  const [step, setStep] = useState<Step>(backupId ? 'preview' : 'select');
  const [files, setFiles] = useState<File[]>([]);
  const [text, setText] = useState('');
  const [source, setSource] = useState<ImportSource | null>(backupId ? { backupId } : null);
  const [plan, setPlan] = useState<Doc | null>(null);
  const [strategy, setStrategy] = useState<string>(backupId ? 'replace' : 'merge');
  const [replaceWorkspace, setReplaceWorkspace] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [result, setResult] = useState<Doc | null>(null);

  const preview = async (src: ImportSource) => {
    setBusy(true);
    setErr('');
    try {
      setPlan(await dataApi.preview(src));
      setSource(src);
      setStep('preview');
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  useEffect(() => {
    if (backupId) void preview({ backupId });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [backupId]);

  const toPreview = async () => {
    if (files.length === 0 && !text.trim()) return setErr('Choose one or more files, or paste JSON.');
    const total = files.reduce((n, f) => n + f.size, 0) + text.length;
    if (total > 50 * 1024 * 1024) return setErr('The selected files are larger than 50 MB.');
    setBusy(true);
    try {
      const enc = await Promise.all(files.map(async (f) => ({ name: f.name, base64: await fileToBase64(f) })));
      setBusy(false);
      await preview({ files: enc, text: text.trim() ? text : undefined });
    } catch (e) {
      setBusy(false);
      setErr((e as Error).message);
    }
  };

  const apply = async () => {
    if (!source) return;
    setBusy(true);
    setErr('');
    try {
      const r = await dataApi.apply({ ...source, strategy, replaceWorkspace, confirm: strategy === 'replace' ? confirm : undefined });
      setResult(r);
      setStep('result');
      onImported(r);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const canApply = !!plan && !plan.nothing && (strategy !== 'replace' || confirm === 'REPLACE');

  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-3" onMouseDown={(e) => e.target === e.currentTarget && !busy && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={backupId ? 'Restore backup' : 'Import data'} data-testid="import-dialog" className="flex max-h-[92vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-pm-border bg-pm-panel text-pm-text shadow-2xl">
        <div className="flex items-center border-b border-pm-border px-5 py-3">
          <h2 className="text-base font-semibold">{backupId ? `Restore backup ${backupId}` : 'Import data'}</h2>
          <ol className="ml-4 flex gap-2 text-[11px] text-pm-mute" aria-label="Import steps">
            {(['select', 'preview', 'result'] as Step[]).map((s, i) => (
              <li key={s} aria-current={step === s ? 'step' : undefined} className={step === s ? 'font-semibold text-pm-orange' : ''}>
                {i + 1}. {s[0].toUpperCase() + s.slice(1)}
              </li>
            ))}
          </ol>
          <button aria-label="Close import" onClick={onClose} className="ml-auto rounded px-2 text-lg leading-none text-pm-mute hover:bg-white/10 hover:text-white">×</button>
        </div>
        <div className="pm-scroll min-h-0 flex-1 overflow-y-auto px-5 py-4 text-[13px]">
          {step === 'select' && (
            <div className="space-y-3">
              <p className="text-pm-mute">Molebila backups (.json), Postman collections (v2.0/v2.1), environments, globals, Postman data dumps, or a .zip of those files. Up to 50 MB. Nothing is written until you confirm the preview.</p>
              <label htmlFor="data-import-files" className="block text-xs text-pm-mute">Files (you can select several)</label>
              <input id="data-import-files" data-testid="data-import-files" type="file" multiple accept=".json,.zip,application/json,application/zip" onChange={(e) => setFiles([...(e.target.files ?? [])])} className="block w-full text-xs file:mr-3 file:rounded file:border file:border-pm-border file:bg-pm-bg file:px-3 file:py-1 file:text-pm-text" />
              {files.length > 0 && <p className="text-xs text-pm-mute">{files.map((f) => f.name).join(', ')}</p>}
              <label htmlFor="data-import-text" className="block text-xs text-pm-mute">…or paste JSON</label>
              <textarea id="data-import-text" data-testid="data-import-text" className="pm-input h-32 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
            </div>
          )}

          {step === 'preview' && !plan && <p className="text-pm-mute">{busy ? 'Reading…' : err ? '' : 'Loading preview…'}</p>}
          {step === 'preview' && plan && (
            <div className="space-y-4" data-testid="import-preview">
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {[
                  ['Collections', `${plan.counts.collections.total}`, `${plan.counts.collections.new} new · ${plan.counts.collections.conflict} conflict`],
                  ['Environments', `${plan.counts.environments.total}`, `${plan.counts.environments.new} new · ${plan.counts.environments.conflict} conflict`],
                  ['Globals', `${plan.counts.globals}`, 'variables'],
                  ['Settings', plan.counts.settings ? 'yes' : 'no', 'merged key by key'],
                  ['Workspace drafts', `${plan.counts.workspace}`, 'tabs'],
                  ['Request log', `${plan.counts.logs}`, 'entries (dedupe by id)'],
                ].map(([k, v, d]) => (
                  <div key={k} className="rounded border border-pm-border bg-pm-bg p-2" data-testid={`import-count-${k.split(' ')[0].toLowerCase()}`}>
                    <div className="text-[11px] text-pm-mute">{k}</div>
                    <div className="text-base font-semibold">{v}</div>
                    <div className="text-[11px] text-pm-mute">{d}</div>
                  </div>
                ))}
              </div>
              {plan.secretsPresent && <p className="rounded border border-[#FFB400]/40 bg-[#FFB400]/10 px-2 py-1 text-xs text-[#ffc933]" data-testid="import-secrets">This file contains secret values. They will be stored as plain text in data/environments.</p>}
              {plan.items.length > 0 && (
                <table className="w-full border-collapse text-[12px]" aria-label="Items to import">
                  <tbody>
                    {plan.items.map((it: Doc, i: number) => (
                      <tr key={i} data-testid="import-item">
                        <td className="border border-pm-border p-1.5 text-pm-mute">{it.type}</td>
                        <td className="border border-pm-border p-1.5">{it.name}</td>
                        <td className="border border-pm-border p-1.5">
                          <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${it.status === 'new' ? 'bg-[#0CBB52]/20 text-[#3ddc84]' : 'bg-[#FFB400]/20 text-[#ffc933]'}`} data-testid="import-item-status">
                            {it.status === 'new' ? 'New' : 'Conflict'}
                          </span>
                          {it.conflictBy && <span className="ml-1 text-[11px] text-pm-mute">same {it.conflictBy}</span>}
                          {it.detail && <span className="ml-1 text-[11px] text-pm-mute">· {it.detail}</span>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
              {plan.nothing && <p className="text-[#ff8080]">Nothing importable was found.</p>}
              {plan.warnings.length > 0 && (
                <div data-testid="import-warnings" className="rounded border border-pm-border p-2 text-[12px]">
                  <h3 className="mb-1 font-semibold text-[#ffc933]">Warnings ({plan.warnings.length})</h3>
                  <ul className="list-disc space-y-0.5 pl-5 text-pm-mute">
                    {plan.warnings.map((w: string, i: number) => (
                      <li key={i}>{w}</li>
                    ))}
                  </ul>
                </div>
              )}
              <details className="text-[12px] text-pm-mute">
                <summary className="cursor-pointer">Recognized ({plan.recognized.length})</summary>
                <ul className="mt-1 list-disc pl-5">
                  {plan.recognized.map((w: string, i: number) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </details>
              <fieldset className="space-y-2">
                <legend className="mb-1 font-semibold">Strategy</legend>
                {STRATS.map((s) => (
                  <label key={s.id} className="flex cursor-pointer items-start gap-2">
                    <input type="radio" name="import-strategy" value={s.id} data-testid={`strategy-${s.id}`} className="mt-1 accent-[#FF6C37]" checked={strategy === s.id} onChange={() => setStrategy(s.id)} />
                    <span>
                      <span className="block font-medium">{s.label}</span>
                      <span className="block text-xs text-pm-mute">{s.desc}</span>
                    </span>
                  </label>
                ))}
                {strategy === 'replace' && (
                  <div className="ml-6">
                    <label htmlFor="replace-confirm" className="block text-xs text-[#ff8080]">Type REPLACE to confirm</label>
                    <input id="replace-confirm" data-testid="replace-confirm" className="pm-input w-48 font-mono" value={confirm} onChange={(e) => setConfirm(e.target.value)} autoComplete="off" />
                  </div>
                )}
                <label className="flex cursor-pointer items-center gap-2 pt-1">
                  <input type="checkbox" data-testid="replace-workspace" className="accent-[#FF6C37]" checked={replaceWorkspace} onChange={(e) => setReplaceWorkspace(e.target.checked)} disabled={!plan.counts.workspace} />
                  <span className={plan.counts.workspace ? '' : 'text-pm-mute'}>Replace current workspace drafts{plan.counts.workspace ? '' : ' (none in this file)'}</span>
                </label>
                {strategy !== 'merge' && <p className="text-xs text-pm-mute">A snapshot of your current data is saved to Settings › Data › Backups first.</p>}
              </fieldset>
            </div>
          )}

          {step === 'result' && result && (
            <div className="space-y-2" data-testid="import-result">
              <p className="text-base font-semibold text-[#3ddc84]">Import complete</p>
              <p>
                Added {result.stats.added}, replaced {result.stats.replaced}, removed {result.stats.removed}
                {result.stats.unchanged ? `, ${result.stats.unchanged} identical skipped` : ''}.
              </p>
              {result.snapshot && <p className="text-pm-mute">Previous data saved as backup “{result.snapshot}”.</p>}
              {result.affectedCollectionIds?.length > 0 && <p className="text-pm-mute">Open tabs linked to replaced or removed requests were detached (their drafts are kept).</p>}
            </div>
          )}
          {err && (
            <p role="alert" data-testid="import-error" className="mt-3 rounded border border-[#F93E3E]/50 bg-[#F93E3E]/10 p-2 text-xs text-[#ff9b9b]">
              {err}
            </p>
          )}
        </div>
        <div className="flex justify-end gap-2 border-t border-pm-border px-5 py-3">
          {step === 'select' && (
            <>
              <button className={btnGhost} onClick={onClose}>Cancel</button>
              <button className={btnPrimary} onClick={() => void toPreview()} disabled={busy} data-testid="import-preview-btn">{busy ? 'Reading…' : 'Preview'}</button>
            </>
          )}
          {step === 'preview' && (
            <>
              {!backupId && <button className={btnGhost} onClick={() => setStep('select')}>Back</button>}
              <button className={btnGhost} onClick={onClose}>Cancel</button>
              <button className={strategy === 'replace' ? `${btn} bg-[#F93E3E] text-white` : btnPrimary} onClick={() => void apply()} disabled={busy || !canApply} data-testid="import-apply">
                {busy ? 'Importing…' : strategy === 'replace' ? 'Replace and import' : 'Import'}
              </button>
            </>
          )}
          {step === 'result' && <button className={btnPrimary} onClick={onClose} data-testid="import-done">Done</button>}
        </div>
      </div>
    </div>
  );
}
