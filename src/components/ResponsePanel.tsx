import { useMemo, useState } from 'react';
import { base64ToBytes, contentTypeOf, hexDump, saveBlob, suggestFilename } from '../lib/download';
import { formatSize, formatTime, statusColor, tryPrettyJson } from '../lib/format';
import { highlightJson } from '../lib/json';
import type { Draft } from '../lib/types';
import { btnGhost } from './ui';

const HIGHLIGHT_LIMIT = 400_000;

export default function ResponsePanel({ draft, onCancel }: { draft: Draft; onCancel: () => void }) {
  const [tab, setTab] = useState<'body' | 'headers'>('body');
  const [view, setView] = useState<'pretty' | 'raw'>('pretty');
  const [copied, setCopied] = useState(false);
  const r = draft.response;

  const pretty = useMemo(() => (r && r.ok ? tryPrettyJson(r.body) : null), [r]);
  const bytes = useMemo(() => (r && r.ok && r.isBinary && r.bodyBase64 ? base64ToBytes(r.bodyBase64) : null), [r]);
  const hex = useMemo(() => (bytes ? hexDump(bytes) : ''), [bytes]);
  const shown = r && r.ok ? (r.isBinary ? hex : view === 'pretty' && pretty ? pretty : r.body) : '';

  const save = () => {
    if (!r || !r.ok) return;
    const name = suggestFilename(r.headers, r.requestUrl);
    const type = contentTypeOf(r.headers);
    if (bytes) saveBlob(bytes, name, type);
    else saveBlob(view === 'pretty' && pretty ? pretty : r.body, name, type);
  };

  const copy = async () => {
    if (!r || !r.ok) return;
    const text = tab === 'headers' ? r.headers.map((h) => `${h.key}: ${h.value}`).join('\n') : shown;
    try {
      await navigator.clipboard.writeText(text);
    } catch {
      const ta = document.createElement('textarea');
      ta.value = text;
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      ta.remove();
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  return (
    <section aria-label="Response" className="flex min-h-[260px] flex-1 flex-col border-t border-pm-border bg-pm-bg" data-testid="response-panel">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-pm-border px-3 py-1.5">
        <div className="flex gap-1" role="tablist" aria-label="Response sections">
          {(['body', 'headers'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`border-b-2 px-2 py-1 text-[13px] capitalize ${tab === t ? 'border-pm-orange text-white' : 'border-transparent text-pm-mute hover:text-white'}`}>
              {t === 'headers' && r?.ok ? `Headers (${r.headers.length})` : t}
            </button>
          ))}
        </div>
        {r?.ok && (
          <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 text-xs" data-testid="response-meta">
            <span>
              Status: <b data-testid="resp-status" style={{ color: statusColor(r.status) }}>{r.status} {r.statusText}</b>
            </span>
            <span>
              Time: <b data-testid="resp-time" className="text-[#0CBB52]">{formatTime(r.timeMs)}</b>
            </span>
            <span>
              Size: <b data-testid="resp-size" className="text-[#0CBB52]">{formatSize(r.size)}</b>
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-auto pm-scroll p-3">
        {draft.sending && (
          <div className="flex items-center gap-3 text-sm text-pm-mute" role="status">
            <span className="inline-block h-4 w-4 animate-spin rounded-full border-2 border-pm-orange border-t-transparent" />
            Sending request…
            <button className={btnGhost} onClick={onCancel}>
              Cancel
            </button>
          </div>
        )}
        {!draft.sending && draft.sendWarning && draft.sendWarning.length > 0 && (
          <div role="status" data-testid="send-warning" className="mb-2 rounded border border-[#FFB400]/50 bg-[#FFB400]/10 px-3 py-2 text-xs text-[#ffc933]">
            Sent with unresolved variable{draft.sendWarning.length > 1 ? 's' : ''}: {draft.sendWarning.map((n) => `{{${n}}}`).join(', ')}. They were sent as literal text.
          </div>
        )}
        {!draft.sending && !r && draft.restoredMeta && (
          <div data-testid="restored-meta" className="rounded border border-pm-border bg-pm-panel p-3 text-sm text-pm-mute">
            {draft.restoredMeta.ok ? (
              <>
                Last response before this session was restored:{' '}
                <b style={{ color: statusColor(draft.restoredMeta.status ?? 0) }}>
                  {draft.restoredMeta.status} {draft.restoredMeta.statusText}
                </b>
                {draft.restoredMeta.timeMs !== undefined && <> · {formatTime(draft.restoredMeta.timeMs)}</>}
                {draft.restoredMeta.size !== undefined && <> · {formatSize(draft.restoredMeta.size)}</>}
              </>
            ) : (
              <>Last attempt before this session was restored failed: {draft.restoredMeta.errorCode}</>
            )}
            <p className="mt-1 text-xs">Response bodies are not kept by auto-save. Press Send to fetch it again.</p>
          </div>
        )}
        {!draft.sending && !r && !draft.restoredMeta && (
          <div className="flex h-full min-h-[120px] items-center justify-center text-sm text-pm-mute">Enter a URL and press Send (Ctrl/Cmd + Enter) to get a response.</div>
        )}
        {!draft.sending && r && !r.ok && (
          <div role="alert" data-testid="resp-error" className="rounded border border-[#F93E3E]/50 bg-[#F93E3E]/10 p-3 text-sm">
            <div className="mb-1 font-mono text-xs text-[#ff8080]">{r.error.code}</div>
            {r.error.message}
          </div>
        )}
        {!draft.sending && r?.ok && tab === 'body' && (
          <>
            <div className="mb-2 flex items-center gap-2">
              <div className="flex overflow-hidden rounded border border-pm-border text-xs" role="group" aria-label="Body view">
                {(['pretty', 'raw'] as const).map((v) => (
                  <button key={v} aria-pressed={view === v} onClick={() => setView(v)} className={`px-2.5 py-1 capitalize ${view === v ? 'bg-white/10 text-white' : 'text-pm-mute hover:text-white'}`}>
                    {v}
                  </button>
                ))}
              </div>
              <button className={`${btnGhost} ml-auto !py-1 text-xs`} onClick={copy} aria-label="Copy response">
                {copied ? 'Copied!' : 'Copy'}
              </button>
              <button className={`${btnGhost} !py-1 text-xs`} onClick={save} aria-label="Save response to file" data-testid="resp-save" disabled={r.body === '' && !bytes}>
                Save to file
              </button>
            </div>
            {r.isBinary ? (
              <>
                <p className="mb-2 text-xs text-pm-mute">
                  Binary response ({contentTypeOf(r.headers)}, {formatSize(r.size)}). Hex preview of the first 4 KB. Use “Save to file” for the full content.
                </p>
                <pre data-testid="resp-body" className="whitespace-pre font-mono text-[12.5px] leading-relaxed text-pm-text">{hex}</pre>
              </>
            ) : r.body === '' ? (
              <p className="text-sm text-pm-mute">This response has no body.</p>
            ) : (
              <pre data-testid="resp-body" className="whitespace-pre-wrap break-all font-mono text-[12.5px] leading-relaxed text-pm-text">
                {view === 'pretty' && pretty && shown.length < HIGHLIGHT_LIMIT ? highlightJson(shown) : shown}
              </pre>
            )}
          </>
        )}
        {!draft.sending && r?.ok && tab === 'headers' && (
          <>
            <div className="mb-2 flex">
              <button className={`${btnGhost} ml-auto !py-1 text-xs`} onClick={copy} aria-label="Copy headers">
                {copied ? 'Copied!' : 'Copy'}
              </button>
            </div>
            <table className="w-full border-collapse text-[12.5px]" data-testid="resp-headers">
              <thead>
                <tr className="text-left text-xs text-pm-mute">
                  <th className="border border-pm-border p-1.5 font-normal">Key</th>
                  <th className="border border-pm-border p-1.5 font-normal">Value</th>
                </tr>
              </thead>
              <tbody>
                {r.headers.map((h, i) => (
                  <tr key={i}>
                    <td className="border border-pm-border p-1.5 font-mono">{h.key}</td>
                    <td className="break-all border border-pm-border p-1.5 font-mono">{h.value}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        )}
      </div>
    </section>
  );
}
