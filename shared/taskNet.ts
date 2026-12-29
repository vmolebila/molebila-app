/** Which hosts Task integrations may call (R12.1). Pure, shared by the server and the settings form. */

export type IntegrationKind = 'jira' | 'bitbucket';

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '[::1]', '::1']);
const JIRA_HOST = /^[a-z0-9-]+\.atlassian\.net$/;
const BITBUCKET_HOST = 'api.bitbucket.org';

export type UrlCheck = { ok: true; url: string; loopback: boolean } | { ok: false; error: string };

/**
 * Accepts `https://<site>.atlassian.net` (Jira), `https://api.bitbucket.org[/2.0]` (Bitbucket),
 * and `http(s)` on loopback (used by local mock servers in tests). Returns the normalized base URL
 * without a trailing slash. Credentials in the URL, query strings and fragments are refused.
 */
export function checkBaseUrl(kind: IntegrationKind, raw: unknown): UrlCheck {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 300) return { ok: false, error: 'URL wajib diisi.' };
  let u: URL;
  try {
    u = new URL(raw.trim());
  } catch {
    return { ok: false, error: 'URL tidak valid.' };
  }
  if (u.username || u.password) return { ok: false, error: 'URL tidak boleh berisi username atau password.' };
  if (u.search || u.hash) return { ok: false, error: 'URL tidak boleh berisi query atau fragment.' };
  const host = u.hostname.toLowerCase();
  const loopback = LOOPBACK.has(host);
  if (loopback) {
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return { ok: false, error: 'URL harus http atau https.' };
  } else if (kind === 'jira') {
    if (u.protocol !== 'https:' || !JIRA_HOST.test(host)) return { ok: false, error: 'URL Jira harus berbentuk https://<situs>.atlassian.net.' };
  } else if (u.protocol !== 'https:' || host !== BITBUCKET_HOST) {
    return { ok: false, error: 'URL Bitbucket harus https://api.bitbucket.org.' };
  }
  const path = u.pathname.replace(/\/+$/, '');
  if (!loopback) {
    if (kind === 'jira' && path) return { ok: false, error: 'URL Jira tidak boleh memakai path.' };
    if (kind === 'bitbucket' && path && path !== '/2.0') return { ok: false, error: 'URL Bitbucket harus https://api.bitbucket.org/2.0.' };
  }
  return { ok: true, url: `${u.origin}${path}`, loopback };
}

/** A request URL is allowed when it stays on the configured origin. */
export const sameOrigin = (a: string, b: string): boolean => {
  try {
    return new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

export const JIRA_KEY_RE = /^[A-Z][A-Z0-9_]+-\d+$/;
export const JIRA_KEY_IN_TEXT = /[A-Z][A-Z0-9_]+-\d+/gi;
export const SLUG_SEGMENT_RE = /^[A-Za-z0-9._-]{1,100}$/;
