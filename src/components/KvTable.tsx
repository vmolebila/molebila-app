import { useState } from 'react';
import { withTrailingEmpty } from '../lib/kv';
import type { FieldType, KV } from '../lib/types';
import VarInput from './VarInput';

interface Props {
  rows: KV[];
  onChange: (rows: KV[]) => void;
  label: string;
  keyPlaceholder?: string;
  valuePlaceholder?: string;
  /** Highlight + autocomplete {{variables}} in values. */
  vars?: boolean;
  /** ...and in keys too (header names, form field names). */
  varKeys?: boolean;
  /** form-data: each row picks a value type (text / json / file), like Postman. */
  typed?: boolean;
}
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
function readBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader();
    fr.onerror = () => reject(fr.error ?? new Error('Could not read the file.'));
    fr.onload = () => resolve(String(fr.result).replace(/^data:[^,]*,/, ''));
    fr.readAsDataURL(file);
  });
}
/** Pretty-print JSON; returns null when the text is not valid JSON (e.g. unquoted {{vars}}). */
export function prettyJson(text: string): string | null {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return null;
  }
}

const BOX = 'px-2 py-1.5 font-mono text-[12px] leading-[18px]';
const PLAIN = `w-full bg-transparent ${BOX} outline-none focus:bg-surface-container`;

export default function KvTable({ rows, onChange, label, keyPlaceholder = 'Key', valuePlaceholder = 'Value', vars, varKeys, typed }: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const display = withTrailingEmpty(rows);
  // state always keeps one trailing empty row (stable id) so inputs never remount while typing
  const update = (id: string, patch: Partial<KV>) => onChange(withTrailingEmpty(display.map((r) => (r.id === id ? { ...r, ...patch } : r))));
  const setType = (r: KV, type: FieldType) => {
    if (type === (r.type ?? 'text')) return;
    const wasFile = r.type === 'file';
    update(r.id, { type, fileMime: undefined, fileData: undefined, ...(wasFile || type === 'file' ? { value: '' } : {}) });
    setErrors((e) => ({ ...e, [r.id]: '' }));
  };
  const pickFile = async (r: KV, f: File | undefined) => {
    if (!f) return;
    if (f.size > MAX_FILE_BYTES) {
      setErrors((e) => ({ ...e, [r.id]: `File is larger than ${MAX_FILE_BYTES / 1024 / 1024} MB.` }));
      return;
    }
    try {
      const data = await readBase64(f);
      setErrors((e) => ({ ...e, [r.id]: '' }));
      update(r.id, { type: 'file', value: f.name, fileMime: f.type || 'application/octet-stream', fileData: data });
    } catch (err) {
      setErrors((e) => ({ ...e, [r.id]: (err as Error).message }));
    }
  };
  const remove = (id: string) => onChange(withTrailingEmpty(display.filter((r) => r.id !== id)));
  const editRow = editing ? display.find((r) => r.id === editing) : undefined;
  return (
    <>
    <table className="w-full border-collapse text-[13px]" aria-label={`${label} table`}>
      <thead>
        <tr className="text-left text-xs text-pm-mute">
          <th className="w-8 border border-pm-border p-1.5 font-normal"><span className="sr-only">Enabled</span></th>
          <th className="border border-pm-border p-1.5 font-normal">Key</th>
          <th className="border border-pm-border p-1.5 font-normal">Value</th>
          <th className="w-8 border border-pm-border p-1.5 font-normal"><span className="sr-only">Remove</span></th>
        </tr>
      </thead>
      <tbody>
        {display.map((r, i) => {
          const isLast = i === display.length - 1;
          const keyLabel = `${label} key ${i + 1}`;
          const valueLabel = `${label} value ${i + 1}`;
          return (
            <tr key={r.id} className={r.enabled ? '' : 'opacity-50'}>
              <td className="border border-pm-border text-center">
                {!isLast && (
                  <input type="checkbox" aria-label={`${label} row ${i + 1} enabled`} checked={r.enabled} onChange={(e) => update(r.id, { enabled: e.target.checked })} className="accent-pm-orange" />
                )}
              </td>
              <td className="border border-pm-border p-0">
                <div className="flex items-center">
                <div className="min-w-0 flex-1">
                {varKeys ? (
                  <VarInput aria-label={keyLabel} box={BOX} inputClassName="focus:bg-surface-container" placeholder={keyPlaceholder} value={r.key} onChange={(v) => update(r.id, { key: v })} />
                ) : (
                  <input aria-label={keyLabel} className={PLAIN} placeholder={keyPlaceholder} value={r.key} onChange={(e) => update(r.id, { key: e.target.value })} spellCheck={false} />
                )}
                </div>
                {typed && (
                  <select aria-label={`${label} type ${i + 1}`} className="mr-1 shrink-0 rounded border border-pm-border bg-pm-bg px-1 py-0.5 text-[11px] text-pm-mute outline-none focus:border-pm-orange" value={r.type ?? 'text'} onChange={(e) => setType(r, e.target.value as FieldType)}>
                    <option value="text">Text</option>
                    <option value="json">JSON</option>
                    <option value="file">File</option>
                  </select>
                )}
                </div>
              </td>
              <td className="border border-pm-border p-0">
                {typed && r.type === 'file' ? (
                  <div className="flex items-center gap-2 px-2 py-1 text-[12px]">
                    <label className="cursor-pointer rounded border border-pm-border px-2 py-0.5 text-pm-mute hover:text-on-surface focus-within:border-pm-orange">
                      {r.value ? 'Change' : 'Select file'}
                      <input type="file" aria-label={`${label} file ${i + 1}`} className="sr-only" onChange={(e) => { void pickFile(r, e.target.files?.[0]); e.target.value = ''; }} />
                    </label>
                    {r.value ? <span className="truncate font-mono" title={r.value}>{r.value}</span> : <span className="text-pm-mute">No file selected</span>}
                    {r.value && !r.fileData && <span className="text-warning">Not loaded: select the file again before sending.</span>}
                    {errors[r.id] && <span role="alert" className="text-error">{errors[r.id]}</span>}
                  </div>
                ) : typed ? (
                  <div className="flex items-center">
                    <div className="min-w-0 flex-1">
                      {r.value.includes('\n') ? (
                        <button type="button" aria-label={valueLabel} title="Multi-line value: click to edit" className={`${PLAIN} truncate text-left`} onClick={() => setEditing(r.id)}>
                          {r.value.split('\n')[0]} <span className="text-pm-mute">… ({r.value.split('\n').length} lines)</span>
                        </button>
                      ) : (
                        <VarInput aria-label={valueLabel} box={BOX} inputClassName="focus:bg-surface-container" placeholder={r.type === 'json' ? '{ "key": "value" }' : valuePlaceholder} value={r.value} onChange={(v) => update(r.id, { value: v })} />
                      )}
                    </div>
                    {!isLast && (
                      <button type="button" aria-label={`Expand ${label} ${i + 1}`} title="Edit in a larger window" className="shrink-0 px-1.5 text-pm-mute hover:text-on-surface" onClick={() => setEditing(r.id)}>
                        ⤢
                      </button>
                    )}
                  </div>
                ) : vars ? (
                  <VarInput aria-label={valueLabel} box={BOX} inputClassName="focus:bg-surface-container" placeholder={valuePlaceholder} value={r.value} onChange={(v) => update(r.id, { value: v })} />
                ) : (
                  <input aria-label={valueLabel} className={PLAIN} placeholder={valuePlaceholder} value={r.value} onChange={(e) => update(r.id, { value: e.target.value })} spellCheck={false} />
                )}
              </td>
              <td className="border border-pm-border text-center">
                {!isLast && (
                  <button aria-label={`Remove ${label} row ${i + 1}`} onClick={() => remove(r.id)} className="px-1.5 text-pm-mute hover:text-on-surface">
                    ×
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
    {editRow && (
      <aside role="dialog" aria-label={`Edit ${label} value`} className="fixed bottom-0 right-0 top-0 z-50 flex w-[min(640px,92vw)] flex-col border-l border-pm-border bg-pm-panel p-3 shadow-2xl">
        <div className="mb-2 flex items-center gap-2 text-[13px]">
          <span className="min-w-0 flex-1 truncate font-mono">{editRow.key || 'Value'}</span>
          {editRow.type === 'json' && (
            <button type="button" className="rounded border border-pm-border px-2 py-0.5 text-xs text-pm-mute hover:text-on-surface" onClick={() => { const p = prettyJson(editRow.value); if (p !== null) update(editRow.id, { value: p }); }}>
              Beautify
            </button>
          )}
          <button type="button" className="rounded border border-pm-border px-2 py-0.5 text-xs text-pm-mute hover:text-on-surface" onClick={() => setEditing(null)}>
            Done
          </button>
        </div>
        <VarInput
          multiline
          autoFocus
          rows={30}
          aria-label={`${label} value editor`}
          box="p-2 font-mono text-[12.5px] leading-[19px]"
          bordered
          inputClassName="h-[calc(100vh-5rem)] rounded border border-pm-border bg-pm-bg focus:border-pm-orange"
          value={editRow.value}
          onChange={(v) => update(editRow.id, { value: v })}
        />
      </aside>
    )}
    </>
  );
}
