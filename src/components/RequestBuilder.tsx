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

type SubTab = 'params' | 'auth' | 'headers' | 'body' | 'cors' | 'settings';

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
const FIELD_INPUT = 'rounded border border-pm-border bg-pm-bg focus:border-pm-orange';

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
  ];

  return (
    <section aria-label="Request builder" className="flex flex-col">
      <div className="flex flex-wrap items-stretch gap-2 p-3">
        <div className="flex min-w-0 flex-1 basis-72 items-stretch rounded border border-pm-border bg-pm-bg focus-within:border-pm-orange">
          <select
            aria-label="HTTP method"
            value={draft.method}
            onChange={(e) => onChange({ method: e.target.value as Method })}
            className="rounded-l bg-pm-panel px-2 font-mono text-[13px] font-bold outline-none"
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
          className="rounded bg-[#FF6C37] px-6 text-sm font-semibold text-white transition hover:bg-[#ff7f52] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:opacity-60"
        >
          {draft.sending ? 'Sending…' : 'Send'}
        </button>
        <button onClick={onSave} data-testid="save-btn" className={`${btnGhost} px-4`}>
          Save
        </button>
      </div>
      {missing.length > 0 && (
        <p className="px-3 pb-2 text-xs text-[#ff8080]" data-testid="unresolved-vars">
          Unresolved variable{missing.length > 1 ? 's' : ''}: {missing.map((m) => `{{${m}}}`).join(', ')}. Define {missing.length > 1 ? 'them' : 'it'} in the active environment, the collection's Variables, or Globals. You can still send.
        </p>
      )}

      <div className="flex gap-1 overflow-x-auto border-b border-pm-border px-3" role="tablist" aria-label="Request sections">
        {tabs.map((t) => (
          <button
            key={t.id}
            role="tab"
            aria-selected={tab === t.id}
            onClick={() => setTab(t.id)}
            className={`whitespace-nowrap border-b-2 px-2.5 py-1.5 text-[13px] ${tab === t.id ? 'border-pm-orange text-white' : 'border-transparent text-pm-mute hover:text-white'}`}
          >
            {t.label}
            {t.badge !== undefined && <span className="ml-1 text-[10px] text-[#0CBB52]">{t.badge}</span>}
          </button>
        ))}
        <button
          type="button"
          data-testid="curl-toggle"
          aria-pressed={curlPrefs.open}
          aria-label="Show cURL"
          title="Show this request as cURL"
          onClick={() => onCurlPrefs({ ...curlPrefs, open: !curlPrefs.open })}
          className={`ml-auto shrink-0 whitespace-nowrap rounded px-2 py-1 font-mono text-[12px] ${curlPrefs.open ? 'bg-white/10 text-white' : 'text-pm-mute hover:text-white'}`}
        >
          &lt;/&gt; cURL
        </button>
      </div>

      <div className="flex min-w-0 flex-col lg:flex-row">
      <div className="min-w-0 flex-1 p-3" role="tabpanel">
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
              <p className="text-xs text-[#ffc933]">This request uses an auth type molebila cannot edit. It is preserved when you save and ignored when sending.</p>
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

function Field({ id, label, value, onChange, secret }: { id: string; label: string; value: string; onChange: (v: string) => void; secret?: boolean }) {
  const [show, setShow] = useState(false);
  return (
    <div>
      <div className="mb-1 flex items-center">
        <label htmlFor={id} className="block text-xs text-pm-mute">{label}</label>
        {secret && (
          <button type="button" className="ml-auto text-[11px] text-pm-mute hover:text-white" onClick={() => setShow((s) => !s)} aria-pressed={show}>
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
            <input type="radio" name="body-mode" className="accent-[#FF6C37]" checked={b.mode === m.id} onChange={() => set({ mode: m.id })} />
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
        <p className="text-xs text-[#ffc933]">{draft.method} requests are sent without a body.</p>
      )}
      {draft.keepBody !== undefined && b.mode === 'none' && (
        <p className="text-xs text-[#ffc933]">This request has a body type molebila cannot edit. It is preserved when you save and not sent.</p>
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
      {b.mode === 'formdata' && <KvTable label="Form-data field" vars varKeys rows={b.formdata} onChange={(rows) => set({ formdata: rows })} />}
    </div>
  );
}
