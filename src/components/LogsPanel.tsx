import { useCallback, useEffect, useRef, useState, type KeyboardEvent as RKeyboardEvent, type MouseEvent as RMouseEvent } from 'react';
import { download, logsApi } from '../lib/api';
import { logEntryCurl, type CurlPrefs } from '../lib/curl';
import { formatSize, formatTime, statusColor, tryPrettyJson } from '../lib/format';
import { highlightJson } from '../lib/json';
import type { Doc } from '../lib/types';
import { CopyButton, MethodBadge, btn, btnGhost } from './ui';

interface Props {
  /** Bumped by the page after each send / CORS check, for live updates. */
  refreshKey: number;
  environments: Doc[];
  curlPrefs: CurlPrefs;
  onClose: () => void;
  onOpenInTab: (entry: Doc) => void;
  onResend: (entry: Doc) => void;
}

const SOURCE_LABEL: Record<string, string> = { send: 'send', 'cors-preflight': 'CORS preflight', 'cors-actual': 'CORS actual' };
const time = (iso: string) => new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
const statusText = (e: Doc) => (e.error ? e.error.code : `${e.status}`);
const statusCls = (e: Doc) => (e.error || e.status >= 500 ? 'rgb(var(--c-error))' : e.status >= 400 ? 'rgb(var(--c-warning))' : statusColor(e.status));

function Body({ text, testId }: { text?: string; testId: string }) {
  if (text === undefined || text === '') return <p className="text-pm-mute">No body.</p>;
  const pretty = tryPrettyJson(text);
  return (
    <pre data-testid={testId} className="pm-scroll max-h-72 overflow-auto whitespace-pre-wrap break-all rounded border border-pm-border bg-pm-bg p-2 font-mono text-[12px]">
      {pretty && pretty.length < 200_000 ? highlightJson(pretty) : text}
    </pre>
  );
}

/** Header names whose value is hidden behind an eye button (credentials and the HMAC headers). */
const HIDDEN_BY_DEFAULT = /^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-signature|x-client-id)$/i;
const SENSITIVE_NAME = /token|secret|api-key/i;
const MASK = '••••••';
const isHidden = (key: string) => HIDDEN_BY_DEFAULT.test(key) || SENSITIVE_NAME.test(key);
function Eye({ open }: { open: boolean }) {
  return (
    <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {open ? (
        <>
          <path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" />
          <circle cx="12" cy="12" r="3" />
        </>
      ) : (
        <>
          <path d="M17.9 17.9A10.1 10.1 0 0 1 12 19c-6.5 0-10-7-10-7a17.7 17.7 0 0 1 4.1-5.1" />
          <path d="M9.9 5.2A9.7 9.7 0 0 1 12 5c6.5 0 10 7 10 7a17.7 17.7 0 0 1-2.2 3.2" />
          <path d="M3 3l18 18" />
        </>
      )}
    </svg>
  );
}
const SENSITIVE_PARAM = /^(api_key|apikey|token|access_token|key|secret|password|signature)$|token|secret|password|api[-_]?key/i;
/** Hide the values of sensitive query parameters and the password of `user:pw@host` in a URL (display only). */
export function maskUrl(url: string): string {
  let out = url.replace(/(:\/\/[^:\s/@]+:)([^@\s/]+)(@)/, `$1${MASK}$3`);
  const q = out.indexOf('?');
  if (q < 0) return out;
  const hash = out.indexOf('#', q);
  const query = out.slice(q + 1, hash < 0 ? undefined : hash);
  const masked = query
    .split('&')
    .map((kv) => {
      const i = kv.indexOf('=');
      if (i < 0) return kv;
      let key = kv.slice(0, i);
      try {
        key = decodeURIComponent(key);
      } catch {
        /* keep as is */
      }
      return SENSITIVE_PARAM.test(key) && !kv.slice(i + 1).includes(MASK) ? `${kv.slice(0, i)}=${MASK}` : kv;
    })
    .join('&');
  return out.slice(0, q + 1) + masked + (hash < 0 ? '' : out.slice(hash));
}
const REDACTED_TIP = 'Redacted when this entry was saved. Turn on "Store sensitive values in log" in Settings to keep real values.';
function HeaderTable({ rows, testId }: { rows?: { key: string; value: string }[]; testId: string }) {
  const [shown, setShown] = useState<Set<number>>(new Set());
  if (!rows?.length) return <p className="text-pm-mute">No headers.</p>;
  // A value is only "real" when the server did not redact it while saving.
  const revealable = rows.map((h, i) => (isHidden(h.key) && !h.value.includes(MASK) ? i : -1)).filter((i) => i >= 0);
  const allShown = revealable.length > 0 && revealable.every((i) => shown.has(i));
  const toggle = (i: number) =>
    setShown((s) => {
      const n = new Set(s);
      if (n.has(i)) n.delete(i);
      else n.add(i);
      return n;
    });
  return (
    <div>
      {revealable.length > 1 && (
        <div className="mb-1 flex justify-end">
          <button type="button" className="flex items-center gap-1 text-[11px] text-pm-mute hover:text-pm-text" data-testid={`${testId}-toggle-all`} onClick={() => setShown(allShown ? new Set() : new Set(revealable))}>
            <Eye open={!allShown} />
            {allShown ? 'Hide all' : 'Show all'}
          </button>
        </div>
      )}
      <table className="w-full border-collapse text-[12px]" data-testid={testId}>
        <tbody>
          {rows.map((h, i) => {
            const hidden = isHidden(h.key);
            const redacted = h.value.includes(MASK);
            const visible = !hidden || redacted || shown.has(i);
            return (
              <tr key={i}>
                <td className="w-1/3 border border-pm-border p-1 font-mono text-pm-mute">{h.key}</td>
                <td className="break-all border border-pm-border p-1 font-mono">
                  <div className="flex items-start gap-1.5">
                    <span className="min-w-0 flex-1" data-testid="log-header-value">{visible ? h.value : MASK}</span>
                    {hidden && (
                      <button
                        type="button"
                        aria-label={`${shown.has(i) ? 'Hide' : 'Show'} value of ${h.key}`}
                        aria-pressed={shown.has(i)}
                        title={redacted ? REDACTED_TIP : shown.has(i) ? 'Hide value' : 'Show value'}
                        disabled={redacted}
                        data-testid="log-header-eye"
                        onClick={() => toggle(i)}
                        className="shrink-0 rounded p-0.5 text-pm-mute hover:bg-surface-container hover:text-pm-text disabled:cursor-not-allowed disabled:opacity-40"
                      >
                        <Eye open={shown.has(i) && !redacted} />
                      </button>
                    )}
                  </div>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
export default function LogsPanel({ refreshKey, environments, curlPrefs, onClose, onOpenInTab, onResend }: Props) {
  const [height, setHeight] = useState(() => Math.round(Math.min(window.innerHeight * 0.55, 460)));
  const [filters, setFilters] = useState({ q: '', method: '', status: '', source: '', environment: '' });
  const [items, setItems] = useState<Doc[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [total, setTotal] = useState(0);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [error, setError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [showUrl, setShowUrl] = useState(false);
  useEffect(() => setShowUrl(false), [selected]);
  const [detail, setDetail] = useState<Doc | null>(null);
  const [tab, setTab] = useState<'request' | 'response' | 'headers' | 'curl'>('request');
  const [confirmClear, setConfirmClear] = useState(false);
  const [shell, setShell] = useState<CurlPrefs['shell']>(curlPrefs.shell);
  const loadedPages = useRef(1);

  const params = useCallback((cursor?: string | null) => ({ ...filters, cursor: cursor ?? undefined, limit: 50 }), [filters]);

  // First page (and the pages already loaded) refresh on filter change, after sends, and by polling.
  const refresh = useCallback(async () => {
    try {
      let all: Doc[] = [];
      let cursor: string | null = null;
      let last: { nextCursor: string | null; total: number; warnings: string[] } = { nextCursor: null, total: 0, warnings: [] };
      for (let i = 0; i < loadedPages.current; i++) {
        last = await logsApi.list(params(cursor));
        all = all.concat((last as Doc).items);
        cursor = last.nextCursor;
        if (!cursor) break;
      }
      setItems(all);
      setNext(last.nextCursor);
      setTotal(last.total);
      setWarnings(last.warnings);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }, [params]);

  useEffect(() => {
    loadedPages.current = 1;
    void refresh();
  }, [filters, refresh]);
  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [refreshKey]);
  useEffect(() => {
    const t = window.setInterval(() => void refresh(), 3000);
    return () => window.clearInterval(t);
  }, [refresh]);

  useEffect(() => {
    if (!selected) return setDetail(null);
    let cancelled = false;
    logsApi
      .get(selected)
      .then((d) => !cancelled && setDetail(d))
      .catch(() => !cancelled && setDetail(null));
    return () => {
      cancelled = true;
    };
  }, [selected]);

  // Esc closes the panel (unless a dialog is open on top).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !document.querySelector('[role="dialog"]')) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const loadMore = async () => {
    if (!next) return;
    const r = await logsApi.list(params(next));
    loadedPages.current++;
    setItems((x) => x.concat(r.items));
    setNext(r.nextCursor);
  };

  const startResize = (e: RMouseEvent) => {
    e.preventDefault();
    const startY = e.clientY;
    const startH = height;
    const move = (ev: MouseEvent) => setHeight(Math.max(160, Math.min(window.innerHeight - 80, startH + (startY - ev.clientY))));
    const up = () => {
      window.removeEventListener('mousemove', move);
      window.removeEventListener('mouseup', up);
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
  };
  const keyResize = (e: RKeyboardEvent) => {
    if (e.key === 'ArrowUp') setHeight((h) => Math.min(window.innerHeight - 80, h + 40));
    if (e.key === 'ArrowDown') setHeight((h) => Math.max(160, h - 40));
  };

  const remove = async (id: string) => {
    await logsApi.remove(id);
    setSelected(null);
    void refresh();
  };
  const clearAll = async () => {
    await logsApi.clear();
    setConfirmClear(false);
    setSelected(null);
    void refresh();
  };
  const setF = (patch: Partial<typeof filters>) => setFilters((f) => ({ ...f, ...patch }));
  const sel = 'pm-input !py-0.5 text-[12px]';

  return (
    <section aria-label="Request log" data-testid="logs-panel" className="fixed inset-x-0 bottom-0 z-40 flex flex-col border-t-2 border-pm-orange/60 bg-surface-low text-pm-text shadow-[0_-10px_30px_rgba(0,0,0,0.5)]" style={{ height }}>
      <div
        role="separator"
        aria-orientation="horizontal"
        aria-label="Resize log panel"
        tabIndex={0}
        onMouseDown={startResize}
        onKeyDown={keyResize}
        className="h-1.5 shrink-0 cursor-ns-resize bg-pm-border/60 hover:bg-pm-orange focus-visible:bg-pm-orange focus-visible:outline-none"
      />
      <div className="flex flex-wrap items-center gap-2 border-b border-pm-border px-3 py-1.5 text-[12px]">
        <h2 className="mr-2 text-[13px] font-semibold">Console · Request log</h2>
        <span className="text-pm-mute" data-testid="logs-total">{total} entr{total === 1 ? 'y' : 'ies'}</span>
        <input aria-label="Search log" data-testid="logs-search" placeholder="Search URL or body" className="pm-input !py-0.5 w-44 text-[12px]" value={filters.q} onChange={(e) => setF({ q: e.target.value })} />
        <select aria-label="Filter method" data-testid="logs-filter-method" className={sel} value={filters.method} onChange={(e) => setF({ method: e.target.value })}>
          <option value="">All methods</option>
          {['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => (
            <option key={m}>{m}</option>
          ))}
        </select>
        <select aria-label="Filter status" data-testid="logs-filter-status" className={sel} value={filters.status} onChange={(e) => setF({ status: e.target.value })}>
          <option value="">All status</option>
          <option value="2xx">2xx</option>
          <option value="3xx">3xx</option>
          <option value="4xx">4xx</option>
          <option value="5xx">5xx</option>
          <option value="error">Errors</option>
        </select>
        <select aria-label="Filter source" data-testid="logs-filter-source" className={sel} value={filters.source} onChange={(e) => setF({ source: e.target.value })}>
          <option value="">All sources</option>
          <option value="send">send</option>
          <option value="cors-preflight">CORS preflight</option>
          <option value="cors-actual">CORS actual</option>
        </select>
        <select aria-label="Filter environment" data-testid="logs-filter-env" className={sel} value={filters.environment} onChange={(e) => setF({ environment: e.target.value })}>
          <option value="">All environments</option>
          <option value="__none__">No Environment</option>
          {environments.map((e) => (
            <option key={e.id} value={e.name}>
              {e.name}
            </option>
          ))}
        </select>
        <div className="ml-auto flex items-center gap-2">
          <button className={`${btnGhost} !py-0.5 text-[12px]`} onClick={() => download(logsApi.exportUrl())} data-testid="logs-export">Export JSON</button>
          {confirmClear ? (
            <span className="flex items-center gap-1" role="group" aria-label="Confirm clear log">
              Delete all entries?
              <button className={`${btn} bg-error !py-0.5 text-[12px] text-on-primary`} onClick={() => void clearAll()} data-testid="logs-clear-confirm">Yes, clear</button>
              <button className={`${btnGhost} !py-0.5 text-[12px]`} onClick={() => setConfirmClear(false)}>No</button>
            </span>
          ) : (
            <button className={`${btnGhost} !py-0.5 text-[12px] text-error`} onClick={() => setConfirmClear(true)} data-testid="logs-clear">Clear all</button>
          )}
          <button aria-label="Close request log" onClick={onClose} className="rounded px-2 text-lg leading-none text-pm-mute hover:bg-surface-high hover:text-on-surface" data-testid="logs-close">×</button>
        </div>
      </div>
      {(error || warnings.length > 0) && <p className="px-3 py-1 text-[11px] text-warning">{error || warnings.join(' ')}</p>}

      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        <div className="pm-scroll min-h-0 overflow-y-auto border-pm-border md:w-[52%] md:border-r" data-testid="logs-list">
          {items.length === 0 && <p className="p-4 text-[12px] text-pm-mute">No requests logged yet. Send a request and it shows up here.</p>}
          <ul>
            {items.map((e) => (
              <li key={e.id}>
                <button
                  onClick={() => setSelected(e.id)}
                  aria-current={selected === e.id}
                  data-testid="log-row"
                  className={`grid w-full grid-cols-[4.2rem_3rem_minmax(0,1fr)_auto] items-center gap-2 border-b border-pm-border/60 px-3 py-1 text-left text-[12px] hover:bg-surface-container ${selected === e.id ? 'bg-surface-high' : ''}`}
                >
                  <span className="font-mono text-pm-mute">{time(e.timestamp)}</span>
                  <MethodBadge method={e.method} />
                  <span className="truncate font-mono" title={maskUrl(e.resolvedUrl)}>{maskUrl(e.resolvedUrl)}</span>
                  <span className="flex items-center gap-2 whitespace-nowrap">
                    <b data-testid="log-status" style={{ color: statusCls(e) }}>{statusText(e)}</b>
                    <span className="text-pm-mute">{formatTime(e.durationMs)}</span>
                    {e.sizeBytes !== undefined && <span className="hidden text-pm-mute sm:inline">{formatSize(e.sizeBytes)}</span>}
                    <span data-testid="log-source" className="rounded bg-surface-container px-1 text-[11px] uppercase text-pm-mute">{SOURCE_LABEL[e.source] ?? e.source}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
          {next && (
            <button className={`${btnGhost} m-2 !py-0.5 text-[12px]`} onClick={() => void loadMore()} data-testid="logs-more">
              Load more
            </button>
          )}
        </div>

        <div className="pm-scroll min-h-0 flex-1 overflow-y-auto p-3 text-[12.5px]" data-testid="log-detail">
          {!detail && <p className="text-pm-mute">Select an entry to see the request and response.</p>}
          {detail && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <MethodBadge method={detail.method} className="text-[12px]" />
                <span className="min-w-0 flex-1 break-all font-mono" data-testid="log-detail-url">{showUrl ? detail.resolvedUrl : maskUrl(detail.resolvedUrl)}</span>
                {maskUrl(detail.resolvedUrl) !== detail.resolvedUrl && (
                  <button type="button" aria-label={showUrl ? 'Hide sensitive values in URL' : 'Show sensitive values in URL'} aria-pressed={showUrl} title={showUrl ? 'Hide values' : 'Show values'} data-testid="log-url-eye" onClick={() => setShowUrl((v) => !v)} className="shrink-0 rounded p-0.5 text-pm-mute hover:bg-surface-container hover:text-pm-text">
                    <Eye open={showUrl} />
                  </button>
                )}
                <b style={{ color: statusCls(detail) }} data-testid="log-detail-status">
                  {detail.error ? `${detail.error.code}` : `${detail.status} ${detail.statusText}`}
                </b>
                <span className="text-pm-mute" data-testid="log-detail-time">{formatTime(detail.durationMs)}</span>
                {detail.sizeBytes !== undefined && <span className="text-pm-mute" data-testid="log-detail-size">{formatSize(detail.sizeBytes)}</span>}
              </div>
              <p className="text-[11px] text-pm-mute">
                {new Date(detail.timestamp).toLocaleString()} · {SOURCE_LABEL[detail.source] ?? detail.source}
                {detail.environmentName ? ` · env ${detail.environmentName}` : ''}
                {detail.requestName ? ` · ${detail.requestName}` : ''} · auth {detail.authType}
              </p>
              {detail.rawUrl && detail.rawUrl !== detail.resolvedUrl && <p className="break-all font-mono text-[11px] text-pm-mute">raw: {showUrl ? detail.rawUrl : maskUrl(detail.rawUrl)}</p>}
              {detail.redacted && (
                <p role="note" data-testid="log-redacted" className="rounded border border-warning/40 bg-warning/10 px-2 py-1 text-[11px] text-warning">
                  Sensitive values were redacted (••••••) before this entry was saved.
                </p>
              )}
              {detail.error && <p className="rounded border border-error/50 bg-error/10 px-2 py-1 text-[12px]">{detail.error.message}</p>}
              <div className="flex flex-wrap gap-2">
                <CopyButton text={detail.resolvedUrl} label="Copy URL" testId="log-copy-url" />
                <CopyButton text={() => JSON.stringify({ method: detail.method, url: detail.resolvedUrl, headers: detail.request?.headers, body: detail.request?.body }, null, 2)} label="Copy request" testId="log-copy-request" />
                <CopyButton text={detail.response?.body ?? ''} label="Copy response body" testId="log-copy-response" />
                <button className={`${btnGhost} !py-1 text-xs`} onClick={() => onOpenInTab(detail)} data-testid="log-open-tab">Open in new tab</button>
                <button className={`${btnGhost} !py-1 text-xs`} onClick={() => onResend(detail)} data-testid="log-resend">Re-send</button>
                <button className={`${btnGhost} !py-1 text-xs text-error`} onClick={() => void remove(detail.id)} data-testid="log-delete">Delete</button>
              </div>
              <div className="flex gap-1 border-b border-pm-border" role="tablist" aria-label="Log entry sections">
                {(['request', 'response', 'headers', 'curl'] as const).map((t) => (
                  <button key={t} role="tab" aria-selected={tab === t} onClick={() => setTab(t)} data-testid={`log-tab-${t}`} className={`border-b-2 px-2 py-1 text-[12px] ${tab === t ? 'border-pm-orange text-on-surface' : 'border-transparent text-pm-mute hover:text-on-surface'}`}>
                    {t === 'curl' ? 'cURL' : t[0].toUpperCase() + t.slice(1)}
                  </button>
                ))}
              </div>
              <div role="tabpanel">
                {tab === 'request' && (
                  <>
                    {detail.request?.bodyTruncated && <p className="mb-1 text-[11px] text-warning">Body truncated to 256 KB.</p>}
                    <Body text={detail.request?.body} testId="log-request-body" />
                  </>
                )}
                {tab === 'response' &&
                  (detail.response?.binary ? (
                    <p className="text-pm-mute">Binary response ({detail.response.contentType ?? 'unknown type'}, {formatSize(detail.response.size)}). Only metadata is stored.</p>
                  ) : (
                    <>
                      {detail.response?.truncated && <p className="mb-1 text-[11px] text-warning">Body truncated to 256 KB.</p>}
                      <Body text={detail.response?.body} testId="log-response-body" />
                    </>
                  ))}
                {tab === 'headers' && (
                  <div className="space-y-2">
                    <h4 className="text-[11px] uppercase text-pm-mute">Request headers</h4>
                    <HeaderTable rows={detail.request?.headers} testId="log-request-headers" />
                    <h4 className="text-[11px] uppercase text-pm-mute">Response headers</h4>
                    <HeaderTable rows={detail.response?.headers} testId="log-response-headers" />
                  </div>
                )}
                {tab === 'curl' && (
                  <div className="space-y-2">
                    <div className="flex items-center gap-2">
                      <select aria-label="Log cURL shell" className={sel} value={shell} onChange={(e) => setShell(e.target.value as CurlPrefs['shell'])}>
                        <option value="bash">bash/zsh</option>
                        <option value="cmd">Windows CMD</option>
                        <option value="powershell">PowerShell</option>
                      </select>
                      <CopyButton text={logEntryCurl(detail as never, { shell, multiline: true })} label="Copy" primary testId="log-curl-copy" />
                    </div>
                    <pre data-testid="log-curl" className="pm-scroll max-h-64 overflow-auto whitespace-pre-wrap break-all rounded border border-pm-border bg-pm-bg p-2 font-mono text-[12px]">
                      {logEntryCurl(detail as never, { shell, multiline: true })}
                    </pre>
                    <p className="text-[11px] text-pm-mute">What molebila actually sent (redacted values stay redacted).</p>
                  </div>
                )}
              </div>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
