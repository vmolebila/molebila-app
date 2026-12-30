import { useEffect, useRef, useState } from 'react';
import type { ImportCommitResult, ImportPlanResponse, ImportProjectPlan, ImportUploadFile } from '../../../shared/litedba';
import { fileToUpload, liteDbaApi } from '../../lib/liteDbaApi';

interface Props {
  onClose: () => void;
  /** Called after a commit; `projectId` is the first imported (or unchanged) project. */
  onImported: (projectId: string | undefined) => void;
}

type Step = 'select' | 'preview' | 'result';
const MAX_UPLOAD = 25 * 1024 * 1024;

function counts(p: ImportProjectPlan) {
  return [
    ['Connections', p.connections.create.length, p.connections.update.length, p.connections.unchanged.length],
    ['Folders', p.folders.create.length, 0, 0],
    ['Scripts', p.scripts.create.length, p.scripts.update.length, p.scripts.unchanged.length],
  ] as const;
}

/** Import DBeaver Community projects: select files -> preview (no writes) -> import. */
export default function DbeaverImportModal({ onClose, onImported }: Props) {
  const [step, setStep] = useState<Step>('select');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [uploads, setUploads] = useState<ImportUploadFile[]>([]);
  const [plan, setPlan] = useState<ImportPlanResponse | null>(null);
  const [include, setInclude] = useState<Set<string>>(new Set());
  const [results, setResults] = useState<ImportCommitResult[]>([]);
  const [dragging, setDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && !busy && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, onClose]);

  const pick = async (list: FileList | File[]) => {
    const files = [...list];
    if (files.length === 0) return;
    setError(null);
    const size = files.reduce((n, f) => n + f.size, 0);
    if (size > MAX_UPLOAD) {
      setError('The selected files are larger than 25 MB.');
      return;
    }
    setBusy(true);
    try {
      const ups = await Promise.all(files.map(fileToUpload));
      const p = await liteDbaApi.previewDbeaver(ups);
      setUploads(ups);
      setPlan(p);
      setInclude(new Set(p.projects.map((x) => x.dbeaverName)));
      setStep('preview');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const confirm = async () => {
    if (!plan) return;
    setBusy(true);
    setError(null);
    try {
      const r = await liteDbaApi.commitDbeaver(uploads, plan.planHash, [...include]);
      setResults(r.results);
      setStep('result');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const finish = () => {
    const first = results.find((r) => r.projectId && (r.status === 'imported' || r.status === 'unchanged'));
    onImported(first?.projectId);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" role="dialog" aria-modal="true" aria-labelledby="dbeaver-import-title">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl border border-outline-variant bg-surface-low p-6 text-xs text-on-surface shadow-2xl">
        <div className="flex items-center justify-between border-b border-outline-variant pb-3">
          <h2 id="dbeaver-import-title" className="font-display text-base font-bold text-on-surface">
            Import DBeaver projects
          </h2>
          <button type="button" onClick={onClose} disabled={busy} aria-label="Close" className="text-sm text-on-surface-variant hover:text-on-surface">
            ✕
          </button>
        </div>

        <div aria-live="polite" className="sr-only">
          {busy ? 'Working…' : step === 'preview' ? 'Preview ready' : step === 'result' ? 'Import finished' : ''}
        </div>

        {step === 'select' && (
          <div className="mt-4 space-y-3">
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragging(false);
                void pick(e.dataTransfer.files);
              }}
              className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed px-4 py-8 text-center ${dragging ? 'border-accent bg-accent/10' : 'border-outline-variant bg-surface-lowest'}`}
            >
              <p className="text-on-surface">Drop files here, or</p>
              <button
                type="button"
                onClick={() => inputRef.current?.click()}
                disabled={busy}
                className="rounded-lg bg-primary-container px-3 py-1.5 font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy ? 'Reading…' : 'Choose files'}
              </button>
              <input
                ref={inputRef}
                type="file"
                multiple
                accept=".json,.zip,.dbp"
                className="sr-only"
                aria-label="DBeaver files"
                data-testid="litedba-import-file"
                onChange={(e) => {
                  if (e.target.files) void pick(e.target.files);
                  e.target.value = '';
                }}
              />
              <p className="text-on-surface-variant">data-sources.json (+ data-sources-*.json, project-metadata.json), a zipped project or workspace folder, or a .dbp export.</p>
            </div>
            <details className="rounded-lg border border-outline-variant bg-surface-low px-3 py-2 text-on-surface-variant">
              <summary className="cursor-pointer text-on-surface">Where does DBeaver keep its projects?</summary>
              <ul className="mt-2 list-disc space-y-1 pl-5 font-mono text-[11px]">
                <li>macOS: ~/Library/DBeaverData/workspace6/&lt;Project&gt;/.dbeaver/</li>
                <li>Windows: %APPDATA%\DBeaverData\workspace6\&lt;Project&gt;\.dbeaver\</li>
                <li>Linux: ~/.local/share/DBeaverData/workspace6/&lt;Project&gt;/.dbeaver/</li>
                <li className="font-sans">Or in DBeaver: File → Export → DBeaver → Project (.dbp).</li>
              </ul>
            </details>
            <p className="text-warning">Passwords are not imported. You enter them in Lite DBA after the import.</p>
          </div>
        )}

        {step === 'preview' && plan && (
          <div className="mt-4 space-y-4" data-testid="litedba-import-preview">
            <p className="text-warning">Passwords are not imported.</p>
            {plan.projects.map((p) => {
              const checked = include.has(p.dbeaverName);
              return (
                <section key={p.dbeaverName} className="rounded-xl border border-outline-variant bg-surface-lowest p-3" data-testid="litedba-import-project">
                  <label className="flex items-center gap-2 text-sm font-semibold text-on-surface">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() =>
                        setInclude((s) => {
                          const n = new Set(s);
                          if (n.has(p.dbeaverName)) n.delete(p.dbeaverName);
                          else n.add(p.dbeaverName);
                          return n;
                        })
                      }
                    />
                    {p.dbeaverName}
                    <span className="text-xs font-normal text-on-surface-variant">
                      → {p.target.kind === 'new' ? `new project "${p.target.name}"` : `update "${p.target.name}"`}
                    </span>
                  </label>
                  <table className="mt-2 w-full text-left">
                    <thead className="text-on-surface-variant">
                      <tr>
                        <th className="py-1 font-normal" />
                        <th className="py-1 font-normal">New</th>
                        <th className="py-1 font-normal">Updated</th>
                        <th className="py-1 font-normal">Unchanged</th>
                      </tr>
                    </thead>
                    <tbody>
                      {counts(p).map(([label, a, b, c]) => (
                        <tr key={label} data-testid={`litedba-import-count-${label.toLowerCase()}`}>
                          <td className="py-0.5 text-on-surface-variant">{label}</td>
                          <td>{a}</td>
                          <td>{b}</td>
                          <td>{c}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {p.connections.keptNotInFile.length > 0 && (
                    <p className="mt-2 text-on-surface-variant">Not in file (kept): {p.connections.keptNotInFile.map((c) => c.name).join(', ')}</p>
                  )}
                  {p.warnings.length > 0 && (
                    <details className="mt-2" open={p.warnings.length <= 6}>
                      <summary className="cursor-pointer text-warning">{p.warnings.length} warning{p.warnings.length === 1 ? '' : 's'}</summary>
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-warning">
                        {p.warnings.map((w, i) => (
                          <li key={i}>{w}</li>
                        ))}
                      </ul>
                    </details>
                  )}
                </section>
              );
            })}
            {plan.ignored.length > 0 && (
              <details className="text-on-surface-variant">
                <summary className="cursor-pointer">Ignored files ({plan.ignored.length})</summary>
                <ul className="mt-1 list-disc pl-5">
                  {plan.ignored.map((x, i) => (
                    <li key={i}>{x}</li>
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}

        {step === 'result' && (
          <ul className="mt-4 space-y-1.5" data-testid="litedba-import-result">
            {results.map((r) => (
              <li key={r.dbeaverName} className="flex items-center justify-between rounded-lg border border-outline-variant bg-surface-lowest px-3 py-2">
                <span className="text-on-surface">{r.dbeaverName}</span>
                <span className={r.status === 'failed' ? 'text-error' : r.status === 'imported' ? 'text-success' : 'text-on-surface-variant'}>
                  {r.status}
                  {r.error ? `: ${r.error}` : ''}
                </span>
              </li>
            ))}
          </ul>
        )}

        {error && (
          <div role="alert" className="mt-3 rounded-lg border border-error/40 bg-error/10 px-3 py-2 text-error" data-testid="litedba-import-error">
            {error}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2 border-t border-outline-variant pt-4">
          {step !== 'result' && (
            <button type="button" onClick={onClose} disabled={busy} className="rounded-lg border border-outline-variant px-3 py-1.5 text-on-surface-variant hover:text-on-surface">
              Cancel
            </button>
          )}
          {step === 'preview' && (
            <>
              <button type="button" onClick={() => setStep('select')} disabled={busy} className="rounded-lg border border-outline-variant px-3 py-1.5 text-on-surface hover:text-on-surface">
                Back
              </button>
              <button
                type="button"
                onClick={() => void confirm()}
                disabled={busy || include.size === 0}
                data-testid="litedba-import-confirm"
                className="rounded-lg bg-primary-container px-4 py-1.5 font-semibold text-white hover:opacity-90 disabled:opacity-50"
              >
                {busy ? 'Importing…' : 'Import'}
              </button>
            </>
          )}
          {step === 'result' && (
            <button type="button" onClick={finish} data-testid="litedba-import-done" className="rounded-lg bg-primary-container px-4 py-1.5 font-semibold text-white hover:opacity-90">
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
