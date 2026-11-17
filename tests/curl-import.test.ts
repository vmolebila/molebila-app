import { describe, expect, it } from 'vitest';
import { buildCurl, type Shell } from '../shared/curl';
import { CurlParseError, detectShell, isCurlCommand, parseCurl, tokenizeCurl } from '../shared/curlParse';
import { buildOutgoing, type OutgoingInput } from '../shared/outgoing';
import { curlRequestName, draftFromCurl } from '../src/lib/curlImport';

const hdr = (p: ReturnType<typeof parseCurl>) => p.headers.map((h) => `${h.key}: ${h.value}`);

describe('detection', () => {
  it('curl / curl.exe prefixes only', () => {
    expect(isCurlCommand('  curl https://x.io')).toBe(true);
    expect(isCurlCommand('CURL.EXE https://x.io')).toBe(true);
    expect(isCurlCommand('curl')).toBe(true);
    expect(isCurlCommand('https://api.example.com/curl')).toBe(false);
    expect(isCurlCommand('curly braces')).toBe(false);
    expect(isCurlCommand('')).toBe(false);
  });
});

describe('1. simple GET', () => {
  it('positional URL, default GET, no body', () => {
    const p = parseCurl('curl https://api.example.com/users');
    expect(p).toMatchObject({ method: 'GET', url: 'https://api.example.com/users', headers: [], body: { mode: 'none' }, auth: { type: 'none' }, warnings: [] });
  });
  it('--url, quoted, scheme-less and query params', () => {
    expect(parseCurl(`curl --url 'https://a.io/x?q=1&r=two'`).url).toBe('https://a.io/x?q=1&r=two');
    expect(parseCurl('curl example.com/path').url).toBe('http://example.com/path');
    expect(parseCurl('curl localhost:3000/health').url).toBe('http://localhost:3000/health');
    const { draft } = draftFromCurl(`curl "https://a.io/x?q=1&r=two"`, 'http://o');
    expect(draft.params.filter((r) => r.key).map((r) => [r.key, r.value])).toEqual([['q', '1'], ['r', 'two']]);
    expect(draft.name).toBe('GET a.io/x');
  });
});

describe('2. POST JSON', () => {
  it('-X POST, header, -d json', () => {
    const p = parseCurl(`curl -X POST https://api.example.com/items -H "Content-Type: application/json" -d '{"a":1}'`);
    expect(p.method).toBe('POST');
    expect(hdr(p)).toEqual(['Content-Type: application/json']);
    expect(p.body).toMatchObject({ mode: 'raw', rawType: 'json', raw: '{"a":1}' });
  });
  it('POST is inferred from a body; header casing is kept; "Name;" = empty header; "Name:" is skipped', () => {
    const p = parseCurl(`curl https://a.io -H 'X-Request-ID: 7' -H 'X-Empty;' -H 'Accept:' --data-raw '{"b":[1]}'`);
    expect(p.method).toBe('POST');
    expect(hdr(p)).toEqual(['X-Request-ID: 7', 'X-Empty: ']);
    expect(p.body.rawType).toBe('json');
  });
  it('--json sets body, Content-Type and Accept (unless given)', () => {
    const p = parseCurl(`curl --json '{"x":true}' -H 'Accept: text/plain' https://a.io`);
    expect(p.method).toBe('POST');
    expect(p.body).toMatchObject({ mode: 'raw', rawType: 'json', raw: '{"x":true}' });
    expect(hdr(p)).toEqual(['Accept: text/plain', 'Content-Type: application/json']);
  });
  it('body mode detection: form-urlencoded, xml, text', () => {
    expect(parseCurl(`curl https://a.io -d 'a=1&b=hello+world%21'`).body).toMatchObject({ mode: 'urlencoded', urlencoded: [{ key: 'a', value: '1' }, { key: 'b', value: 'hello world!' }] });
    expect(parseCurl(`curl https://a.io -d a=1 -d b=2`).body.urlencoded.map((r) => r.key)).toEqual(['a', 'b']);
    expect(parseCurl(`curl https://a.io -d 'b=two words'`).body).toMatchObject({ mode: 'urlencoded', urlencoded: [{ key: 'b', value: 'two words' }] });
    expect(parseCurl(`curl https://a.io -d $'a=1\\nb=2'`).body).toMatchObject({ mode: 'raw', rawType: 'text' });
    expect(parseCurl(`curl https://a.io -d '<a>1</a>'`).body).toMatchObject({ mode: 'raw', rawType: 'xml' });
    expect(parseCurl(`curl https://a.io -d 'just some text'`).body).toMatchObject({ mode: 'raw', rawType: 'text', raw: 'just some text' });
    expect(parseCurl(`curl https://a.io -H 'Content-Type: text/plain' -d 'a=1'`).body).toMatchObject({ mode: 'raw', rawType: 'text', raw: 'a=1' });
  });
  it('-I is HEAD, -X wins, unsupported methods fall back with a warning', () => {
    expect(parseCurl('curl -I https://a.io').method).toBe('HEAD');
    expect(parseCurl('curl --head https://a.io').method).toBe('HEAD');
    expect(parseCurl('curl -X delete https://a.io').method).toBe('DELETE');
    const p = parseCurl('curl -X PROPFIND https://a.io');
    expect(p.method).toBe('GET');
    expect(p.warnings[0]).toMatch(/PROPFIND/);
  });
});

describe('3. bash multi-line', () => {
  it('backslash continuations (also with trailing blanks), tabs, $\'...\'', () => {
    const cmd = "curl --request PUT \\\n\t'https://api.example.com/u/1' \\   \n  --header 'Authorization: Bearer abc.def' \\\n  --data $'{\"note\":\"it\\'s\\nok \\u2713\"}'\n";
    const p = parseCurl(cmd);
    expect(p.method).toBe('PUT');
    expect(p.url).toBe('https://api.example.com/u/1');
    expect(p.auth).toMatchObject({ type: 'bearer', token: 'abc.def' });
    expect(p.headers).toEqual([]);
    expect(p.body.raw).toBe('{"note":"it\'s\nok ✓"}');
  });
  it('double quotes with escapes, combined short flags, attached values', () => {
    const p = parseCurl(`curl -sSL -XPATCH -H'X-A: 1' "https://a.io/\\$x" -d "{\\"k\\":\\"v\\"}"`);
    expect(p.method).toBe('PATCH');
    expect(p.url).toBe('https://a.io/$x');
    expect(hdr(p)).toEqual(['X-A: 1']);
    expect(p.body.raw).toBe('{"k":"v"}');
  });
  it('stops at a pipe and ignores comments', () => {
    expect(parseCurl(`curl https://a.io/x | jq .`).url).toBe('https://a.io/x');
    expect(parseCurl(`curl https://a.io/x > out.json`).warnings).toEqual([]);
  });
});

describe('4. Windows cmd', () => {
  it('^ continuations and \\" escaped quotes', () => {
    const cmd = String.raw`curl -X POST "https://api.example.com/items?x=1" ^
  -H "Content-Type: application/json" ^
  -d "{\"name\":\"it's \\\"pro\\\"\",\"n\":2}"`;
    expect(detectShell(cmd)).toBe('cmd');
    const p = parseCurl(cmd);
    expect(p.method).toBe('POST');
    expect(p.url).toBe('https://api.example.com/items?x=1');
    expect(hdr(p)).toEqual(['Content-Type: application/json']);
    expect(p.body.raw).toBe(`{"name":"it's \\"pro\\"","n":2}`);
    expect(JSON.parse(p.body.raw)).toEqual({ name: `it's "pro"`, n: 2 });
  });
  it('Chrome "Copy as cURL (cmd)" caret quoting', () => {
    const cmd = [
      'curl ^"https://api.example.com/a?b=1^&c=2^" ^',
      '  -H ^"accept: */*^" ^',
      '  -H ^"content-type: application/json^" ^',
      '  -b ^"sid=x; t=1^" ^',
      '  --data-raw ^"^{^\\^"a^\\^":^\\^"100^%^ ^&^& more^\\^"^}^"',
    ].join('\n');
    const p = parseCurl(cmd);
    expect(p.url).toBe('https://api.example.com/a?b=1&c=2');
    expect(hdr(p)).toEqual(['accept: */*', 'content-type: application/json', 'Cookie: sid=x; t=1']);
    expect(p.body.raw).toBe('{"a":"100% && more"}');
    expect(p.method).toBe('POST');
  });
});

describe('5. --data-urlencode and -G', () => {
  it('-G moves -d and --data-urlencode into the query', () => {
    const p = parseCurl(`curl -G https://a.io/search -d limit=5 --data-urlencode 'q=hello world & more'`);
    expect(p.method).toBe('GET');
    expect(p.url).toBe('https://a.io/search?limit=5&q=hello%20world%20%26%20more');
    expect(p.body.mode).toBe('none');
  });
  it('--data-urlencode without -G is a form body (name decoded, content as typed)', () => {
    const p = parseCurl(`curl https://a.io --data-urlencode 'msg=a&b=c' --data-urlencode 'na%20me=x'`);
    expect(p.method).toBe('POST');
    expect(p.body.mode).toBe('urlencoded');
    expect(p.body.urlencoded).toEqual([{ key: 'msg', value: 'a&b=c', enabled: true }, { key: 'na me', value: 'x', enabled: true }]);
  });
  it('nameless --data-urlencode stays raw; @file is reported', () => {
    expect(parseCurl(`curl https://a.io --data-urlencode '=a b'`).body).toMatchObject({ mode: 'raw', raw: 'a%20b' });
    expect(parseCurl(`curl https://a.io --data-urlencode 'f@data.txt'`).warnings[0]).toMatch(/data\.txt/);
  });
  it('--url-query appends to the query string', () => {
    expect(parseCurl(`curl https://a.io/x?a=1 --url-query 'b=x y'`).url).toBe('https://a.io/x?a=1&b=x%20y');
  });
});

describe('6. multipart -F', () => {
  it('text field, quoted field, @file field (disabled, path kept)', () => {
    const p = parseCurl(`curl https://a.io/up -H 'Content-Type: multipart/form-data; boundary=xyz' -F 'name=Widget' -F 'note="a;b \\"c\\""' -F 'avatar=@/tmp/me.png;type=image/png'`);
    expect(p.method).toBe('POST');
    expect(p.headers).toEqual([]);
    expect(p.body.mode).toBe('formdata');
    expect(p.body.formdata).toEqual([
      { key: 'name', value: 'Widget', enabled: true },
      { key: 'note', value: 'a;b "c"', enabled: true },
      { key: 'avatar', value: '@/tmp/me.png', enabled: false },
    ]);
    expect(p.warnings.join(' ')).toMatch(/avatar.*\/tmp\/me\.png/);
  });
  it('--form-string is literal', () => {
    expect(parseCurl(`curl https://a.io --form-string 'x=@notafile'`).body.formdata).toEqual([{ key: 'x', value: '@notafile', enabled: true }]);
  });
});

describe('7. auth', () => {
  it('-u user:pass and --user user', () => {
    expect(parseCurl(`curl -u alice:s3cr:et https://a.io`).auth).toEqual({ type: 'basic', username: 'alice', password: 's3cr:et', token: '' });
    expect(parseCurl(`curl --user bob https://a.io`).auth).toMatchObject({ type: 'basic', username: 'bob', password: '' });
  });
  it('Authorization: Bearer / Basic headers become auth; others stay headers', () => {
    expect(parseCurl(`curl https://a.io -H 'authorization: Bearer tok_123'`).auth).toMatchObject({ type: 'bearer', token: 'tok_123' });
    const basic = parseCurl(`curl https://a.io -H 'Authorization: Basic ${btoa('u:p')}'`);
    expect(basic.auth).toMatchObject({ type: 'basic', username: 'u', password: 'p' });
    expect(basic.headers).toEqual([]);
    expect(hdr(parseCurl(`curl https://a.io -H 'Authorization: Digest x=1'`))).toEqual(['Authorization: Digest x=1']);
    expect(parseCurl(`curl https://a.io --oauth2-bearer abc`).auth).toMatchObject({ type: 'bearer', token: 'abc' });
  });
  it('-u wins; a Bearer header next to it is kept as a header', () => {
    const p = parseCurl(`curl -u a:b https://a.io -H 'Authorization: Bearer t'`);
    expect(p.auth.type).toBe('basic');
    expect(hdr(p)).toEqual(['Authorization: Bearer t']);
  });
});

describe('8. cookies, --compressed and other flags', () => {
  it('-b becomes a Cookie header, --compressed and switches are ignored, -A/-e/-m mapped', () => {
    const p = parseCurl(`curl --compressed -k -L -s -v -i https://a.io -b 'a=1; b=2' --cookie c=3 -A 'Bot/1.0' -e 'https://ref.io;auto' -m 2.5 -o out.bin --retry 3`);
    expect(p.url).toBe('https://a.io');
    expect(hdr(p)).toEqual(['User-Agent: Bot/1.0', 'Referer: https://ref.io', 'Cookie: a=1; b=2; c=3']);
    expect(p.timeoutMs).toBe(2500);
    expect(p.warnings).toEqual([]);
  });
  it('unknown flags never crash; known value flags skip their value', () => {
    const p = parseCurl(`curl --some-new-flag --proxy http://p:8080 --connect-timeout 5 -w '%{http_code}' https://a.io/ok --no-buffer`);
    expect(p.url).toBe('https://a.io/ok');
  });
});

describe('9. DevTools "Copy as cURL"', () => {
  it('Chrome bash sample with many headers', () => {
    const cmd = `curl 'https://api.example.com/graphql?op=Me' \\
  -H 'accept: */*' \\
  -H 'accept-language: en-US,en;q=0.9' \\
  -H 'authorization: Bearer eyJhbGciOi.abc' \\
  -H 'content-type: application/json' \\
  -b 'sid=abc; theme=dark' \\
  -H 'origin: https://app.example.com' \\
  -H 'priority: u=1, i' \\
  -H 'referer: https://app.example.com/' \\
  -H 'sec-ch-ua: "Chromium";v="131", "Not_A Brand";v="24"' \\
  -H 'sec-ch-ua-mobile: ?0' \\
  -H 'sec-fetch-mode: cors' \\
  -H 'user-agent: Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)' \\
  --data-raw $'{"query":"{ me { name } }","note":"it\\'s"}'`;
    const p = parseCurl(cmd);
    expect(p.method).toBe('POST');
    expect(p.url).toBe('https://api.example.com/graphql?op=Me');
    expect(p.auth).toMatchObject({ type: 'bearer', token: 'eyJhbGciOi.abc' });
    expect(p.headers.map((h) => h.key)).toEqual(['accept', 'accept-language', 'content-type', 'origin', 'priority', 'referer', 'sec-ch-ua', 'sec-ch-ua-mobile', 'sec-fetch-mode', 'user-agent', 'Cookie']);
    expect(p.headers.find((h) => h.key === 'sec-ch-ua')!.value).toBe('"Chromium";v="131", "Not_A Brand";v="24"');
    expect(JSON.parse(p.body.raw)).toEqual({ query: '{ me { name } }', note: "it's" });
  });
  it('Firefox sample (flags after the URL, -X POST, --compressed)', () => {
    const cmd = `curl 'https://api.example.com/login' --compressed -X POST -H 'User-Agent: Mozilla/5.0 (X11; rv:133.0) Gecko/20100101 Firefox/133.0' -H 'Accept: application/json' -H 'Content-Type: application/x-www-form-urlencoded' -H 'Connection: keep-alive' --data-raw 'user=alice&pass=p%40ss'`;
    const p = parseCurl(cmd);
    expect(p.method).toBe('POST');
    expect(p.headers.length).toBe(4);
    expect(p.body).toMatchObject({ mode: 'urlencoded', urlencoded: [{ key: 'user', value: 'alice' }, { key: 'pass', value: 'p@ss' }] });
  });
});

describe('10. invalid input', () => {
  const fails = (s: string, re: RegExp) => {
    expect(() => parseCurl(s)).toThrow(CurlParseError);
    expect(() => parseCurl(s)).toThrow(re);
  };
  it('empty, not curl, no URL, unterminated quote, unsupported scheme', () => {
    fails('', /empty/);
    fails('   \n ', /empty/);
    fails('wget https://a.io', /does not start/);
    fails('curl', /No URL/);
    fails('curl -X POST -H "A: b"', /No URL/);
    fails(`curl 'https://a.io`, /Unterminated/);
    fails(`curl https://a.io -d "{\\"a\\":1}`, /Unterminated/);
    fails(`curl https://a.io -d $'{`, /Unterminated/);
    fails('curl ^"https://a.io', /Unterminated/);
    fails('curl ftp://files.example.com/x', /not an http/);
    expect(() => parseCurl(null as unknown as string)).toThrow(CurlParseError);
  });
});

describe('11. {{variables}}', () => {
  it('are preserved in URL, query, headers, body and -G encoding', () => {
    const p = parseCurl(`curl -X POST '{{baseUrl}}/users/{{id}}?expand={{field}}' -H 'Authorization: Bearer {{token}}' -H 'X-Tenant: {{tenant}}' -d '{"name":"{{name}}"}'`);
    expect(p.url).toBe('{{baseUrl}}/users/{{id}}?expand={{field}}');
    expect(p.auth).toMatchObject({ type: 'bearer', token: '{{token}}' });
    expect(hdr(p)).toEqual(['X-Tenant: {{tenant}}']);
    expect(p.body.raw).toBe('{"name":"{{name}}"}');
    expect(parseCurl(`curl -G {{base}}/s --data-urlencode 'q={{term}} x'`).url).toBe('{{base}}/s?q={{term}}%20x');
    expect(parseCurl(`curl https://{{host}}/a`).url).toBe('https://{{host}}/a');
    const { draft } = draftFromCurl(`curl '{{baseUrl}}/users?page={{page}}'`, 'http://o');
    expect(draft.params.filter((r) => r.key)).toMatchObject([{ key: 'page', value: '{{page}}' }]);
    expect(draft.name).toBe('GET {{baseUrl}}/users');
  });
});

describe('PowerShell', () => {
  it('curl.exe with backtick continuations and doubled single quotes', () => {
    const cmd = "curl.exe --request POST 'https://a.io/x' `\n  --header 'X-Msg: it''s' `\n  --data-raw \"{`\"a`\": 1}\"";
    expect(detectShell(cmd)).toBe('powershell');
    const p = parseCurl(cmd);
    expect(p.method).toBe('POST');
    expect(hdr(p)).toEqual(["X-Msg: it's"]);
    expect(p.body.raw).toBe('{"a": 1}');
  });
});

describe('round-trip with the cURL generator (shared/curl.ts)', () => {
  const req: OutgoingInput = {
    method: 'POST',
    url: 'https://api.example.com/p?a=1&b=x%20y',
    headers: [{ key: 'X-Quote', value: `it's "q" 100% & ^caret` }, { key: 'Accept', value: '*/*' }],
    body: { mode: 'raw', rawType: 'json', raw: '{\n  "s": "it\'s \\"q\\" & 100% ^ ✓",\n  "n": 1\n}' },
  };
  const cases: { shell: Shell; multiline: boolean }[] = (['bash', 'cmd', 'powershell'] as Shell[]).flatMap((shell) => [true, false].map((multiline) => ({ shell, multiline })));
  for (const c of cases) {
    it(`${c.shell} ${c.multiline ? 'multi-line' : 'single-line'}`, () => {
      const out = buildOutgoing(req);
      const cmd = buildCurl(out, { shell: c.shell, multiline: c.multiline });
      const p = parseCurl(cmd);
      expect(p.method).toBe('POST');
      expect(p.url).toBe(out.url);
      expect(hdr(p)).toEqual(out.headers.map((h) => `${h.key}: ${h.value}`));
      expect(p.body.raw).toBe(req.body!.raw);
    });
  }
  it('basic auth, urlencoded and formdata survive a round-trip', () => {
    const basic = parseCurl(buildCurl(buildOutgoing({ method: 'GET', url: 'https://a.io', auth: { type: 'basic', username: 'u', password: `p'w"d` } })));
    expect(basic.auth).toMatchObject({ type: 'basic', username: 'u', password: `p'w"d` });
    const ue = parseCurl(buildCurl(buildOutgoing({ method: 'POST', url: 'https://a.io', body: { mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'x&y=z' }] } })));
    expect(ue.body).toMatchObject({ mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'x&y=z' }] });
    const fd = parseCurl(buildCurl(buildOutgoing({ method: 'POST', url: 'https://a.io', body: { mode: 'formdata', formdata: [{ key: 'f', value: '@not-a-file "q"' }] } }), { shell: 'cmd' }));
    expect(fd.body).toMatchObject({ mode: 'formdata', formdata: [{ key: 'f', value: '@not-a-file "q"', enabled: true }] });
  });
  it('raw {{variables}} round-trip (lenient URL)', () => {
    const out = buildOutgoing({ method: 'GET', url: '{{base}}/x?t={{token}}' }, { lenientUrl: true });
    expect(parseCurl(buildCurl(out)).url).toBe('{{base}}/x?t={{token}}');
  });
});

describe('performance', () => {
  it('a 100 KB JSON body parses quickly', () => {
    const big = JSON.stringify({ items: Array.from({ length: 2500 }, (_, i) => ({ id: i, name: `item-${i}`, tag: "it's" })) });
    expect(big.length).toBeGreaterThan(100_000);
    const cmd = `curl https://a.io/bulk \\\n  -H 'Content-Type: application/json' \\\n  --data-raw '${big.replace(/'/g, `'\\''`)}'`;
    const t0 = performance.now();
    const p = parseCurl(cmd);
    const ms = performance.now() - t0;
    expect(p.body.raw).toBe(big);
    expect(ms).toBeLessThan(200);
  });
});

describe('tokenizer / draft mapping details', () => {
  it('tokenizeCurl keeps empty quoted args', () => {
    expect(tokenizeCurl(`curl -H '' https://a.io`)).toEqual(['curl', '-H', '', 'https://a.io']);
  });
  it('draftFromCurl builds an unsaved draft with trailing empty rows', () => {
    const { draft, warnings } = draftFromCurl(`curl -u a:b https://a.io/x/ -H 'X: 1' -F 'f=@/p'`, 'http://o');
    expect(draft).toMatchObject({ method: 'POST', url: 'https://a.io/x/', dirty: true, auth: { type: 'basic', username: 'a', password: 'b' }, body: { mode: 'formdata' } });
    expect(draft.headers.at(-1)).toMatchObject({ key: '', value: '' });
    expect(draft.body.formdata[0]).toMatchObject({ key: 'f', value: '@/p', enabled: false });
    expect(warnings).toHaveLength(1);
    expect(curlRequestName('DELETE', 'https://a.io/x/?q=1#h')).toBe('DELETE a.io/x');
  });
});
