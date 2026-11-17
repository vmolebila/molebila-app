import type { CorsOk, CorsSide, Draft } from '../lib/types';
import { corsActualCurl, corsPreflightCurl, type CurlPrefs } from '../lib/curl';
import { useVars } from '../lib/varContext';
import { CopyButton, btnPrimary } from './ui';

const BADGE = { PASS: 'bg-[#0CBB52]/20 text-[#3ddc84]', WARN: 'bg-[#FFB400]/20 text-[#ffc933]', FAIL: 'bg-[#F93E3E]/20 text-[#ff7b7b]' } as const;
const OVERALL = {
  enabled: 'border-[#0CBB52] bg-[#0CBB52]/10 text-[#3ddc84]',
  partial: 'border-[#FFB400] bg-[#FFB400]/10 text-[#ffc933]',
  disabled: 'border-[#F93E3E] bg-[#F93E3E]/10 text-[#ff7b7b]',
} as const;

function Side({ title, s }: { title: string; s: CorsSide }) {
  return (
    <details className="rounded border border-pm-border bg-pm-bg">
      <summary className="cursor-pointer px-3 py-2 text-[13px]">
        {title}: <b>{s.status} {s.statusText}</b> <span className="text-pm-mute">({s.timeMs} ms)</span>
      </summary>
      <table className="w-full border-collapse text-[12px]">
        <tbody>
          {Object.entries(s.cors).map(([k, v]) => (
            <tr key={k}>
              <td className="border border-pm-border p-1.5 font-mono text-pm-mute">{k}</td>
              <td className="break-all border border-pm-border p-1.5 font-mono">{v ?? '—'}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

export default function CorsPanel({ draft, onOrigin, onRun, curlPrefs }: { draft: Draft; onOrigin: (v: string) => void; onRun: () => void; curlPrefs: CurlPrefs }) {
  const vars = useVars();
  const origin = draft.corsOrigin.trim() || window.location.origin;
  const r = draft.cors;
  const ok = r && r.ok ? (r as CorsOk) : null;
  const unsafe = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(draft.method);
  return (
    <div className="space-y-3 text-[13px]" data-testid="cors-panel">
      <p className="text-pm-mute">
        Checks whether the target API allows cross-origin browser requests. Uses the current URL, method, headers and auth.
        {unsafe ? (
          <b className="text-[#ffc933]"> {draft.method} requests are never sent for real: only the preflight (OPTIONS) is checked to avoid side effects.</b>
        ) : (
          ' For GET/HEAD/OPTIONS the real request is sent too (with the Origin header).'
        )}
      </p>
      <div className="flex flex-wrap items-end gap-2">
        <div className="min-w-[16rem] flex-1">
          <label htmlFor="cors-origin" className="mb-1 block text-xs text-pm-mute">
            Origin (default: this app)
          </label>
          <input id="cors-origin" className="pm-input w-full font-mono" value={draft.corsOrigin} onChange={(e) => onOrigin(e.target.value)} spellCheck={false} />
        </div>
        <button className={btnPrimary} onClick={onRun} disabled={draft.corsSending} data-testid="cors-run">
          {draft.corsSending ? 'Checking…' : 'Run CORS check'}
        </button>
      </div>
      <div className="flex flex-wrap gap-2">
        <CopyButton testId="cors-copy-preflight" label="Copy preflight as cURL" text={() => corsPreflightCurl(draft, vars, origin, curlPrefs)} />
        {(draft.method === 'GET' || draft.method === 'HEAD') && (
          <CopyButton testId="cors-copy-actual" label="Copy actual request as cURL" text={() => corsActualCurl(draft, vars, origin, curlPrefs)} />
        )}
      </div>

      {r && !r.ok && (
        <div role="alert" data-testid="cors-error" className="rounded border border-[#F93E3E]/50 bg-[#F93E3E]/10 p-3">
          <div className="font-mono text-xs text-[#ff8080]">{r.error.code}</div>
          {r.error.message}
        </div>
      )}

      {ok && (
        <div className="space-y-3" data-testid="cors-result">
          <div className={`rounded border-l-4 p-3 ${OVERALL[ok.overall]}`} data-testid="cors-overall" data-overall={ok.overall}>
            <div className="text-base font-semibold">{ok.summary}</div>
            <p className="mt-1 text-pm-text">{ok.explanation}</p>
          </div>
          {ok.actualSkipped && <p className="rounded bg-white/5 p-2 text-pm-mute" data-testid="cors-skipped">{ok.actualSkipped}</p>}
          {ok.actualError && <p className="rounded bg-white/5 p-2 text-[#ffc933]">The real request failed: {ok.actualError}</p>}
          <table className="w-full border-collapse" aria-label="CORS checks">
            <thead>
              <tr className="text-left text-xs text-pm-mute">
                <th className="w-16 border border-pm-border p-1.5 font-normal">Result</th>
                <th className="border border-pm-border p-1.5 font-normal">Check</th>
                <th className="border border-pm-border p-1.5 font-normal">Explanation</th>
              </tr>
            </thead>
            <tbody>
              {ok.checks.map((c) => (
                <tr key={c.id} data-testid={`cors-check-${c.id}`} data-status={c.status}>
                  <td className="border border-pm-border p-1.5">
                    <span className={`rounded px-1.5 py-0.5 font-mono text-[11px] font-bold ${BADGE[c.status]}`}>{c.status}</span>
                  </td>
                  <td className="border border-pm-border p-1.5">{c.title}</td>
                  <td className="border border-pm-border p-1.5 text-pm-mute">{c.detail}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="grid gap-2 md:grid-cols-2">
            <Side title="Preflight OPTIONS" s={ok.preflight} />
            {ok.actual && <Side title={`Actual ${ok.method}`} s={ok.actual} />}
          </div>
          <p className="text-xs text-pm-mute" data-testid="cors-note">
            Note: {ok.note}
          </p>
        </div>
      )}
    </div>
  );
}
