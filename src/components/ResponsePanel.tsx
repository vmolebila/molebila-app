import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { base64ToBytes, contentTypeOf, hexDump, saveBlob, suggestFilename } from '../lib/download';
import { formatSize, formatTime, statusColor, tryPrettyJson } from '../lib/format';
import { highlightJson } from '../lib/json';
import type { Draft } from '../lib/types';
import { btnGhost } from './ui';

const HIGHLIGHT_LIMIT = 400_000;
const MAX_MATCHES = 5000;
/** Start offsets of every case-insensitive occurrence of `q` in `text` (capped). */
function findMatches(text: string, q: string): number[] {
  const out: number[] = [];
  if (!q) return out;
  const t = text.toLowerCase();
  const n = q.toLowerCase();
  for (let i = t.indexOf(n); i >= 0 && out.length < MAX_MATCHES; i = t.indexOf(n, i + n.length)) out.push(i);
  return out;
}
function markText(text: string, starts: number[], len: number, current: number): ReactNode[] {
  const out: ReactNode[] = [];
  let pos = 0;
  starts.forEach((st, i) => {
    if (st > pos) out.push(text.slice(pos, st));
    out.push(
      <mark key={i} data-current={i === current ? 'true' : undefined} className={i === current ? 'rounded-sm bg-primary-container text-white' : 'rounded-sm bg-warning/40 text-on-surface'}>
        {text.slice(st, st + len)}
      </mark>,
    );
    pos = st + len;
  });
  out.push(text.slice(pos));
  return out;
}

export default function ResponsePanel({ draft, onCancel }: { draft: Draft; onCancel: () => void }) {
  const [tab, setTab] = useState<'body' | 'headers'>('body');
  const [view, setView] = useState<'pretty' | 'raw'>('pretty');
  const [copied, setCopied] = useState(false);
  const [query, setQuery] = useState('');
  const [cur, setCur] = useState(0);
  const bodyRef = useRef<HTMLPreElement>(null);
  const r = draft.response;

  const pretty = useMemo(() => (r && r.ok ? tryPrettyJson(r.body) : null), [r]);
  const bytes = useMemo(() => (r && r.ok && r.isBinary && r.bodyBase64 ? base64ToBytes(r.bodyBase64) : null), [r]);
  const hex = useMemo(() => (bytes ? hexDump(bytes) : ''), [bytes]);
  const shown = r && r.ok ? (r.isBinary ? hex : view === 'pretty' && pretty ? pretty : r.body) : '';

  const matches = useMemo(() => findMatches(shown, query), [shown, query]);
  const current = matches.length ? Math.min(cur, matches.length - 1) : 0;
  useEffect(() => setCur(0), [query, shown]);
  useEffect(() => {
    bodyRef.current?.querySelector('mark[data-current="true"]')?.scrollIntoView({ block: 'center' });
  }, [current, matches, tab]);
  const step = (d: number) => matches.length && setCur((current + d + matches.length) % matches.length);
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
    <section aria-label="Response" className="flex min-h-[260px] flex-1 flex-col rounded-[10px] border border-outline-variant bg-surface-lowest" data-testid="response-panel">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-b border-pm-border px-4 pt-3">
        <h2 className="font-display text-[16px] font-semibold">Response</h2>
        <div className="flex gap-1" role="tablist" aria-label="Response sections">
          {(['body', 'headers'] as const).map((t) => (
            <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} className={`-mb-px border-b-2 px-2.5 py-2 text-[13px] font-medium capitalize transition-colors duration-100 ${tab === t ? 'border-pm-orange text-pm-orange' : 'border-transparent text-pm-mute hover:text-pm-text'}`}>
              {t === 'headers' && r?.ok ? `Headers (${r.headers.length})` : t}
            </button>
          ))}
        </div>
        {r?.ok && (
          <div className="tnum mb-2 ml-auto flex flex-wrap items-center gap-x-4 gap-y-1 font-mono text-xs" data-testid="response-meta">
            <span>
              <span className="sr-only">Status: </span>
              <b data-testid="resp-status" className="rounded-full bg-surface-container px-2.5 py-0.5 font-medium" style={{ color: statusColor(r.status) }}>{r.status} {r.statusText}</b>
            </span>
            <span>
              Time: <b data-testid="resp-time" className="font-medium text-on-surface">{formatTime(r.timeMs)}</b>
            </span>
            <span>
              Size: <b data-testid="resp-size" className="font-medium text-on-surface">{formatSize(r.size)}</b>
            </span>
          </div>
        )}
      </div>

      <div className="flex-1 overflow-auto pm-scroll p-4">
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
          <div role="status" data-testid="send-warning" className="mb-2 rounded border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning">
            Sent with unresolved variable{draft.sendWarning.length > 1 ? 's' : ''}: {draft.sendWarning.map((n) => `{{${n}}}`).join(', ')}. They were sent as literal text.
          </div>
        )}
        {!draft.sending && !r && draft.restoredMeta && (
          <div data-testid="restored-meta" className="rounded-[10px] border border-outline-variant bg-surface-lowest p-3 text-sm text-pm-mute">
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
          <div role="alert" data-testid="resp-error" className="rounded border border-error/50 bg-error/10 p-3 text-sm">
            <div className="mb-1 font-mono text-xs text-error">{r.error.code}</div>
            {r.error.message}
          </div>
        )}
        {!draft.sending && r?.ok && tab === 'body' && (
          <>
            <div className="mb-2 flex items-center gap-2">
              <div className="flex overflow-hidden rounded-[10px] border border-pm-border bg-surface-container p-0.5 text-xs" role="group" aria-label="Body view">
                {(['pretty', 'raw'] as const).map((v) => (
                  <button key={v} aria-pressed={view === v} onClick={() => setView(v)} className={`rounded-[8px] px-3 py-1 font-mono capitalize ${view === v ? 'bg-surface-lowest text-pm-text shadow-sm' : 'text-pm-mute hover:text-pm-text'}`}>
                    {v}
                  </button>
                ))}
              </div>
              {!(r.body === '' && !r.isBinary) && (
                <div className="ml-2 flex items-center gap-1 text-xs">
                  <input
                    type="search"
                    aria-label="Search response body"
                    placeholder="Search"
                    className="pm-input w-44 !py-1"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        step(e.shiftKey ? -1 : 1);
                      } else if (e.key === 'Escape') setQuery('');
                    }}
                  />
                  {query && (
                    <>
                      <span data-testid="search-count" className="min-w-[4.5rem] text-pm-mute">
                        {matches.length ? `${current + 1} of ${matches.length}${matches.length >= MAX_MATCHES ? '+' : ''}` : 'No results'}
                      </span>
                      <button className={`${btnGhost} !px-1.5 !py-0.5`} aria-label="Previous match" disabled={!matches.length} onClick={() => step(-1)}>
                        ↑
                      </button>
                      <button className={`${btnGhost} !px-1.5 !py-0.5`} aria-label="Next match" disabled={!matches.length} onClick={() => step(1)}>
                        ↓
                      </button>
                    </>
                  )}
                </div>
              )}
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
                <pre ref={bodyRef} data-testid="resp-body" className="whitespace-pre rounded-[10px] border border-outline-variant bg-surface-container p-4 font-mono text-[12.5px] leading-relaxed text-pm-text">
                  {query && matches.length ? markText(hex, matches, query.length, current) : hex}
                </pre>
              </>
            ) : r.body === '' ? (
              <p className="text-sm text-pm-mute">This response has no body.</p>
            ) : (
              <pre ref={bodyRef} data-testid="resp-body" className="whitespace-pre-wrap break-all rounded-[10px] border border-outline-variant bg-surface-container p-4 font-mono text-[12.5px] leading-relaxed text-pm-text">
                {query && matches.length ? markText(shown, matches, query.length, current) : view === 'pretty' && pretty && shown.length < HIGHLIGHT_LIMIT ? highlightJson(shown) : shown}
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
