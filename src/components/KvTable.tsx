import { withTrailingEmpty } from '../lib/kv';
import type { KV } from '../lib/types';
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
}

const BOX = 'px-2 py-1.5 font-mono text-[12px] leading-[18px]';
const PLAIN = `w-full bg-transparent ${BOX} outline-none focus:bg-white/5`;

export default function KvTable({ rows, onChange, label, keyPlaceholder = 'Key', valuePlaceholder = 'Value', vars, varKeys }: Props) {
  const display = withTrailingEmpty(rows);
  // state always keeps one trailing empty row (stable id) so inputs never remount while typing
  const update = (id: string, patch: Partial<KV>) => onChange(withTrailingEmpty(display.map((r) => (r.id === id ? { ...r, ...patch } : r))));
  const remove = (id: string) => onChange(withTrailingEmpty(display.filter((r) => r.id !== id)));
  return (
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
                  <input type="checkbox" aria-label={`${label} row ${i + 1} enabled`} checked={r.enabled} onChange={(e) => update(r.id, { enabled: e.target.checked })} className="accent-[#FF6C37]" />
                )}
              </td>
              <td className="border border-pm-border p-0">
                {varKeys ? (
                  <VarInput aria-label={keyLabel} box={BOX} inputClassName="focus:bg-white/5" placeholder={keyPlaceholder} value={r.key} onChange={(v) => update(r.id, { key: v })} />
                ) : (
                  <input aria-label={keyLabel} className={PLAIN} placeholder={keyPlaceholder} value={r.key} onChange={(e) => update(r.id, { key: e.target.value })} spellCheck={false} />
                )}
              </td>
              <td className="border border-pm-border p-0">
                {vars ? (
                  <VarInput aria-label={valueLabel} box={BOX} inputClassName="focus:bg-white/5" placeholder={valuePlaceholder} value={r.value} onChange={(v) => update(r.id, { value: v })} />
                ) : (
                  <input aria-label={valueLabel} className={PLAIN} placeholder={valuePlaceholder} value={r.value} onChange={(e) => update(r.id, { value: e.target.value })} spellCheck={false} />
                )}
              </td>
              <td className="border border-pm-border text-center">
                {!isLast && (
                  <button aria-label={`Remove ${label} row ${i + 1}`} onClick={() => remove(r.id)} className="px-1.5 text-pm-mute hover:text-white">
                    ×
                  </button>
                )}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
