import { Router } from 'express';
import type { Resolution } from '../shared/resolver.js';
import { SAFE_METHODS, nonSafelistedHeaders } from '../shared/outgoing.js';
import type { RequestLogger } from './logs.js';
import {
  ProxyError,
  clampMax,
  clampTimeout,
  execute,
  logInput,
  prepare,
  resolvePayload,
  type KV,
  type ScopeLoader,
  type ProxyRequest,
  type RawResult,
} from './proxy.js';

export type Status = 'PASS' | 'WARN' | 'FAIL';
export interface Check {
  id: string;
  title: string;
  status: Status;
  detail: string;
}
export interface CorsCheckRequest extends ProxyRequest {
  origin?: string;
}

// Shared with the "Copy preflight as cURL" button in the UI.
export { nonSafelistedHeaders };

const hv = (r: RawResult | null, name: string): string | undefined => {
  if (!r) return undefined;
  const vals = r.headers.filter((h) => h.key.toLowerCase() === name).map((h) => h.value);
  return vals.length ? vals.join(', ') : undefined;
};
const tokens = (v?: string) => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : []);

function summarize(r: RawResult | null) {
  if (!r) return null;
  return {
    status: r.status,
    statusText: r.statusText,
    timeMs: Math.round(r.timeMs),
    headers: r.headers,
    cors: {
      allowOrigin: hv(r, 'access-control-allow-origin') ?? null,
      allowMethods: hv(r, 'access-control-allow-methods') ?? null,
      allowHeaders: hv(r, 'access-control-allow-headers') ?? null,
      allowCredentials: hv(r, 'access-control-allow-credentials') ?? null,
      exposeHeaders: hv(r, 'access-control-expose-headers') ?? null,
      maxAge: hv(r, 'access-control-max-age') ?? null,
      vary: hv(r, 'vary') ?? null,
    },
  };
}

export interface Analysis {
  checks: Check[];
  overall: 'enabled' | 'partial' | 'disabled';
  summary: string;
  explanation: string;
}

export function analyze(opts: {
  origin: string;
  method: string;
  needsPreflight: boolean;
  requested: string[];
  preflight: RawResult;
  actual: RawResult | null;
  actualError?: string;
}): Analysis {
  const { origin, method, needsPreflight, requested, preflight, actual } = opts;
  const checks: Check[] = [];
  const push = (id: string, title: string, status: Status, detail: string) => checks.push({ id, title, status, detail });

  const pfAcao = hv(preflight, 'access-control-allow-origin');
  const acAcao = hv(actual, 'access-control-allow-origin');
  const anyAcao = pfAcao ?? acAcao;

  // 1. CORS enabled?
  if (anyAcao !== undefined) push('enabled', 'CORS enabled?', 'PASS', 'The server sends Access-Control-Allow-Origin, so it participates in CORS.');
  else push('enabled', 'CORS enabled?', 'FAIL', 'No Access-Control-Allow-Origin header was returned. Browsers will block cross-origin reads of this API.');

  // 2. Preflight result
  const pfOk = preflight.status >= 200 && preflight.status < 300;
  if (pfOk) {
    push('preflight', 'Preflight (OPTIONS) accepted?', 'PASS', `Preflight returned ${preflight.status} ${preflight.statusText}.`.trim());
  } else if (needsPreflight) {
    push('preflight', 'Preflight (OPTIONS) accepted?', 'FAIL', `Preflight returned ${preflight.status} ${preflight.statusText}. This request needs a preflight, so a browser would refuse to send it.`.trim());
  } else {
    push('preflight', 'Preflight (OPTIONS) accepted?', 'WARN', `Preflight returned ${preflight.status}. This looks like a simple request so browsers will not preflight it, but non-2xx OPTIONS responses may break other clients.`);
  }

  // 3. Origin allowed
  const decisive = needsPreflight ? preflight : actual ?? preflight;
  const decisiveAcao = hv(decisive, 'access-control-allow-origin');
  const originProblems: string[] = [];
  const checkAcao = (label: string, v: string | undefined) => {
    if (v === undefined) originProblems.push(`${label} has no Access-Control-Allow-Origin`);
    else if (v !== '*' && v !== origin) originProblems.push(`${label} allows "${v}" but the request origin is "${origin}"`);
  };
  checkAcao(decisive === preflight ? 'the preflight response' : 'the response', decisiveAcao);
  if (needsPreflight && actual) checkAcao('the actual response', acAcao);
  if (originProblems.length) push('origin', 'Origin allowed?', 'FAIL', originProblems.join('; ') + '.');
  else if (decisiveAcao === '*') push('origin', 'Origin allowed?', 'PASS', 'Wildcard "*": every origin is allowed (without credentials).');
  else push('origin', 'Origin allowed?', 'PASS', `Origin "${origin}" is explicitly allowed.`);

  // 4. Method allowed
  const acam = hv(preflight, 'access-control-allow-methods');
  const credentials = hv(decisive, 'access-control-allow-credentials') ?? hv(preflight, 'access-control-allow-credentials');
  if (!needsPreflight && SAFE_METHODS.has(method)) {
    push('method', 'Method allowed?', 'PASS', `${method} is a CORS-safelisted method; no Allow-Methods needed.`);
  } else if (SAFE_METHODS.has(method)) {
    push('method', 'Method allowed?', 'PASS', `${method} is a CORS-safelisted method; it does not need to appear in Access-Control-Allow-Methods.`);
  } else {
    const list = tokens(acam).map((s) => s.toUpperCase());
    if (list.includes(method) || (list.includes('*') && credentials !== 'true')) push('method', 'Method allowed?', 'PASS', `${method} is listed in Access-Control-Allow-Methods (${acam}).`);
    else if (acam === undefined) push('method', 'Method allowed?', 'FAIL', `Preflight has no Access-Control-Allow-Methods, so ${method} is not permitted.`);
    else push('method', 'Method allowed?', 'FAIL', `${method} is not in Access-Control-Allow-Methods (${acam}).`);
  }

  // 5. Headers allowed
  const acah = hv(preflight, 'access-control-allow-headers');
  if (requested.length === 0) {
    push('headers', 'Headers allowed?', 'PASS', 'No non-safelisted request headers are used.');
  } else {
    const list = tokens(acah).map((s) => s.toLowerCase());
    const wildcard = list.includes('*') && credentials !== 'true';
    const missing = requested.filter((h) => !(list.includes(h) || (wildcard && h !== 'authorization')));
    if (missing.length === 0) push('headers', 'Headers allowed?', 'PASS', `All custom headers (${requested.join(', ')}) are allowed.`);
    else push('headers', 'Headers allowed?', 'FAIL', `Not allowed by Access-Control-Allow-Headers${acah ? ` (${acah})` : ' (header missing)'}: ${missing.join(', ')}.`);
  }

  // 6. Credentials
  const acac = credentials;
  const star = [pfAcao, acAcao].includes('*');
  if (acac === 'true' && star) push('credentials', 'Credentials valid?', 'FAIL', 'Access-Control-Allow-Credentials: true cannot be combined with Access-Control-Allow-Origin: "*". Browsers reject this; echo the specific origin instead.');
  else if (acac === 'true') push('credentials', 'Credentials valid?', 'PASS', 'Credentials (cookies, auth) are allowed for the permitted origin.');
  else if (acac !== undefined) push('credentials', 'Credentials valid?', 'WARN', `Access-Control-Allow-Credentials is "${acac}"; the only valid value is "true".`);
  else push('credentials', 'Credentials valid?', 'PASS', 'Credentials are not allowed (header absent). Fine unless you send cookies with credentials: "include".');

  // 7. Vary: Origin
  const specific = [pfAcao, acAcao].find((v) => v !== undefined && v !== '*');
  const vary = tokens(hv(preflight, 'vary') ?? '').concat(tokens(hv(actual, 'vary') ?? '')).map((s) => s.toLowerCase());
  if (specific && !vary.includes('origin') && !vary.includes('*')) push('vary', 'Vary: Origin present?', 'WARN', 'The allowed origin is specific but "Vary: Origin" is missing. Shared caches may serve a response for the wrong origin.');
  else push('vary', 'Vary: Origin present?', 'PASS', specific ? 'Vary: Origin is present.' : 'Not required (no origin-specific response).');

  // 8. Preflight caching (informational)
  if (needsPreflight) {
    const ma = hv(preflight, 'access-control-max-age');
    if (ma) push('maxage', 'Preflight cache (Max-Age)', 'PASS', `Browsers may cache the preflight for ${ma} seconds.`);
    else push('maxage', 'Preflight cache (Max-Age)', 'WARN', 'No Access-Control-Max-Age: browsers use a short default and will preflight often.');
  }

  const enabled = checks.find((c) => c.id === 'enabled')!.status === 'PASS';
  const anyFail = checks.some((c) => c.status === 'FAIL');
  const overall: Analysis['overall'] = !enabled ? 'disabled' : anyFail ? 'partial' : 'enabled';
  const summary = { enabled: 'CORS enabled', partial: 'CORS partially enabled', disabled: 'CORS not enabled' }[overall];
  const fails = checks.filter((c) => c.status === 'FAIL').map((c) => c.title.replace('?', ''));
  const explanation =
    overall === 'enabled'
      ? `A browser running on ${origin} should be able to call this API with ${method}. ${checks.some((c) => c.status === 'WARN') ? 'Review the warnings for best practice.' : ''}`.trim()
      : overall === 'disabled'
        ? `The server did not return CORS headers, so a browser page on ${origin} cannot read responses from this API. Add Access-Control-Allow-Origin (and handle OPTIONS preflights) on the server.`
        : `The server sends some CORS headers, but a browser on ${origin} would still be blocked. Failing checks: ${fails.join(', ')}.`;
  return { checks, overall, summary, explanation };
}

export function corsRouter(loadScopes?: ScopeLoader, logger?: RequestLogger): Router {
  const r = Router();
  r.post('/', async (req, res) => {
    let resolution: Resolution | undefined;
    const raw = (req.body ?? {}) as CorsCheckRequest & { meta?: Record<string, unknown> };
    const ctx: Parameters<typeof logInput>[1] = { raw };
    // Log one exchange of the check (preflight or actual), success or failure.
    const timed = async (source: 'cors-preflight' | 'cors-actual', p: { method: string; url: URL; headers: Record<string, string | string[]> }, timeout: number, maxBytes: number) => {
      const t0 = performance.now();
      try {
        const result = await execute(p, timeout, maxBytes);
        await logger?.(logInput(source, ctx, { method: p.method, url: p.url.toString(), headers: p.headers, result, durationMs: result.timeMs }));
        return result;
      } catch (e) {
        const pe = e instanceof ProxyError ? e : new ProxyError('NETWORK_ERROR', (e as Error).message);
        await logger?.(logInput(source, ctx, { method: p.method, url: p.url.toString(), headers: p.headers, error: { code: pe.code, message: pe.message }, durationMs: performance.now() - t0 }));
        throw e;
      }
    };
    try {
      const resolved = await resolvePayload(raw as CorsCheckRequest, loadScopes);
      ctx.resolved = resolved;
      resolution = resolved.resolution;
      const body = resolved.request;
      const method = String(body.method ?? 'GET').toUpperCase();
      const origin = (typeof body.origin === 'string' && body.origin.trim()) || `http://${req.headers.host ?? '127.0.0.1:3000'}`;
      const prepared = prepare({ ...body, method });
      const timeout = clampTimeout(body.timeoutMs);
      const maxBytes = clampMax(body.maxBytes);
      const requested = nonSafelistedHeaders(prepared.headers);
      const needsPreflight = !SAFE_METHODS.has(method) || requested.length > 0;

      const pfHeaders: Record<string, string> = {
        Origin: origin,
        'Access-Control-Request-Method': method,
        'User-Agent': 'molebila/1.0',
        Accept: '*/*',
      };
      if (requested.length) pfHeaders['Access-Control-Request-Headers'] = requested.join(',');
      const preflight = await timed('cors-preflight', { method: 'OPTIONS', url: prepared.url, headers: pfHeaders }, timeout, maxBytes);

      let actual: RawResult | null = null;
      let actualError: string | undefined;
      let skipped: string | undefined;
      if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
        try {
          actual = await timed('cors-actual', { method, url: prepared.url, headers: { ...prepared.headers, Origin: origin } }, timeout, maxBytes);
        } catch (e) {
          actualError = (e as Error).message;
        }
      } else {
        skipped = `The real ${method} request was NOT sent to avoid side effects. Only the preflight (OPTIONS) was checked.`;
      }

      const a = analyze({ origin, method, needsPreflight, requested, preflight, actual, actualError });
      res.json({
        ok: true,
        origin,
        method,
        url: prepared.url.toString(),
        needsPreflight,
        requestedHeaders: requested,
        preflight: summarize(preflight),
        actual: summarize(actual),
        actualSkipped: skipped ?? null,
        actualError: actualError ?? null,
        ...a,
        resolution,
        note: 'This check is simulated server-side: molebila sends the preflight and request from its backend and analyses the server\'s responses. A real browser enforces CORS itself, but should reach the same conclusion.',
      });
    } catch (e) {
      const pe = e instanceof ProxyError ? e : new ProxyError('INTERNAL', (e as Error).message);
      res.json({ ok: false, error: { code: pe.code, message: pe.message }, resolution });
    }
  });
  return r;
}

export type { KV };
