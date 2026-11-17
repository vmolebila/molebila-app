import { describe, expect, it } from 'vitest';
import { buildCurl, buildCurlDetailed, quoteBash, quoteCmd, quotePowerShell, REDACTED, type CurlOptions } from '../shared/curl';
import { buildOutgoing, nonSafelistedHeaders, type OutgoingInput } from '../shared/outgoing';
import { buildVarMap, resolveRequest } from '../shared/resolver';

const out = (i: OutgoingInput, lenient = false) => buildOutgoing(i, { lenientUrl: lenient });
const curl = (i: OutgoingInput, o: CurlOptions = {}) => buildCurl(out(i), { multiline: false, ...o });
const U = 'http://127.0.0.1:9/p';

describe('quoting', () => {
  it('bash single quotes', () => {
    expect(quoteBash(`it's $HOME \`x\` "q"`)).toBe(`'it'\\''s $HOME \`x\` "q"'`);
    expect(quoteBash('a\nb')).toBe(`'a\nb'`);
    expect(quoteBash('héllo ✓')).toBe(`'héllo ✓'`);
  });
  it('PowerShell single quotes', () => {
    expect(quotePowerShell(`it's $x \`y\``)).toBe(`'it''s $x \`y\`'`);
  });
  it('CMD caret escaping, quotes, % and newlines', () => {
    expect(quoteCmd('a b')).toBe('^"a b^"');
    expect(quoteCmd('say "hi"')).toBe('^"say \\^"hi\\^"^"');
    expect(quoteCmd('100%path')).toBe('^"100^%^path^"');
    expect(quoteCmd('a&b|c<d>e^f')).toBe('^"a^&b^|c^<d^>e^^f^"');
    expect(quoteCmd('l1\nl2')).toBe('^"l1^\n\nl2^"');
    expect(quoteCmd('C:\\dir\\')).toBe('^"C:\\dir\\\\^"');
  });
});

describe('methods', () => {
  it('GET omits --request, HEAD uses --head, others --request', () => {
    expect(curl({ method: 'GET', url: U })).toBe(`curl --location '${U}'`);
    expect(curl({ method: 'HEAD', url: U })).toBe(`curl --location --head '${U}'`);
    for (const m of ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']) expect(curl({ method: m, url: U })).toBe(`curl --location --request ${m} '${U}'`);
  });
  it('GET/HEAD never get a body', () => {
    expect(curl({ method: 'GET', url: U, body: { mode: 'raw', raw: 'x' } })).toBe(`curl --location '${U}'`);
  });
});

describe('url and headers', () => {
  it('special characters in query params are kept as the proxy normalizes them', () => {
    expect(curl({ url: `${U}?q=a b&x=it's&u=é&amp=a%26b` })).toBe(`curl --location 'http://127.0.0.1:9/p?q=a%20b&x=it%27s&u=%C3%A9&amp=a%26b'`);
  });
  it('globbing characters add --globoff', () => {
    expect(curl({ url: `${U}?a[0]=1&b={x}` })).toBe(`curl --location --globoff 'http://127.0.0.1:9/p?a[0]=1&b={x}'`);
  });
  it('disabled rows are excluded; quotes, unicode and newlines in headers', () => {
    // lenient (preview) mode: unicode that the proxy itself cannot send is still shown correctly quoted
    const c = buildCurl(
      out(
        {
          url: U,
          headers: [
            { key: 'X-On', value: 'say "it\'s"' },
            { key: 'X-Off', value: '1', enabled: false },
            { key: 'X-Uni', value: 'héllo ✓' },
          ],
        },
        true,
      ),
      { multiline: false },
    );
    expect(() => out({ url: U, headers: [{ key: 'X-Uni', value: '✓' }] })).toThrow(/cannot be sent in an HTTP header/);
    expect(c).toBe(`curl --location '${U}' --header 'X-On: say "it'\\''s"' --header 'X-Uni: héllo ✓'`);
  });
  it('strict mode rejects invalid headers like the proxy', () => {
    expect(() => out({ url: U, headers: [{ key: 'X-Nl', value: 'a\nb' }] })).toThrow(/line break/);
    expect(buildCurl(out({ url: U, headers: [{ key: 'X-Nl', value: 'a\nb' }] }, true), { multiline: false })).toBe(`curl --location '${U}' --header 'X-Nl: a\nb'`);
  });
});

describe('bodies', () => {
  it('raw JSON containing single quotes, with automatic Content-Type', () => {
    expect(curl({ method: 'POST', url: U, body: { mode: 'raw', rawType: 'json', raw: `{"msg":"it's ok"}` } })).toBe(
      `curl --location --request POST '${U}' --header 'Content-Type: application/json' --data-raw '{"msg":"it'\\''s ok"}'`,
    );
  });
  it('urlencoded uses --data-urlencode with pre-encoded names and skips disabled fields', () => {
    expect(
      curl({ method: 'POST', url: U, body: { mode: 'urlencoded', urlencoded: [{ key: 'a b', value: 'c&d=e' }, { key: 'off', value: '1', enabled: false }] } }),
    ).toBe(`curl --location --request POST '${U}' --data-urlencode 'a%20b=c&d=e'`);
  });
  it('form-data uses quoted --form values', () => {
    expect(curl({ method: 'POST', url: U, body: { mode: 'formdata', formdata: [{ key: 'f', value: '@not-a-file' }, { key: 'q', value: 'say "x";type=y' }] } })).toBe(
      `curl --location --request POST '${U}' --form 'f="@not-a-file"' --form 'q="say \\"x\\";type=y"'`,
    );
  });
});

describe('auth', () => {
  it('Bearer -> Authorization header', () => {
    expect(curl({ url: U, auth: { type: 'bearer', token: 'dummy-token-1' } })).toBe(`curl --location '${U}' --header 'Authorization: Bearer dummy-token-1'`);
  });
  it('Basic -> --user', () => {
    expect(curl({ url: U, auth: { type: 'basic', username: 'u', password: "p'w" } })).toBe(`curl --location '${U}' --user 'u:p'\\''w'`);
  });
  it('API key header and query (encoded)', () => {
    expect(curl({ url: U, auth: { type: 'apikey', key: 'X-Key', value: 'k', in: 'header' } })).toBe(`curl --location '${U}' --header 'X-Key: k'`);
    expect(curl({ url: `${U}?z=1`, auth: { type: 'apikey', key: 'api key', value: 'a&b', in: 'query' } })).toBe(`curl --location '${U}?z=1&api%20key=a%26b'`);
  });
  it('explicit Authorization header wins over auth settings (same as the proxy)', () => {
    expect(curl({ url: U, headers: [{ key: 'Authorization', value: 'Custom x' }], auth: { type: 'bearer', token: 't' } })).toBe(
      `curl --location '${U}' --header 'Authorization: Custom x'`,
    );
  });
});

describe('resolved vs raw variables and masking', () => {
  const map = buildVarMap({ environment: [{ key: 'base', value: 'http://127.0.0.1:9' }, { key: 'tok', value: 'dummy-secret-123', type: 'secret' }] });
  const input: OutgoingInput = {
    method: 'POST',
    url: '{{base}}/p?t={{tok}}',
    headers: [{ key: 'X-T', value: 'v-{{tok}}' }],
    auth: { type: 'bearer', token: '{{tok}}' },
    body: { mode: 'raw', rawType: 'text', raw: 'body {{tok}}' },
  };
  const resolved = () => buildOutgoing(resolveRequest(input, map).request, { lenientUrl: true });
  const raw = () => buildOutgoing(input, { lenientUrl: true });

  it('raw mode keeps {{variables}} (lenient URL)', () => {
    const r = raw();
    expect(r.urlValid).toBe(false);
    expect(buildCurl(r, { multiline: false })).toBe(
      `curl --location --globoff --request POST '{{base}}/p?t={{tok}}' --header 'X-T: v-{{tok}}' --header 'Authorization: Bearer {{tok}}' --header 'Content-Type: text/plain' --data-raw 'body {{tok}}'`,
    );
    // credentials that are variable refs are not masked
    expect(buildCurlDetailed(r, { mask: { credentials: true } }).masked).toBe(false);
  });
  it('resolved mode, unmasked = runnable', () => {
    expect(buildCurl(resolved(), { multiline: false })).toBe(
      `curl --location --request POST 'http://127.0.0.1:9/p?t=dummy-secret-123' --header 'X-T: v-dummy-secret-123' --header 'Authorization: Bearer dummy-secret-123' --header 'Content-Type: text/plain' --data-raw 'body dummy-secret-123'`,
    );
  });
  it('resolved mode, masked: secret values and credentials -> <REDACTED>', () => {
    const r = buildCurlDetailed(resolved(), { multiline: false, mask: { secrets: ['dummy-secret-123'], credentials: true } });
    expect(r.masked).toBe(true);
    expect(r.command).not.toContain('dummy-secret-123');
    expect(r.command).toBe(
      `curl --location --request POST 'http://127.0.0.1:9/p?t=${REDACTED}' --header 'X-T: v-${REDACTED}' --header 'Authorization: Bearer ${REDACTED}' --header 'Content-Type: text/plain' --data-raw 'body ${REDACTED}'`,
    );
  });
  it('masks Basic password, API key value in header and query', () => {
    const b = buildCurl(out({ url: U, auth: { type: 'basic', username: 'u', password: 'dummy-pass' } }), { multiline: false, mask: { credentials: true } });
    expect(b).toBe(`curl --location '${U}' --user 'u:${REDACTED}'`);
    const h = buildCurl(out({ url: U, auth: { type: 'apikey', key: 'X-Key', value: 'dummy-key', in: 'header' } }), { multiline: false, mask: { credentials: true } });
    expect(h).toBe(`curl --location '${U}' --header 'X-Key: ${REDACTED}'`);
    const qy = buildCurl(out({ url: U, auth: { type: 'apikey', key: 'k', value: 'dummy-key', in: 'query' } }), { multiline: false, mask: { credentials: true } });
    expect(qy).toBe(`curl --location '${U}?k=${REDACTED}'`);
  });
});

describe('shells and line modes', () => {
  const req: OutgoingInput = { method: 'POST', url: `${U}?a=1`, headers: [{ key: 'X-A', value: `it's "q" 50%` }], body: { mode: 'raw', rawType: 'json', raw: '{"a":1}' } };
  it('bash multi-line uses backslash continuations', () => {
    expect(buildCurl(out(req))).toBe(
      `curl --location --request POST '${U}?a=1' \\\n  --header 'X-A: it'\\''s "q" 50%' \\\n  --header 'Content-Type: application/json' \\\n  --data-raw '{"a":1}'`,
    );
  });
  it('CMD uses curl, caret continuations and caret quoting', () => {
    const c = buildCurl(out(req), { shell: 'cmd' });
    expect(c.startsWith(`curl --location --request POST ^"http://127.0.0.1:9/p?a=1^" ^\n  --header ^"X-A: it's \\^"q\\^" 50^%^"`)).toBe(true);
    expect(c).toContain(`--data-raw ^"^{\\^"a\\^":1^}^"`);
  });
  it('PowerShell uses curl.exe, backtick continuations and single quotes', () => {
    const c = buildCurl(out(req), { shell: 'powershell' });
    expect(c).toBe(
      `curl.exe --location --request POST '${U}?a=1' \`\n  --header 'X-A: it''s "q" 50%' \`\n  --header 'Content-Type: application/json' \`\n  --data-raw '{"a":1}'`,
    );
    expect(buildCurl(out(req), { shell: 'powershell', multiline: false })).not.toContain('\n');
  });
  it('extra flags (CORS preflight style)', () => {
    expect(buildCurl(out({ method: 'OPTIONS', url: U, headers: [{ key: 'Origin', value: 'http://o' }] }), { flags: ['-i'], location: false, multiline: false })).toBe(
      `curl -i --request OPTIONS '${U}' --header 'Origin: http://o'`,
    );
  });
});

describe('golden file: full matrix', () => {
  it('matches tests/fixtures/curl/matrix.txt', async () => {
    const cases: [string, OutgoingInput][] = [
      ['get-query', { url: `${U}?q=hello world&n=1` }],
      ['post-json', { method: 'POST', url: U, body: { mode: 'raw', rawType: 'json', raw: '{\n  "name": "O\'Brien",\n  "emoji": "✓"\n}' } }],
      ['put-xml', { method: 'PUT', url: U, body: { mode: 'raw', rawType: 'xml', raw: '<a b="1">$x `y`</a>' } }],
      ['patch-urlencoded', { method: 'PATCH', url: U, body: { mode: 'urlencoded', urlencoded: [{ key: 'k', value: 'v 1' }, { key: 'x', value: 'y' }] } }],
      ['delete-formdata', { method: 'DELETE', url: U, body: { mode: 'formdata', formdata: [{ key: 'f', value: 'v' }] } }],
      ['options-bearer', { method: 'OPTIONS', url: U, auth: { type: 'bearer', token: 'dummy-token' } }],
      ['head-basic', { method: 'HEAD', url: U, auth: { type: 'basic', username: 'user', password: 'dummy-pass' } }],
      ['apikey-query', { url: U, auth: { type: 'apikey', key: 'api_key', value: 'dummy key', in: 'query' } }],
    ];
    const lines: string[] = [];
    for (const [name, c] of cases) {
      for (const shell of ['bash', 'cmd', 'powershell'] as const) {
        for (const multiline of [true, false]) {
          lines.push(`### ${name} ${shell} ${multiline ? 'multi' : 'single'}`, buildCurl(out(c), { shell, multiline }), '');
        }
      }
    }
    await expect(lines.join('\n')).toMatchFileSnapshot('./fixtures/curl/matrix.txt');
  });
});

describe('cors helper shared with the UI', () => {
  it('non-safelisted headers from outgoing headers', () => {
    const o = out({ method: 'POST', url: U, headers: [{ key: 'X-A', value: '1' }, { key: 'Accept', value: 'x' }], auth: { type: 'bearer', token: 't' }, body: { mode: 'raw', rawType: 'json', raw: '{}' } });
    expect(nonSafelistedHeaders(o.headers)).toEqual(['authorization', 'content-type', 'x-a']);
  });
});
