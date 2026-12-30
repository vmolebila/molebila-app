import { useMemo } from 'react';
import { draftCurl, type CurlPrefs } from '../lib/curl';
import type { Draft } from '../lib/types';
import { useVars } from '../lib/varContext';
import { CopyButton } from './ui';

interface Props {
  draft: Draft;
  prefs: CurlPrefs;
  onPrefs: (p: CurlPrefs) => void;
  onClose: () => void;
}

/** Live, read-only cURL for the current request (same normalized request the proxy sends). */
export default function CurlPanel({ draft, prefs, onPrefs, onClose }: Props) {
  const vars = useVars();
  const result = useMemo(() => draftCurl(draft, vars, prefs), [draft, vars, prefs]);
  const set = (patch: Partial<CurlPrefs>) => onPrefs({ ...prefs, ...patch });

  return (
    <section aria-label="cURL" data-testid="curl-panel" className="flex min-w-0 flex-col border-t border-pm-border bg-surface-low lg:w-[44%] lg:shrink-0 lg:border-l lg:border-t-0">
      <div className="flex flex-wrap items-center gap-2 border-b border-pm-border px-3 py-2 text-[12px]">
        <h3 className="mr-auto font-mono text-[12px] font-semibold text-on-surface">&lt;/&gt; cURL</h3>
        <CopyButton text={result.command} label="Copy" primary testId="curl-copy" />
        <button aria-label="Close cURL panel" onClick={onClose} className="rounded px-1.5 text-pm-mute hover:bg-surface-high hover:text-on-surface">
          ×
        </button>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-pm-border px-3 py-2 text-[12px]">
        <label className="flex items-center gap-1.5">
          <span className="text-pm-mute">Shell</span>
          <select aria-label="cURL shell" data-testid="curl-shell" className="pm-input !py-0.5 text-[12px]" value={prefs.shell} onChange={(e) => set({ shell: e.target.value as CurlPrefs['shell'] })}>
            <option value="bash">bash/zsh</option>
            <option value="cmd">Windows CMD</option>
            <option value="powershell">PowerShell</option>
          </select>
        </label>
        <label className="flex items-center gap-1.5">
          <span className="text-pm-mute">Variables</span>
          <select aria-label="cURL variables" data-testid="curl-vars" className="pm-input !py-0.5 text-[12px]" value={prefs.vars} onChange={(e) => set({ vars: e.target.value as CurlPrefs['vars'] })}>
            <option value="resolved">Resolved (active environment)</option>
            <option value="raw">Raw {'{{variables}}'}</option>
          </select>
        </label>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" data-testid="curl-mask" className="accent-pm-orange" checked={prefs.mask} onChange={(e) => set({ mask: e.target.checked })} />
          Mask secrets
        </label>
        <label className="flex cursor-pointer items-center gap-1.5">
          <input type="checkbox" data-testid="curl-multiline" className="accent-pm-orange" checked={prefs.multiline} onChange={(e) => set({ multiline: e.target.checked })} />
          Multi-line
        </label>
      </div>
      {prefs.mask && result.masked && (
        <p className="px-3 pt-2 text-[11px] text-warning" data-testid="curl-masked-hint">
          Secrets are shown as &lt;REDACTED&gt;, so this command will not run as-is. Untick “Mask secrets” for a runnable command.
        </p>
      )}
      {!prefs.mask && (
        <p className="px-3 pt-2 text-[11px] text-error" data-testid="curl-unmasked-warning">
          This command contains real credentials and secret values. Be careful where you paste or share it.
        </p>
      )}
      {prefs.shell === 'powershell' && <p className="px-3 pt-1 text-[11px] text-pm-mute">Uses curl.exe because “curl” is an alias of Invoke-WebRequest in Windows PowerShell.</p>}
      <pre
        tabIndex={0}
        aria-label="cURL command"
        data-testid="curl-command"
        className="pm-scroll m-3 max-h-80 min-h-[6rem] overflow-auto whitespace-pre-wrap break-all rounded border border-pm-border bg-pm-bg p-3 font-mono text-[12px] leading-relaxed text-pm-text focus:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange"
      >
        {result.command}
      </pre>
    </section>
  );
}
