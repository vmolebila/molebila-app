import { useMemo, useState } from 'react';
import { unresolvedIn } from '../lib/api';
import { buildQuery, paramsFromUrl, urlFromParams, withTrailingEmpty } from '../lib/kv';
import { METHODS, METHOD_COLORS, type AuthType, type BodyMode, type Draft, type Method, type RawType } from '../lib/types';
import { useVars } from '../lib/varContext';
import type { CurlPrefs } from '../lib/curl';
import CorsPanel from './CorsPanel';
import CurlPanel from './CurlPanel';
import KvTable from './KvTable';
import { btnGhost } from './ui';
import VarInput from './VarInput';

type SubTab = 'params' | 'auth' | 'headers' | 'body' | 'cors' | 'settings' | 'hmac';

interface Props {
  draft: Draft;
  onChange: (patch: Partial<Draft>) => void;
  onSend: () => void;
  onSave: () => void;
  onCors: () => void;
  curlPrefs: CurlPrefs;
  onCurlPrefs: (p: CurlPrefs) => void;
  /** Called with the pasted text; return true when it was handled (e.g. cURL import) to cancel the normal paste. */
  onUrlPaste?: (text: string) => boolean;
  /** Focus the URL bar on mount (new request created from an import). */
  focusUrl?: boolean;
}

const FIELD_BOX = 'px-2 py-[5px] font-mono text-[13px] leading-5';
const FIELD_INPUT = 'rounded-[10px] border border-pm-border bg-surface-lowest focus:border-pm-orange';

export default function RequestBuilder({ draft, onChange, onSend, onSave, onCors, curlPrefs, onCurlPrefs, onUrlPaste, focusUrl }: Props) {
  const [tab, setTab] = useState<SubTab>('params');
  const vars = useVars();
  const activeCount = (rows: Draft['params']) => rows.filter((r) => r.enabled && (r.key || r.value)).length;
  const missing = useMemo(() => unresolvedIn(draft, vars), [draft, vars]);

  const tabs: { id: SubTab; label: string; badge?: number | string }[] = [
    { id: 'params', label: 'Params', badge: activeCount(draft.params) || undefined },
    { id: 'auth', label: 'Authorization', badge: draft.auth.type !== 'none' ? '●' : undefined },
    { id: 'headers', label: 'Headers', badge: activeCount(draft.headers) || undefined },
    { id: 'body', label: 'Body', badge: draft.body.mode !== 'none' ? '●' : undefined },
    { id: 'cors', label: 'CORS Check' },
    { id: 'settings', label: 'Settings' },
    { id: 'hmac', label: 'HMAC', badge: draft.hmac.enabled ? '●' : undefined },
  ];

  return (
    <section aria-label="Request builder" className="flex flex-col">
      <div className="flex flex-wrap items-stretch gap-2 p-4">
        <div className="flex min-w-0 flex-1 basis-72 items-stretch rounded-[10px] border border-pm-border bg-surface-container focus-within:border-pm-orange">
          <select
            aria-label="HTTP method"
            value={draft.method}
            onChange={(e) => onChange({ method: e.target.value as Method })}
            className="rounded-l-[10px] border-r border-pm-border bg-transparent px-3 font-mono text-[13px] font-semibold outline-none"
            style={{ color: METHOD_COLORS[draft.method] }}
            data-testid="method-select"
          >
            {METHODS.map((m) => (
              <option key={m} value={m} style={{ color: METHOD_COLORS[m] }}>
                {m}
              </option>
            ))}
          </select>
          <VarInput
            aria-label="Request URL"
            data-testid="url-input"
            className="min-w-0 flex-1"
            box="px-3 py-2 font-mono text-[13px] leading-5"
            value={draft.url}
            onChange={(v) => onChange({ url: v, params: withTrailingEmpty(paramsFromUrl(v, draft.params)) })}
            onPaste={(e) => {
              if (onUrlPaste?.(e.clipboardData.getData('text/plain'))) e.preventDefault();
            }}
            autoFocus={focusUrl}
            placeholder="Enter URL or paste a cURL command, e.g. {{base_url}}/api"
          />
        </div>
        <button
          onClick={onSend}
          disabled={draft.sending}
          data-testid="send-btn"
          className="flex items-center gap-2 rounded-[10px] bg-primary-container px-6 text-[13px] font-medium text-white transition-opacity duration-100 hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-60"
        >
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M5 4l14 8-14 8z" />
          </svg>
          {draft.sending ? 'Sending…' : 'Send'}
        </button>
        <button onClick={onSave} data-testid="save-btn" className={`${btnGhost} flex items-center gap-2 px-4`}>
          <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 3h12v18l-6-4-6 4z" />
          </svg>
          Save
        </button>
      </div>
      {missing.length > 0 && (
        <p className="px-4 pb-2 text-xs text-error" data-testid="unresolved-vars">
          Unresolved variable{missing.length > 1 ? 's' : ''}: {missing.map((m) => `{{${m}}}`).join(', ')}. Define {missing.length > 1 ? 'them' : 'it'} in the active environment, the collection's Variables, or Globals. You can still send.
        </p>
      )}

      <div className="mx-4 flex gap-1 overflow-x-auto border-b border-pm-border" role="tablist" aria-label="Request sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-medium transition-colors duration-100 ${tab === t.id ? 'border-pm-orange text-pm-orange' : 'border-transparent text-pm-mute hover:text-pm-text'}`}
          >
            {t.label}
            {t.badge !== undefined && <span className="tnum ml-1 font-mono text-[11px] text-success">{t.badge}</span>}
          </button>
        ))}
        <button
          type="button"
          data-testid="curl-toggle"
          aria-pressed={curlPrefs.open}
          aria-label="Show cURL"
          title="Show this request as cURL"
          onClick={() => onCurlPrefs({ ...curlPrefs, open: !curlPrefs.open })}
          className={`my-1 ml-auto shrink-0 whitespace-nowrap rounded-[10px] px-2.5 py-1 font-mono text-[12px] ${curlPrefs.open ? 'bg-secondary-container text-on-secondary-container' : 'text-pm-mute hover:text-pm-text'}`}
        >
          &lt;/&gt; cURL
        </button>
      </div>

      <div className="flex min-w-0 flex-col lg:flex-row">
      <div className="min-w-0 flex-1 p-4" role="tabpanel">
        {tab === 'params' && (
          <>
            <h3 className="mb-2 text-xs text-pm-mute">Query Params</h3>
            <KvTable label="Param" vars rows={draft.params} onChange={(rows) => onChange({ params: rows, url: urlFromParams(draft.url, rows) })} />
            <p className="mt-2 text-[11px] text-pm-mute">Query string: <span className="font-mono">{buildQuery(draft.params) || '(empty)'}</span></p>
          </>
        )}
        {tab === 'headers' && (
          <>
            <h3 className="mb-2 text-xs text-pm-mute">Headers</h3>
            <KvTable label="Header" vars varKeys rows={draft.headers} onChange={(rows) => onChange({ headers: rows })} />
          </>
        )}
        {tab === 'auth' && (
          <div className="max-w-xl space-y-3 text-[13px]">
            <div>
              <label htmlFor="auth-type" className="mb-1 block text-xs text-pm-mute">Type</label>
              <select id="auth-type" className="pm-input" value={draft.auth.type} onChange={(e) => onChange({ auth: { ...draft.auth, type: e.target.value as AuthType } })}>
                <option value="none">No Auth</option>
                <option value="bearer">Bearer Token</option>
                <option value="basic">Basic Auth</option>
                <option value="apikey">API Key</option>
              </select>
            </div>
            {draft.keepAuth !== undefined && draft.auth.type === 'none' && (
              <p className="text-xs text-warning">This request uses an auth type molebila cannot edit. It is preserved when you save and ignored when sending.</p>
            )}
            {draft.auth.type === 'bearer' && <Field id="auth-token" label="Token" value={draft.auth.token} onChange={(v) => onChange({ auth: { ...draft.auth, token: v } })} />}
            {draft.auth.type === 'basic' && (
              <>
                <Field id="auth-username" label="Username" value={draft.auth.username} onChange={(v) => onChange({ auth: { ...draft.auth, username: v } })} />
                <Field id="auth-password" label="Password" secret value={draft.auth.password} onChange={(v) => onChange({ auth: { ...draft.auth, password: v } })} />
              </>
            )}
            {draft.auth.type === 'apikey' && (
              <>
                <Field id="auth-key" label="Key" value={draft.auth.key} onChange={(v) => onChange({ auth: { ...draft.auth, key: v } })} />
                <Field id="auth-value" label="Value" value={draft.auth.value} onChange={(v) => onChange({ auth: { ...draft.auth, value: v } })} />
                <div>
                  <label htmlFor="auth-in" className="mb-1 block text-xs text-pm-mute">Add to</label>
                  <select id="auth-in" className="pm-input" value={draft.auth.in} onChange={(e) => onChange({ auth: { ...draft.auth, in: e.target.value as 'header' | 'query' } })}>
                    <option value="header">Header</option>
                    <option value="query">Query Params</option>
                  </select>
                </div>
              </>
            )}
          </div>
        )}
        {tab === 'body' && <BodyEditor draft={draft} onChange={onChange} />}
        {tab === 'cors' && <CorsPanel draft={draft} curlPrefs={curlPrefs} onOrigin={(v) => onChange({ corsOrigin: v })} onRun={onCors} />}
        {tab === 'hmac' && <HmacPanel draft={draft} onChange={onChange} />}
        {tab === 'settings' && (
          <div className="max-w-sm space-y-2 text-[13px]">
            <label htmlFor="timeout" className="mb-1 block text-xs text-pm-mute">Request timeout (ms)</label>
            <input
              id="timeout"
              type="number"
              className="pm-input w-full font-mono"
              value={String(draft.timeoutMs)}
              onChange={(e) => onChange({ timeoutMs: Math.max(1, Math.min(300000, Number(e.target.value) || 30000)) })}
            />
            <p className="text-xs text-pm-mute">Default 30000 ms, max 300000. Responses larger than 10 MB are rejected.</p>
          </div>
        )}
      </div>
      {curlPrefs.open && <CurlPanel draft={draft} prefs={curlPrefs} onPrefs={onCurlPrefs} onClose={() => onCurlPrefs({ ...curlPrefs, open: false })} />}
      </div>
    </section>
  );
}

function HmacPanel({ draft, onChange }: { draft: Draft; onChange: (p: Partial<Draft>) => void }) {
  const h = draft.hmac;
  const set = (patch: Partial<Draft['hmac']>) => onChange({ hmac: { ...h, ...patch } });
  const off = !h.enabled;
  return (
    <div className="max-w-2xl space-y-4 text-[13px]" data-testid="hmac-panel">
      <label className="flex cursor-pointer items-start gap-2.5">
        <input type="checkbox" className="mt-0.5 h-4 w-4 accent-pm-orange" data-testid="hmac-enabled" checked={h.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        <span>
          <span className="block font-medium">Sign this request with HMAC-SHA256</span>
          <span className="block text-xs text-pm-mute">
            Every send adds the headers <span className="font-mono">x-client-id</span>, <span className="font-mono">x-timestamp</span> and <span className="font-mono">x-signature</span>. Headers with the same names are replaced.
          </span>
        </span>
      </label>
      <fieldset disabled={off} className={`space-y-4 ${off ? 'opacity-50' : ''}`}>
        <div>
          <label htmlFor="hmac-client-id" className="mb-1 block text-xs text-pm-mute">Client ID</label>
          <VarInput id="hmac-client-id" aria-label="HMAC Client ID" data-testid="hmac-client-id" box={FIELD_BOX} bordered inputClassName={FIELD_INPUT} value={h.clientId} onChange={(v) => set({ clientId: v })} placeholder="e.g. test-client or {{client_id}}" />
        </div>
        <Field id="hmac-secret" label="Client Secret (plain text)" secret value={h.secret} onChange={(v) => set({ secret: v })} />
        <div className="space-y-2">
          <div className="text-xs text-pm-mute">Timestamp (UTC, ISO-8601)</div>
          <label className="flex cursor-pointer items-center gap-2">
            <input type="checkbox" className="h-4 w-4 accent-pm-orange" data-testid="hmac-auto-timestamp" checked={h.autoTimestamp} onChange={(e) => set({ autoTimestamp: e.target.checked })} />
            <span>Auto: use the current time on every request</span>
          </label>
          <div className="flex items-center gap-2">
            <input
              aria-label="HMAC timestamp"
              data-testid="hmac-timestamp"
              className="pm-input min-w-0 flex-1 font-mono"
              disabled={h.autoTimestamp}
              placeholder={h.autoTimestamp ? 'Set automatically when sending' : 'YYYY-MM-DDTHH:mm:ss.SSSZ'}
              value={h.autoTimestamp ? '' : h.timestamp}
              onChange={(e) => set({ timestamp: e.target.value })}
              spellCheck={false}
            />
            <button type="button" className={`${btnGhost} whitespace-nowrap`} disabled={h.autoTimestamp} data-testid="hmac-now" onClick={() => set({ timestamp: new Date().toISOString() })}>
              Set now
            </button>
          </div>
          <p className="text-[11px] text-pm-mute">Manual: the text above is sent and signed as typed, on every request.</p>
        </div>
        <label className="flex cursor-pointer items-start gap-2.5">
          <input type="checkbox" className="mt-0.5 h-4 w-4 accent-pm-orange" data-testid="hmac-minify" checked={h.minifyJson} onChange={(e) => set({ minifyJson: e.target.checked })} />
          <span>
            <span className="block">Minify a JSON raw body before signing</span>
            <span className="block text-[11px] text-pm-mute">The minified text is what is sent, so the signature always matches the body.</span>
          </span>
        </label>
      </fieldset>
      <div className="rounded-[10px] border border-outline-variant bg-surface-container p-3 text-xs text-pm-mute">
        <p className="mb-1 font-medium text-pm-text">How the signature is made</p>
        <pre className="whitespace-pre-wrap font-mono text-[11.5px]">{`x-signature = hex( HMAC-SHA256( secret,\n  METHOD \\n path+query \\n timestamp \\n body ) )`}</pre>
        <p className="mt-1">The path is taken from the final URL (query string included), the body is the text actually sent (line breaks normalized to LF; empty for GET). Variables such as <span className="font-mono">{'{{secret}}'}</span> work in all three fields. The cURL preview does not include these headers because the signature is made at send time.</p>
      </div>
    </div>
  );
}
function Field({ id, label, value, onChange, secret }: { id: string; label: string; value: string; onChange: (v: string) => void; secret?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center">
        <label htmlFor={id} className="block text-xs text-pm-mute">{label}</label>
        {secret && (
          <button type="button" className="ml-auto text-[11px] text-pm-mute hover:text-on-surface" onClick={() => setShow((s) => !s)} aria-pressed={show}>
            {show ? 'Hide' : 'Show'}
          </button>
        )}
      </div>
      {secret && !show ? (
        // Masked password: plain field (variable highlighting would reveal the text).
        <input id={id} type="password" className={`w-full ${FIELD_BOX} ${FIELD_INPUT} text-pm-text outline-none`} value={value} onChange={(e) => onChange(e.target.value)} autoComplete="off" />
      ) : (
        <VarInput id={id} box={FIELD_BOX} bordered inputClassName={FIELD_INPUT} value={value} onChange={onChange} />
      )}
    </div>
  );
}

function BodyEditor({ draft, onChange }: { draft: Draft; onChange: (p: Partial<Draft>) => void }) {
  const b = draft.body;
  const set = (patch: Partial<Draft['body']>) => onChange({ body: { ...b, ...patch } });
  const modes: { id: BodyMode; label: string }[] = [
    { id: 'none', label: 'none' },
    { id: 'formdata', label: 'form-data' },
    { id: 'urlencoded', label: 'x-www-form-urlencoded' },
    { id: 'raw', label: 'raw' },
  ];
  const beautify = () => {
    try {
      set({ raw: JSON.stringify(JSON.parse(b.raw), null, 2) });
    } catch {
      /* not JSON (or contains unquoted {{vars}}): leave as is */
    }
  };
  return (
    <div className="space-y-3 text-[13px]">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2" role="radiogroup" aria-label="Body type">
        {modes.map((m) => (
          <label key={m.id} className="flex cursor-pointer items-center gap-1.5">
            <input type="radio" name="body-mode" className="accent-pm-orange" checked={b.mode === m.id} onChange={() => set({ mode: m.id })} />
            {m.label}
          </label>
        ))}
        {b.mode === 'raw' && (
          <>
            <select aria-label="Raw body type" className="pm-input" value={b.rawType} onChange={(e) => set({ rawType: e.target.value as RawType })}>
              <option value="json">JSON</option>
              <option value="text">Text</option>
              <option value="xml">XML</option>
            </select>
            {b.rawType === 'json' && (
              <button className={`${btnGhost} !py-0.5 text-xs`} onClick={beautify}>
                Beautify
              </button>
            )}
          </>
        )}
      </div>
      {['GET', 'HEAD'].includes(draft.method) && b.mode !== 'none' && (
        <p className="text-xs text-warning">{draft.method} requests are sent without a body.</p>
      )}
      {draft.keepBody !== undefined && b.mode === 'none' && (
        <p className="text-xs text-warning">This request has a body type molebila cannot edit. It is preserved when you save and not sent.</p>
      )}
      {b.mode === 'none' && <p className="text-pm-mute">This request does not have a body.</p>}
      {b.mode === 'raw' && (
        <VarInput
          multiline
          rows={10}
          aria-label="Raw body"
          data-testid="raw-body"
          box="p-2 font-mono text-[12.5px] leading-[19px]"
          bordered
          inputClassName="min-h-[12rem] rounded border border-pm-border bg-pm-bg focus:border-pm-orange"
          value={b.raw}
          onChange={(v) => set({ raw: v })}
          placeholder={b.rawType === 'json' ? '{\n  "hello": "{{name}}"\n}' : ''}
        />
      )}
      {b.mode === 'urlencoded' && <KvTable label="Form field" vars varKeys rows={b.urlencoded} onChange={(rows) => set({ urlencoded: rows })} />}
      {b.mode === 'formdata' && <KvTable label="Form-data field" vars varKeys typed rows={b.formdata} onChange={(rows) => set({ formdata: rows })} />}
    </div>
  );
}
