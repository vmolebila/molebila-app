/**
 * Pure cURL command parser (the inverse of shared/curl.ts). Text in, plain data out:
 * nothing is executed, no file is read and no network call is made.
 * Supports bash, Windows cmd (incl. Chrome "Copy as cURL (cmd)") and PowerShell quoting.
 */

export class CurlParseError extends Error {}

export type CurlShell = 'bash' | 'cmd' | 'powershell';

export interface ParsedKV {
  key: string;
  value: string;
  enabled: boolean;
}

export interface ParsedCurl {
  method: string;
  url: string;
  headers: ParsedKV[];
  body: {
    mode: 'none' | 'raw' | 'urlencoded' | 'formdata';
    rawType: 'json' | 'text' | 'xml';
    raw: string;
    urlencoded: ParsedKV[];
    formdata: ParsedKV[];
  };
  auth: { type: 'none' | 'basic' | 'bearer'; username: string; password: string; token: string };
  /** From -m / --max-time. */
  timeoutMs?: number;
  /** Things that could not be imported as-is (file uploads, unsupported method, ...). */
  warnings: string[];
}

/** True when the pasted text is meant to be a curl command (`curl ...` / `curl.exe ...`). */
export function isCurlCommand(text: string): boolean {
  return /^curl(\.exe)?(\s|$)/i.test(text.trim());
}

// ---------- tokenizers ----------

export function detectShell(text: string): CurlShell {
  // Continuations always follow a blank; Chrome's cmd format quotes with ^"
  if (/[ \t]\^\r?\n/.test(text) || /\s\^"/.test(text)) return 'cmd';
  if (/[ \t]`\r?\n/.test(text) || /^curl\.exe(\s|$)/i.test(text.trim())) return 'powershell';
  return 'bash';
}

const WS = /[ \t\r\n\f\v]/;
const unterminated = () => new CurlParseError('Unterminated quote in the command.');

function ansiC(s: string, i: number): { text: string; next: number } {
  // s[i] is the first char after $'
  let out = '';
  const n = s.length;
  while (i < n) {
    const c = s[i];
    if (c === "'") return { text: out, next: i + 1 };
    if (c !== '\\' || i + 1 >= n) {
      out += c;
      i++;
      continue;
    }
    const e = s[i + 1];
    i += 2;
    const simple: Record<string, string> = { n: '\n', t: '\t', r: '\r', a: '\x07', b: '\b', e: '\x1b', E: '\x1b', f: '\f', v: '\v', '\\': '\\', "'": "'", '"': '"', '?': '?' };
    if (e in simple) out += simple[e];
    else if (e === 'x' || e === 'u' || e === 'U') {
      const max = e === 'x' ? 2 : e === 'u' ? 4 : 8;
      let hex = '';
      while (hex.length < max && i < n && /[0-9a-fA-F]/.test(s[i])) hex += s[i++];
      if (!hex) out += `\\${e}`;
      else {
        const cp = parseInt(hex, 16);
        out += cp <= 0x10ffff ? String.fromCodePoint(cp) : '';
      }
    } else if (/[0-7]/.test(e)) {
      let oct = e;
      while (oct.length < 3 && i < n && /[0-7]/.test(s[i])) oct += s[i++];
      out += String.fromCharCode(parseInt(oct, 8) & 0xff);
    } else if (e === 'c' && i < n) {
      out += String.fromCharCode(s[i++].charCodeAt(0) & 0x1f);
    } else out += `\\${e}`;
  }
  throw unterminated();
}

function tokenizeBash(s: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let has = false;
  const push = () => {
    if (has) tokens.push(cur);
    cur = '';
    has = false;
  };
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (WS.test(c)) {
      push();
      i++;
      continue;
    }
    if (!has) {
      // a new word: shell operators end the curl command (`curl ... | jq`), `#` starts a comment
      if (c === '|' || c === ';' || c === '>' || (c === '&' && s[i + 1] === '&')) break;
      if (c === '#') {
        while (i < n && s[i] !== '\n') i++;
        continue;
      }
    }
    if (c === '\\') {
      // line continuation (tolerates trailing blanks after the backslash)
      let j = i + 1;
      while (j < n && (s[j] === ' ' || s[j] === '\t')) j++;
      if (s[j] === '\n' || (s[j] === '\r' && s[j + 1] === '\n')) {
        i = s[j] === '\r' ? j + 2 : j + 1;
        continue;
      }
      if (i + 1 < n) {
        cur += s[i + 1];
        has = true;
      }
      i += 2;
      continue;
    }
    if (c === "'") {
      const end = s.indexOf("'", i + 1);
      if (end < 0) throw unterminated();
      cur += s.slice(i + 1, end);
      has = true;
      i = end + 1;
      continue;
    }
    if (c === '$' && s[i + 1] === "'") {
      const r = ansiC(s, i + 2);
      cur += r.text;
      has = true;
      i = r.next;
      continue;
    }
    if (c === '"' || (c === '$' && s[i + 1] === '"')) {
      i += c === '$' ? 2 : 1;
      let closed = false;
      while (i < n) {
        const d = s[i];
        if (d === '"') {
          closed = true;
          i++;
          break;
        }
        if (d === '\\' && i + 1 < n) {
          const e = s[i + 1];
          if (e === '\n') i += 2;
          else if (e === '$' || e === '`' || e === '"' || e === '\\') {
            cur += e;
            i += 2;
          } else {
            cur += d;
            i++;
          }
          continue;
        }
        cur += d;
        i++;
      }
      if (!closed) throw unterminated();
      has = true;
      continue;
    }
    cur += c;
    has = true;
    i++;
  }
  push();
  return tokens;
}

/** cmd.exe pass: carets escape the next char (outside cmd quotes); `^` + newline continues the line. */
function cmdUnescape(s: string): string {
  let out = '';
  let inQ = false;
  const n = s.length;
  for (let i = 0; i < n; i++) {
    const c = s[i];
    if (c === '"') {
      inQ = !inQ;
      out += c;
    } else if (c === '^' && !inQ) {
      if (i + 1 >= n) break;
      let j = i + 1;
      if (s[j] === '\r' && s[j + 1] === '\n') j++;
      if (s[j] === '\n') {
        // continuation: the first char of the next line is taken literally
        j++;
        if (s[j] === '\r' && s[j + 1] === '\n') j++;
        if (j < n) out += s[j];
        i = j;
      } else {
        // `^"` is an escaped quote for cmd (it does not toggle cmd's quote mode) but still a quote for the CRT
        out += s[j];
        i = j;
      }
    } else out += c;
  }
  return out;
}

/** MSVCRT argv rules: `"` toggles, `""` inside quotes is a quote, 2n(+1) backslashes before a quote. */
function crtSplit(s: string): string[] {
  const args: string[] = [];
  let cur = '';
  let has = false;
  let inQ = false;
  const n = s.length;
  let i = 0;
  while (i < n) {
    const c = s[i];
    if (c === '\\') {
      let k = 0;
      while (s[i + k] === '\\') k++;
      if (s[i + k] === '"') {
        cur += '\\'.repeat(k >> 1);
        if (k % 2 === 1) {
          cur += '"';
          i += k + 1;
        } else i += k;
      } else {
        cur += '\\'.repeat(k);
        i += k;
      }
      has = true;
      continue;
    }
    if (c === '"') {
      if (inQ && s[i + 1] === '"') {
        cur += '"';
        i += 2;
        continue;
      }
      inQ = !inQ;
      has = true;
      i++;
      continue;
    }
    if (!inQ && WS.test(c)) {
      if (has) args.push(cur);
      cur = '';
      has = false;
      i++;
      continue;
    }
    cur += c;
    has = true;
    i++;
  }
  if (inQ) throw unterminated();
  if (has) args.push(cur);
  return args;
}

const PS_SQ = /['\u2018\u2019\u201A\u201B]/;

function tokenizePowerShell(s: string): string[] {
  const tokens: string[] = [];
  let cur = '';
  let has = false;
  const n = s.length;
  let i = 0;
  const esc: Record<string, string> = { n: '\n', t: '\t', r: '\r', '0': '\0', a: '\x07', b: '\b', f: '\f', v: '\v', e: '\x1b' };
  while (i < n) {
    const c = s[i];
    if (WS.test(c)) {
      if (has) tokens.push(cur);
      cur = '';
      has = false;
      i++;
      continue;
    }
    if (c === '`') {
      let j = i + 1;
      if (s[j] === '\r' && s[j + 1] === '\n') j++;
      if (s[j] === '\n') {
        i = j + 1;
        continue;
      }
      if (i + 1 < n) {
        cur += s[i + 1];
        has = true;
      }
      i += 2;
      continue;
    }
    if (PS_SQ.test(c)) {
      i++;
      let closed = false;
      while (i < n) {
        if (PS_SQ.test(s[i])) {
          if (i + 1 < n && PS_SQ.test(s[i + 1])) {
            cur += s[i];
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        cur += s[i++];
      }
      if (!closed) throw unterminated();
      has = true;
      continue;
    }
    if (c === '"') {
      i++;
      let closed = false;
      while (i < n) {
        const d = s[i];
        if (d === '`' && i + 1 < n) {
          cur += esc[s[i + 1]] ?? s[i + 1];
          i += 2;
          continue;
        }
        if (d === '"') {
          if (s[i + 1] === '"') {
            cur += '"';
            i += 2;
            continue;
          }
          closed = true;
          i++;
          break;
        }
        cur += d;
        i++;
      }
      if (!closed) throw unterminated();
      has = true;
      continue;
    }
    cur += c;
    has = true;
    i++;
  }
  if (has) tokens.push(cur);
  return tokens;
}

/** Split a command into shell words (quotes removed, escapes applied). */
export function tokenizeCurl(text: string, shell: CurlShell = detectShell(text)): string[] {
  const t = text.trim();
  if (shell === 'cmd') return crtSplit(cmdUnescape(t));
  if (shell === 'powershell') return tokenizePowerShell(t);
  return tokenizeBash(t);
}

// ---------- option table ----------

/** Short options that take a value (curl 8). All other letters are boolean switches. */
const SHORT_WITH_VALUE = new Set('AbcCdDeEFHKmoPQrtTuUwxXyYz'.split(''));

const SHORT_ALIAS: Record<string, string> = {
  A: 'user-agent', b: 'cookie', d: 'data', e: 'referer', F: 'form', G: 'get', H: 'header', I: 'head',
  m: 'max-time', T: 'upload-file', u: 'user', X: 'request',
};

/** Long options that take a value (curl 8). Unknown long options are treated as switches. */
const LONG_WITH_VALUE = new Set(
  (
    'abstract-unix-socket alt-svc aws-sigv4 cacert capath cert cert-type ciphers config connect-timeout connect-to continue-at ' +
    'cookie cookie-jar create-file-mode crlfile curves data data-ascii data-binary data-raw data-urlencode delegation ' +
    'dns-interface dns-ipv4-addr dns-ipv6-addr dns-servers doh-url dump-header ech egd-file engine etag-compare etag-save ' +
    'expect100-timeout form form-string ftp-account ftp-alternative-to-user ftp-method ftp-port ftp-ssl-ccc-mode ' +
    'happy-eyeballs-timeout-ms haproxy-clientip header hostpubmd5 hostpubsha256 hsts interface ip-tos ipfs-gateway json ' +
    'keepalive-time key key-type krb libcurl limit-rate local-port login-options mail-auth mail-from mail-rcpt max-filesize ' +
    'max-redirs max-time netrc-file noproxy oauth2-bearer output output-dir parallel-max pass pinnedpubkey preproxy proto ' +
    'proto-default proto-redir proxy proxy-cacert proxy-capath proxy-cert proxy-cert-type proxy-ciphers proxy-crlfile ' +
    'proxy-header proxy-key proxy-key-type proxy-pass proxy-pinnedpubkey proxy-service-name proxy-tls13-ciphers ' +
    'proxy-tlsauthtype proxy-tlspassword proxy-tlsuser proxy-user proxy1.0 pubkey quote random-file range rate referer ' +
    'request request-target resolve retry retry-delay retry-max-time sasl-authzid service-name socks4 socks4a socks5 ' +
    'socks5-gssapi-service socks5-hostname speed-limit speed-time stderr telnet-option tftp-blksize time-cond tls-max ' +
    'tls13-ciphers tlsauthtype tlspassword tlsuser trace trace-ascii trace-config unix-socket upload-file url url-query user ' +
    'user-agent variable vlan-priority write-out'
  ).split(' '),
);

interface Opt {
  name: string;
  value?: string;
}

/** Turn shell words into options + positionals (combined short flags, attached values). */
function readOptions(args: string[]): { opts: Opt[]; positionals: string[] } {
  const opts: Opt[] = [];
  const positionals: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--') && a.length > 2) {
      let name = a.slice(2);
      let value: string | undefined;
      const eq = name.indexOf('=');
      if (eq > 0 && LONG_WITH_VALUE.has(name.slice(0, eq))) {
        value = name.slice(eq + 1);
        name = name.slice(0, eq);
      }
      const takes = LONG_WITH_VALUE.has(name) || name.startsWith('expand-');
      if (takes && value === undefined) value = args[++i] ?? '';
      opts.push({ name: name.startsWith('expand-') ? name.slice(7) : name, value });
      continue;
    }
    if (a.startsWith('-') && a.length > 1) {
      for (let k = 1; k < a.length; k++) {
        const ch = a[k];
        if (SHORT_WITH_VALUE.has(ch)) {
          const rest = a.slice(k + 1);
          const value = rest !== '' ? rest : (args[++i] ?? '');
          opts.push({ name: SHORT_ALIAS[ch] ?? `-${ch}`, value });
          break;
        }
        opts.push({ name: SHORT_ALIAS[ch] ?? `-${ch}` });
      }
      continue;
    }
    positionals.push(a);
  }
  return { opts, positionals };
}

// ---------- helpers ----------

const VAR_RE = /(\{\{[^{}]*\}\})/;

/** encodeURIComponent that leaves {{variables}} untouched. */
export function encodeKeepVars(s: string): string {
  return s
    .split(VAR_RE)
    .map((part, i) => (i % 2 === 1 ? part : encodeURIComponent(part)))
    .join('');
}

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s.replace(/\+/g, ' '));
  } catch {
    return s;
  }
}

const looksJson = (s: string) => {
  const t = s.trim();
  return (t.startsWith('{') && t.endsWith('}')) || (t.startsWith('[') && t.endsWith(']'));
};
/** a=b&c=d (values may contain blanks, never line breaks; keys never contain blanks). */
const FORM_RE = /^[^=&\s]+=[^&\r\n]*(&[^=&\s]+=[^&\r\n]*)*$/;

const SUPPORTED_METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

function normalizeUrl(raw: string): string {
  const u = raw.trim();
  if (u.startsWith('{{')) return u;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(u)) return u;
  return `http://${u}`;
}

function validUrl(u: string): boolean {
  if (/^\{\{[^{}]+\}\}/.test(u)) return true;
  return /^https?:\/\/[^\s/?#]+/i.test(u);
}

const looksLikeUrl = (s: string) => /^(https?:\/\/|\{\{)/i.test(s) || /^[\w.-]+\.[a-z]{2,}([:/?#]|$)/i.test(s) || /^(localhost|\d{1,3}(\.\d{1,3}){3})([:/?#]|$)/i.test(s);

type DataPart = { kind: 'data'; text: string } | { kind: 'urlencode'; name: string | null; content: string } | { kind: 'json'; text: string };

/** Value of a `--data-urlencode` / `--url-query` argument, curl syntax: content | =content | name=content | @file | name@file. */
function urlencodePart(v: string, warnings: string[]): DataPart | null {
  const eq = v.indexOf('=');
  const at = v.indexOf('@');
  if (at >= 0 && (eq < 0 || at < eq)) {
    warnings.push(`Data read from file "${v.slice(at + 1)}" was not imported.`);
    return null;
  }
  if (eq < 0) return { kind: 'urlencode', name: null, content: v };
  if (eq === 0) return { kind: 'urlencode', name: null, content: v.slice(1) };
  return { kind: 'urlencode', name: v.slice(0, eq), content: v.slice(eq + 1) };
}

const encodedPart = (p: DataPart) => (p.kind === 'urlencode' ? (p.name !== null ? `${p.name}=` : '') + encodeKeepVars(p.content) : p.text);

/** A -F/--form value: name=value | name=@file[;type=..] | name=<file | name="quoted". */
function formPart(v: string, literal: boolean, warnings: string[]): ParsedKV | null {
  const eq = v.indexOf('=');
  if (eq <= 0) {
    warnings.push(`Ignored form field "${v}" (expected name=value).`);
    return null;
  }
  const key = v.slice(0, eq);
  let value = v.slice(eq + 1);
  if (literal) return { key, value, enabled: true };
  if (value.startsWith('"')) {
    // quoted value: \" and \\ escapes, attributes after the closing quote are dropped
    let out = '';
    let i = 1;
    for (; i < value.length; i++) {
      const c = value[i];
      if (c === '\\' && (value[i + 1] === '"' || value[i + 1] === '\\')) out += value[++i];
      else if (c === '"') break;
      else out += c;
    }
    return { key, value: out, enabled: true };
  }
  if (value.startsWith('@') || value.startsWith('<')) {
    const path = value.slice(1).split(/;(?=type=|filename=|headers=|encoder=)/)[0];
    warnings.push(`File field "${key}" (${path}) was added disabled: molebila cannot upload files.`);
    return { key, value: `@${path}`, enabled: false };
  }
  value = value.split(/;(?=type=|filename=|headers=|encoder=)/)[0];
  return { key, value, enabled: true };
}

function decodeBasic(b64: string): { username: string; password: string } | null {
  try {
    const bin = atob(b64.trim());
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const i = text.indexOf(':');
    return i < 0 ? null : { username: text.slice(0, i), password: text.slice(i + 1) };
  } catch {
    return null;
  }
}

// ---------- parser ----------

export function parseCurl(text: string): ParsedCurl {
  if (typeof text !== 'string' || !text.trim()) throw new CurlParseError('The command is empty.');
  if (!isCurlCommand(text)) throw new CurlParseError('The text does not start with "curl".');
  const words = tokenizeCurl(text);
  const { opts, positionals } = readOptions(words.slice(1));
  const warnings: string[] = [];

  let method: string | null = null;
  let head = false;
  let get = false;
  let upload = false;
  const urls: string[] = [];
  const headers: ParsedKV[] = [];
  const cookies: string[] = [];
  const data: DataPart[] = [];
  const query: DataPart[] = [];
  const form: ParsedKV[] = [];
  let user: string | null = null;
  let bearer: string | null = null;
  let timeoutMs: number | undefined;
  let json = false;

  for (const o of opts) {
    const v = o.value ?? '';
    switch (o.name) {
      case 'url':
        urls.push(v);
        break;
      case 'request':
        method = v;
        break;
      case 'head':
        head = true;
        break;
      case 'get':
        get = true;
        break;
      case 'header': {
        if (v.startsWith('@')) {
          warnings.push(`Headers read from file "${v.slice(1)}" were not imported.`);
          break;
        }
        const colon = v.indexOf(':');
        const semi = v.indexOf(';');
        if (colon > 0 && (semi < 0 || colon < semi)) {
          const value = v.slice(colon + 1).trim();
          if (value === '') break; // "Name:" tells curl to remove the header
          headers.push({ key: v.slice(0, colon).trim(), value, enabled: true });
        } else if (semi > 0 && v.slice(semi + 1).trim() === '') {
          headers.push({ key: v.slice(0, semi).trim(), value: '', enabled: true });
        } else if (v.trim()) warnings.push(`Ignored malformed header "${v}".`);
        break;
      }
      case 'data':
      case 'data-ascii':
      case 'data-binary':
        if (v.startsWith('@')) {
          warnings.push(`Body read from file "${v.slice(1)}" was not imported.`);
          break;
        }
        data.push({ kind: 'data', text: v });
        break;
      case 'data-raw':
        data.push({ kind: 'data', text: v });
        break;
      case 'data-urlencode': {
        const p = urlencodePart(v, warnings);
        if (p) data.push(p);
        break;
      }
      case 'url-query': {
        const p = urlencodePart(v.startsWith('+') ? `=${v.slice(1)}` : v, warnings);
        if (p) query.push(p);
        break;
      }
      case 'json':
        if (v.startsWith('@')) {
          warnings.push(`Body read from file "${v.slice(1)}" was not imported.`);
          json = true;
          break;
        }
        data.push({ kind: 'json', text: v });
        json = true;
        break;
      case 'form':
      case 'form-string': {
        const f = formPart(v, o.name === 'form-string', warnings);
        if (f) form.push(f);
        break;
      }
      case 'user':
        user = v;
        break;
      case 'oauth2-bearer':
        bearer = v;
        break;
      case 'cookie':
        if (v.includes('=')) cookies.push(v.trim().replace(/;\s*$/, ''));
        else if (v) warnings.push(`Cookie file "${v}" was not imported.`);
        break;
      case 'user-agent':
        headers.push({ key: 'User-Agent', value: v, enabled: true });
        break;
      case 'referer':
        headers.push({ key: 'Referer', value: v.replace(/;?auto$/, ''), enabled: true });
        break;
      case 'max-time': {
        const s = Number(v);
        if (Number.isFinite(s) && s > 0) timeoutMs = Math.max(1, Math.min(300000, Math.round(s * 1000)));
        break;
      }
      case 'upload-file':
        upload = true;
        warnings.push(`Upload file "${v}" was not imported.`);
        break;
      case 'digest':
      case 'ntlm':
      case 'negotiate':
      case 'anyauth':
        warnings.push(`--${o.name} authentication is not supported; credentials were imported as Basic Auth.`);
        break;
      default:
        // -L, -k, --compressed, -s, -v, -i, output options, TLS options ...: no molebila equivalent
        break;
    }
  }

  // URL: --url first, else the first URL-like positional, else the first positional
  const candidates = [...urls, ...positionals];
  const rawUrl = urls[0] ?? positionals.find(looksLikeUrl) ?? positionals[0];
  if (!rawUrl || !rawUrl.trim()) throw new CurlParseError('No URL found in the command.');
  if (candidates.filter((c) => c !== rawUrl && looksLikeUrl(c)).length) warnings.push('Only the first URL was imported.');
  let url = normalizeUrl(rawUrl);
  if (!validUrl(url)) throw new CurlParseError(`"${rawUrl}" is not an http(s) URL.`);

  // -G / --url-query: data goes into the query string
  const toQuery = [...(get ? data.splice(0) : []), ...query];
  if (toQuery.length) {
    const q = toQuery.map(encodedPart).join('&');
    const hash = url.indexOf('#');
    const base = hash >= 0 ? url.slice(0, hash) : url;
    const frag = hash >= 0 ? url.slice(hash) : '';
    url = base + (base.includes('?') ? (base.endsWith('?') || base.endsWith('&') ? '' : '&') : '?') + q + frag;
  }

  // headers: Authorization -> auth, Cookie merge, --json defaults, multipart Content-Type dropped
  const auth: ParsedCurl['auth'] = { type: 'none', username: '', password: '', token: '' };
  if (user !== null) {
    const i = user.indexOf(':');
    auth.type = 'basic';
    auth.username = i < 0 ? user : user.slice(0, i);
    auth.password = i < 0 ? '' : user.slice(i + 1);
  } else if (bearer !== null) {
    auth.type = 'bearer';
    auth.token = bearer;
  }
  const outHeaders: ParsedKV[] = [];
  for (const h of headers) {
    const k = h.key.toLowerCase();
    if (k === 'authorization' && auth.type === 'none') {
      const b = /^Bearer\s+(\S.*)$/i.exec(h.value);
      if (b) {
        auth.type = 'bearer';
        auth.token = b[1].trim();
        continue;
      }
      const basic = /^Basic\s+([A-Za-z0-9+/=]+)$/i.exec(h.value);
      const creds = basic && decodeBasic(basic[1]);
      if (creds) {
        auth.type = 'basic';
        auth.username = creds.username;
        auth.password = creds.password;
        continue;
      }
    }
    if (k === 'content-type' && form.length && /^multipart\/form-data/i.test(h.value)) continue; // boundary is regenerated
    outHeaders.push(h);
  }
  if (cookies.length) {
    const existing = outHeaders.find((h) => h.key.toLowerCase() === 'cookie');
    if (existing) existing.value = [existing.value, ...cookies].join('; ');
    else outHeaders.push({ key: 'Cookie', value: cookies.join('; '), enabled: true });
  }
  const hasHeader = (name: string) => outHeaders.some((h) => h.key.toLowerCase() === name);
  if (json) {
    if (!hasHeader('content-type')) outHeaders.push({ key: 'Content-Type', value: 'application/json', enabled: true });
    if (!hasHeader('accept')) outHeaders.push({ key: 'Accept', value: 'application/json', enabled: true });
  }

  // body
  const body: ParsedCurl['body'] = { mode: 'none', rawType: 'json', raw: '', urlencoded: [], formdata: [] };
  if (form.length) {
    body.mode = 'formdata';
    body.formdata = form;
    if (data.length) warnings.push('Both -F and -d were given; only the form fields were imported.');
  } else if (data.length) {
    const ct = (outHeaders.find((h) => h.key.toLowerCase() === 'content-type')?.value ?? '').toLowerCase();
    const raw = data.some((p) => p.kind === 'json') && data.every((p) => p.kind === 'json') ? data.map((p) => (p as { text: string }).text).join('') : data.map(encodedPart).join('&');
    const formCt = ct === '' || ct.startsWith('application/x-www-form-urlencoded');
    const namedOnly = data.every((p) => p.kind === 'urlencode' ? p.name !== null : p.kind === 'data' && FORM_RE.test(p.text));
    if (ct.includes('json') || (!ct.includes('xml') && looksJson(raw))) {
      body.mode = 'raw';
      body.rawType = 'json';
      body.raw = raw;
    } else if (ct.includes('xml') || (ct === '' && raw.trim().startsWith('<'))) {
      body.mode = 'raw';
      body.rawType = 'xml';
      body.raw = raw;
    } else if (formCt && namedOnly) {
      body.mode = 'urlencoded';
      for (const p of data) {
        // curl sends the name verbatim (pre-encoded) and encodes only the content
        if (p.kind === 'urlencode') body.urlencoded.push({ key: safeDecode(p.name!), value: p.content, enabled: true });
        else if (p.kind === 'data')
          for (const pair of p.text.split('&')) {
            const i = pair.indexOf('=');
            body.urlencoded.push({ key: safeDecode(pair.slice(0, i)), value: safeDecode(pair.slice(i + 1)), enabled: true });
          }
      }
    } else {
      body.mode = 'raw';
      body.rawType = 'text';
      body.raw = raw;
    }
  }

  // method
  const hasBody = body.mode !== 'none';
  let m = (method ?? '').trim().toUpperCase();
  if (m && !SUPPORTED_METHODS.includes(m)) {
    warnings.push(`Method "${method}" is not supported by molebila; using ${head ? 'HEAD' : hasBody || upload ? 'POST' : 'GET'}.`);
    m = '';
  }
  if (!m) m = head ? 'HEAD' : get ? 'GET' : upload ? 'PUT' : hasBody ? 'POST' : 'GET';

  return { method: m, url, headers: outHeaders, body, auth, ...(timeoutMs ? { timeoutMs } : {}), warnings };
}
