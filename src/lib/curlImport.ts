import { isCurlCommand, parseCurl, type ParsedKV } from '../../shared/curlParse';
import { mkKV, paramsFromUrl, splitUrl, withTrailingEmpty } from './kv';
import { defaultAuth, newDraft } from './postman';
import type { Draft, KV, Method } from './types';

export { isCurlCommand };

const rows = (list: ParsedKV[]): KV[] => withTrailingEmpty(list.map((r) => mkKV(r.key, r.value, r.enabled)));

/** "POST api.example.com/users" (no scheme, query or hash). */
export function curlRequestName(method: string, url: string): string {
  const path = splitUrl(url).base.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  const name = `${method} ${path}`;
  return name.length > 80 ? `${name.slice(0, 79)}…` : name;
}

/** Parse a cURL command into a new, unsaved draft. Throws CurlParseError with a readable message. */
export function draftFromCurl(text: string, origin: string): { draft: Draft; warnings: string[] } {
  const p = parseCurl(text);
  const auth = { ...defaultAuth(), type: p.auth.type, username: p.auth.username, password: p.auth.password, token: p.auth.token };
  const draft = newDraft(origin, {
    name: curlRequestName(p.method, p.url),
    method: p.method as Method,
    url: p.url,
    params: withTrailingEmpty(paramsFromUrl(p.url, [])),
    headers: rows(p.headers),
    auth,
    body: { mode: p.body.mode, rawType: p.body.rawType, raw: p.body.raw, urlencoded: rows(p.body.urlencoded), formdata: rows(p.body.formdata) },
    ...(p.timeoutMs ? { timeoutMs: p.timeoutMs } : {}),
    dirty: true,
  });
  return { draft, warnings: p.warnings };
}
