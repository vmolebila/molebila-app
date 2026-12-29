/**
 * Pure cURL command builder. Input is the SAME normalized OutgoingRequest the proxy sends
 * (shared/outgoing.ts), so the command matches what molebila actually sends.
 */
import type { OutgoingRequest } from './outgoing.js';

export type Shell = 'bash' | 'cmd' | 'powershell';
export const REDACTED = '<REDACTED>';

export interface CurlOptions {
  shell?: Shell;
  multiline?: boolean;
  /** Extra flags placed right after the binary, e.g. ['-i']. */
  flags?: string[];
  /** Add --location (follow redirects). Default true. */
  location?: boolean;
  mask?: {
    /** Literal values (e.g. resolved secret variables) replaced with <REDACTED> everywhere. */
    secrets?: string[];
    /** Mask bearer token, Basic password and API key value (unless they are raw {{variable}} refs). */
    credentials?: boolean;
  };
}

// ---------- quoting ----------

export function quoteBash(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function quotePowerShell(s: string): string {
  // Single-quoted PowerShell strings are literal; quote characters (incl. typographic ones) are doubled.
  return `'${s.replace(/['\u2018\u2019\u201A\u201B]/g, (c) => c + c)}'`;
}

/**
 * cmd.exe + MSVCRT argument quoting (same technique as Chrome's "Copy as cURL (cmd)"):
 * escape for the CRT first (\" and backslashes before quotes), then caret-escape everything
 * cmd.exe could interpret, using ^" as the delimiter so cmd never enters quoted mode.
 */
export function quoteCmd(s: string): string {
  const crt = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1');
  const caret = crt
    .replace(/[^a-zA-Z0-9\s_\-:=+~'/.,?;()*`\\]/g, '^$&')
    .replace(/%(?=[a-zA-Z0-9_])/g, '%^')
    .replace(/\r?\n/g, '^\n\n');
  return `^"${caret}^"`;
}

export function quote(shell: Shell, s: string): string {
  return shell === 'cmd' ? quoteCmd(s) : shell === 'powershell' ? quotePowerShell(s) : quoteBash(s);
}

const CONTINUATION: Record<Shell, string> = { bash: ' \\\n  ', cmd: ' ^\n  ', powershell: ' `\n  ' };
const BINARY: Record<Shell, string> = { bash: 'curl', cmd: 'curl', powershell: 'curl.exe' };

// ---------- masking ----------

const isVarRef = (s: string) => s.includes('{{');

function makeMasker(o: OutgoingRequest, opts: CurlOptions['mask']) {
  const secrets = [...new Set((opts?.secrets ?? []).filter((s) => typeof s === 'string' && s.length > 0))].sort((a, b) => b.length - a.length);
  const forms = secrets.flatMap((s) => [s, encodeURIComponent(s)]).filter((v, i, a) => a.indexOf(v) === i);
  const scrub = (text: string): string => {
    let out = text;
    for (const f of forms) out = out.split(f).join(REDACTED);
    return out;
  };
  const cred = (v: string | undefined): boolean => !!opts?.credentials && !!v && !isVarRef(v);
  return { scrub, cred, any: forms.length > 0 || !!opts?.credentials };
}

// ---------- builder ----------

export interface CurlResult {
  command: string;
  /** True when anything was replaced with <REDACTED> (the command will not run as-is). */
  masked: boolean;
}

export function buildCurlDetailed(o: OutgoingRequest, options: CurlOptions = {}): CurlResult {
  const shell = options.shell ?? 'bash';
  const q = (s: string) => quote(shell, s);
  const m = makeMasker(o, options.mask);
  let masked = false;
  const track = (before: string, after: string) => {
    if (before !== after) masked = true;
    return after;
  };

  // URL (API key in query is already part of it)
  let url = o.url;
  if (o.auth.type === 'apikey' && o.auth.in === 'query' && o.auth.applied && m.cred(o.auth.value)) {
    const pair = `${encodeURIComponent(o.auth.key ?? '')}=${encodeURIComponent(o.auth.value ?? '')}`;
    const idx = url.lastIndexOf(pair);
    if (idx >= 0) url = url.slice(0, idx) + `${encodeURIComponent(o.auth.key ?? '')}=${REDACTED}` + url.slice(idx + pair.length);
  }
  url = track(o.url, m.scrub(url));

  const first: string[] = [BINARY[shell], ...(options.flags ?? [])];
  if (options.location !== false) first.push('--location');
  if (/[[\]{}]/.test(url)) first.push('--globoff'); // curl would treat [] {} as URL globbing
  if (o.method === 'HEAD') first.push('--head');
  else if (o.method !== 'GET') first.push('--request', o.method);
  first.push(q(url));

  const rest: string[] = [];
  let basicUser: string | null = null;
  for (const h of o.headers) {
    if (h.source === 'auth' && o.auth.type === 'basic') {
      const pass = m.cred(o.auth.password) ? REDACTED : o.auth.password ?? '';
      if (pass !== (o.auth.password ?? '')) masked = true;
      basicUser = m.scrub(`${o.auth.username ?? ''}:${pass}`);
      if (basicUser !== `${o.auth.username ?? ''}:${pass}`) masked = true;
      continue;
    }
    // curl sets these itself for --data-urlencode / --form
    if (h.source === 'content-type' && (o.body.mode === 'urlencoded' || o.body.mode === 'formdata')) continue;
    let value = h.value;
    if (h.source === 'auth' && o.auth.type === 'bearer' && m.cred(o.auth.token)) value = `Bearer ${REDACTED}`;
    else if (h.source === 'auth' && o.auth.type === 'apikey' && m.cred(o.auth.value)) value = REDACTED;
    if (value !== h.value) masked = true;
    value = track(value, m.scrub(value));
    rest.push(`--header ${q(`${h.key}: ${value}`)}`);
  }
  if (basicUser !== null) rest.push(`--user ${q(basicUser)}`);

  const b = o.body;
  if (b.mode === 'raw') rest.push(`--data-raw ${q(track(b.text, m.scrub(b.text)))}`);
  else if (b.mode === 'urlencoded') {
    // curl URL-encodes only the part after "=", so the name is pre-encoded like the proxy does.
    for (const f of b.fields) rest.push(`--data-urlencode ${q(`${encodeURIComponent(f.key)}=${track(f.value, m.scrub(f.value))}`)}`);
  } else if (b.mode === 'formdata') {
    for (const f of b.fields) {
      if (f.file) {
        const name = f.file.name.replace(/[\\"]/g, '\\$&');
        rest.push(`--form ${q(`${f.key}=@"${name}";type=${f.file.mime}`)}`);
        continue;
      }
      const v = track(f.value, m.scrub(f.value));
      // Quoted form value: curl never treats it as @file / <file and ignores ;type= inside quotes.
      rest.push(`--form ${q(`${f.key}="${v.replace(/[\\"]/g, '\\$&')}"${f.contentType ? `;type=${f.contentType}` : ''}`)}`);
    }
  }

  const sep = options.multiline === false ? ' ' : CONTINUATION[shell];
  const command = [first.join(' '), ...rest].join(sep);
  return { command, masked };
}

export function buildCurl(o: OutgoingRequest, options: CurlOptions = {}): string {
  return buildCurlDetailed(o, options).command;
}
