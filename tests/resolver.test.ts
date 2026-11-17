import { describe, expect, it } from 'vitest';
import {
  MAX_DEPTH,
  buildVarMap,
  findVarRefs,
  maskValue,
  previewVar,
  resolveRequest,
  resolveString,
  variableNames,
} from '../shared/resolver';

const env = [
  { key: 'base_url', value: 'http://env.test', enabled: true },
  { key: 'token', value: 'env-token', type: 'secret', enabled: true },
  { key: 'off', value: 'nope', enabled: false },
];
const collection = [
  { key: 'base_url', value: 'http://col.test' },
  { key: 'colOnly', value: 'c' },
  { key: 'shared', value: 'from-collection' },
  { key: 'off', value: 'col-off', disabled: true },
];
const globals = [
  { key: 'base_url', value: 'http://glob.test' },
  { key: 'shared', value: 'from-globals' },
  { key: 'globOnly', value: 'g' },
  { key: 'off', value: 'glob-on' },
];

describe('resolver precedence', () => {
  const map = buildVarMap({ environment: env, collection, globals });
  it('environment > collection > globals', () => {
    expect(resolveString('{{base_url}}', map).value).toBe('http://env.test');
    expect(resolveString('{{shared}}', map).value).toBe('from-collection');
    expect(resolveString('{{globOnly}}|{{colOnly}}', map).value).toBe('g|c');
    expect(map.get('base_url')?.scope).toBe('environment');
  });
  it('disabled variables are ignored (falls through to a lower enabled scope)', () => {
    expect(resolveString('{{off}}', map).value).toBe('glob-on');
    const m2 = buildVarMap({ environment: env });
    const r = resolveString('{{off}}', m2);
    expect(r.value).toBe('{{off}}');
    expect(r.unresolved).toEqual(['off']);
  });
  it('without environment the collection wins over globals', () => {
    expect(resolveString('{{base_url}}', buildVarMap({ collection, globals })).value).toBe('http://col.test');
    expect(resolveString('{{base_url}}', buildVarMap({ globals })).value).toBe('http://glob.test');
  });
  it('unknown variables stay literal and are reported once', () => {
    const r = resolveString('{{a}}/{{ a }}/{{b}}', map);
    expect(r.value).toBe('{{a}}/{{ a }}/{{b}}');
    expect(r.unresolved).toEqual(['a', 'b']);
  });
});

describe('nested references, cycles and depth', () => {
  it('resolves nested refs', () => {
    const map = buildVarMap({ environment: [{ key: 'host', value: '127.0.0.1' }, { key: 'base', value: 'http://{{host}}:1' }, { key: 'path', value: 'v1/{{leaf}}' }, { key: 'leaf', value: 'users' }] });
    expect(resolveString('{{base}}/{{path}}', map).value).toBe('http://127.0.0.1:1/v1/users');
  });
  it('detects cycles and leaves the tag unresolved', () => {
    const map = buildVarMap({ environment: [{ key: 'a', value: 'x{{b}}' }, { key: 'b', value: 'y{{a}}' }, { key: 'self', value: '{{self}}' }] });
    const r = resolveString('{{a}}', map);
    expect(r.cycles).toEqual(['a']);
    expect(r.value).toBe('xy{{a}}');
    expect(resolveString('{{self}}', map).cycles).toEqual(['self']);
  });
  it(`stops at max depth ${MAX_DEPTH}`, () => {
    const chain = Array.from({ length: 15 }, (_, i) => ({ key: `v${i}`, value: i === 14 ? 'end' : `{{v${i + 1}}}` }));
    const map = buildVarMap({ environment: chain });
    const r = resolveString('{{v0}}', map);
    expect(r.tooDeep).toEqual([`v${MAX_DEPTH}`]);
    expect(r.value).toBe(`{{v${MAX_DEPTH}}}`);
    const ok = buildVarMap({ environment: chain.slice(5) }); // v5..v14 = 10 levels
    expect(resolveString('{{v5}}', ok).value).toBe('end');
  });
});

describe('dynamic variables', () => {
  const map = buildVarMap({});
  it('$timestamp, $isoTimestamp, $guid, $randomInt', () => {
    const now = Math.floor(Date.now() / 1000);
    const ts = Number(resolveString('{{$timestamp}}', map).value);
    expect(Math.abs(ts - now)).toBeLessThan(5);
    expect(resolveString('{{$isoTimestamp}}', map).value).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    const g1 = resolveString('{{$guid}}', map).value;
    expect(g1).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(resolveString('{{$guid}}', map).value).not.toBe(g1);
    for (let i = 0; i < 50; i++) {
      const n = Number(resolveString('{{$randomInt}}', map).value);
      expect(Number.isInteger(n) && n >= 0 && n <= 1000).toBe(true);
    }
    expect(resolveString('{{$unknownDynamic}}', map).unresolved).toEqual(['$unknownDynamic']);
  });
});

describe('secret masking and helpers', () => {
  const map = buildVarMap({ environment: env });
  it('marks secrets and masks values', () => {
    expect(map.get('token')?.secret).toBe(true);
    expect(map.get('base_url')?.secret).toBe(false);
    const p = previewVar('token', map);
    expect(p).toMatchObject({ found: true, secret: true });
    expect(maskValue(p.value)).not.toContain('env-token');
    expect(maskValue(p.value)).toMatch(/^•{6,12}$/);
    expect(maskValue('')).toBe('');
    expect(previewVar('missing', map).found).toBe(false);
  });
  it('finds refs with positions', () => {
    expect(findVarRefs('a{{x}}b{{ y }}')).toEqual([
      { start: 1, end: 6, name: 'x' },
      { start: 7, end: 14, name: 'y' },
    ]);
  });
  it('lists names for autocomplete including dynamic ones', () => {
    const names = variableNames(map).map((n) => n.name);
    expect(names.slice(0, 2)).toEqual(['base_url', 'token']);
    expect(names).toContain('$guid');
    expect(names).not.toContain('off');
  });
});

describe('resolveRequest', () => {
  it('resolves every variable-capable field and does not mutate the input', () => {
    const map = buildVarMap({ environment: [{ key: 'b', value: 'http://h' }, { key: 't', value: 'T' }, { key: 'h', value: 'X-Name' }] });
    const input = {
      method: 'POST',
      url: '{{b}}/p?q={{t}}',
      headers: [{ key: '{{h}}', value: 'v-{{t}}' }, { key: 'D', value: '{{t}}', enabled: false }],
      auth: { type: 'bearer', token: '{{t}}', username: '{{t}}', password: '{{t}}', key: '{{h}}', value: '{{t}}' },
      body: { mode: 'raw', raw: '{"t":"{{t}}","m":"{{missing}}"}', urlencoded: [{ key: 'k{{t}}', value: '{{t}}' }], formdata: [{ key: 'f', value: '{{t}}' }] },
    };
    const copy = structuredClone(input);
    const r = resolveRequest(input, map);
    expect(input).toEqual(copy);
    expect(r.request.url).toBe('http://h/p?q=T');
    expect(r.request.headers).toEqual([{ key: 'X-Name', value: 'v-T' }, { key: 'D', value: '{{t}}', enabled: false }]);
    expect(r.request.auth).toMatchObject({ token: 'T', username: 'T', password: 'T', key: 'X-Name', value: 'T' });
    expect(r.request.body.raw).toBe('{"t":"T","m":"{{missing}}"}');
    expect(r.request.body.urlencoded).toEqual([{ key: 'kT', value: 'T' }]);
    expect(r.request.body.formdata).toEqual([{ key: 'f', value: 'T' }]);
    expect(r.unresolved).toEqual(['missing']);
  });
});
