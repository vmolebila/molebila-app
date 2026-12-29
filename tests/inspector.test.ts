import { rmSync } from 'node:fs';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { workspaceTmp } from './tmpDir.js';
import { createApp } from '../server/app.js';
import { inspectorRouter } from '../server/inspector/router.js';
import { InspectorStore } from '../server/inspector/store.js';
import {
  baseErrorFilters,
  buildOverviewBody,
  buildQuery,
  buildSearchBody,
  dashboardRange,
  fieldsFromMapping,
  groupMessages,
  normalizeMessage,
  flatten,
  normalizeSearch,
  validateCluster,
  type ClusterConfig,
} from '../shared/inspector.js';

const temps: string[] = [];
afterEach(() => {
  for (const d of temps.splice(0)) rmSync(d, { recursive: true, force: true });
});

const cluster: ClusterConfig = {
  id: 'prod',
  name: 'Prod',
  url: 'http://127.0.0.1:9200',
  username: 'u',
  index: 'logs-*',
  timeField: '@timestamp',
  levelField: 'level',
  levelWithin: 12,
  errorValues: ['ERROR', 'error'],
  serviceField: 'service',
  services: [],
  messageField: 'message',
  groupField: 'message.keyword',
};

describe('inspector shared', () => {
  it('validates clusters and rejects URLs with credentials', () => {
    expect(validateCluster({ id: 'a', name: 'A', url: 'https://os.example.com:9200/' })).toMatchObject({ ok: true, cluster: { url: 'https://os.example.com:9200', messageField: 'message' } });
    expect(validateCluster({ id: 'a', name: 'A', url: 'https://u:p@os.example.com' }).ok).toBe(false);
    expect(validateCluster({ id: 'a', name: 'A', url: 'file:///etc/passwd' }).ok).toBe(false);
    expect(validateCluster({ id: 'a', name: 'A', url: 'http://x', index: '../_all' }).ok).toBe(false);
    expect(validateCluster({ id: 'a', name: 'A', url: 'http://x', levelField: 'a b' }).ok).toBe(false);
  });

  it('level and service fields are optional: errors are then matched in the message', () => {
    const v = validateCluster({ id: 'a', name: 'A', url: 'http://x', levelField: '', serviceField: '', errorValues: ['ERROR', 'Exception'] });
    if (!v.ok) throw new Error(v.error);
    expect(baseErrorFilters(v.cluster)).toEqual([{ field: 'message', op: 'in_head', values: ['ERROR', 'Exception'], within: 12 }]);
    const q = JSON.stringify(buildQuery(v.cluster, 1, 2, baseErrorFilters(v.cluster)));
    expect(q).toContain('"span_first":{"match":{"span_term":{"message":"error"}},"end":12}');
    expect(validateCluster({ id: 'a', name: 'A', url: 'http://x', levelWithin: 0 }).ok).toBe(false);
    expect(validateCluster({ id: 'a', name: 'A', url: 'http://x', serviceField: '', services: ['x'] }).ok).toBe(false);
    expect(validateCluster({ id: 'a', name: 'A', url: 'http://x', serviceField: 'a b' })).toMatchObject({ ok: false, error: expect.stringContaining('"a b"') });
  });

  it('dashboard range is 7 local days including today', () => {
    const now = Date.UTC(2025, 0, 10, 20, 0, 0); // 11 Jan 03:00 in +07:00
    const r = dashboardRange(now, 420);
    expect(r.to).toBe(now);
    expect(new Date(r.from).toISOString()).toBe('2025-01-04T17:00:00.000Z'); // 5 Jan 00:00 +07:00
  });

  it('overview body counts errors per day and groups by the group field', () => {
    const body = buildOverviewBody({ ...cluster, services: ['a', 'b'] }, { from: 1, to: 2 }, 420) as any;
    expect(body.size).toBe(0);
    expect(body.aggs.trend.date_histogram).toMatchObject({ field: '@timestamp', calendar_interval: 'day', time_zone: '+07:00', min_doc_count: 0 });
    expect(body.aggs.groups.terms.field).toBe('message.keyword');
    const filters = JSON.stringify(body.query.bool.filter);
    expect(filters).toContain('"level":"ERROR"');
    expect(filters).toContain('"service":"b"');
  });

  it('builds filters, query string and sort', () => {
    const q = buildQuery(cluster, 1, 2, [{ field: 'a', op: 'is', value: 'x' }, { field: 'b', op: 'is_not', value: 'y' }, { field: 'c', op: 'not_exists' }], ' timeout ') as any;
    expect(q.bool.filter).toHaveLength(2);
    expect(q.bool.must_not).toHaveLength(2);
    expect(q.bool.must[0].query_string.query).toBe('timeout');
    const n = normalizeSearch({ from: 1, to: 2, page: 2, size: 50, sort: { field: 'level', order: 'asc' } });
    if (!n.ok) throw new Error(n.error);
    const body = buildSearchBody(cluster, n.req) as any;
    expect(body.from).toBe(50);
    expect(body.sort[0].level.order).toBe('asc');
  });

  it('rejects bad search input', () => {
    expect(normalizeSearch({ from: 5, to: 1 }).ok).toBe(false);
    expect(normalizeSearch({ from: 1, to: 2, page: 200, size: 200 }).ok).toBe(false);
    expect(normalizeSearch({ from: 1, to: 2, sort: { field: 'a b', order: 'asc' } }).ok).toBe(false);
    expect(normalizeSearch({ from: 1, to: 2, filters: [{ field: 'a;b', op: 'is', value: 'x' }] }).ok).toBe(false);
  });

  it('flattens documents and lists mapping fields', () => {
    expect(flatten({ a: { b: 1 }, c: [1, 2], d: 'x' })).toEqual({ 'a.b': 1, c: [1, 2], d: 'x' });
    expect(fieldsFromMapping({ i: { mappings: { properties: { message: { type: 'text', fields: { keyword: { type: 'keyword' } } }, k8s: { properties: { pod: { type: 'keyword' } } } } } } })).toEqual(['k8s.pod', 'message', 'message.keyword']);
  });
});

/** Mock OpenSearch: records calls and answers with canned bodies. */
function mockOs() {
  const calls: { url: string; init: RequestInit }[] = [];
  const fetchImpl = async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    const body = JSON.parse(String(init.body ?? 'null'));
    if (url.includes('/_mapping')) return Response.json({ 'logs-1': { mappings: { properties: { message: { type: 'text' }, level: { type: 'keyword' } } } } });
    if (body?.aggs?.services) {
      return Response.json({ hits: { total: { value: 0, relation: 'eq' }, hits: [] }, aggregations: { services: { buckets: [{ key: 'orders', doc_count: 5 }, { key: 'billing', doc_count: 1 }], sum_other_doc_count: 2 } } });
    }
    if (body?.aggs) {
      const day = 86_400_000;
      const from = body.aggs.trend.date_histogram.extended_bounds.min;
      return Response.json({
        hits: { total: { value: 6, relation: 'eq' }, hits: [] },
        aggregations: {
          trend: { buckets: [0, 1, 2].map((i) => ({ key: from + i * day, doc_count: i * 2 })) },
          groups: { buckets: [{ key: 'boom', doc_count: 4 }, { key: 'bang', doc_count: 1 }], sum_other_doc_count: 1 },
        },
      });
    }
    return Response.json({ hits: { total: { value: 10000, relation: 'gte' }, hits: [{ _id: '1', _index: 'logs-1', _source: { message: 'hi', k8s: { pod: 'p1' } } }] } });
  };
  return { calls, fetchImpl };
}

async function setup() {
  const dir = workspaceTmp('inspector-');
  temps.push(dir);
  const store = new InspectorStore(dir);
  const mock = mockOs();
  const app = express();
  app.use(express.json());
  app.use('/api/inspector', inspectorRouter(store, mock.fetchImpl));
  const http = request(app);
  await http.put('/api/inspector/clusters').send({ clusters: [{ id: 'prod', name: 'Prod', url: 'http://127.0.0.1:9200', username: 'u', password: 's3cret' }] }).expect(200);
  return { http, mock, dir };
}

describe('/api/inspector', () => {
  it('stores the password encrypted and never returns it', async () => {
    const { http, dir } = await setup();
    const list = await http.get('/api/inspector/clusters');
    expect(list.body.clusters[0]).toMatchObject({ id: 'prod', hasPassword: true, messageField: 'message' });
    expect(JSON.stringify(list.body)).not.toContain('s3cret');
    expect(readFileSync(path.join(dir, 'clusters.json'), 'utf8')).not.toContain('s3cret');
    // blank password keeps it, null removes it
    await http.put('/api/inspector/clusters').send({ clusters: [{ id: 'prod', name: 'Prod', url: 'http://127.0.0.1:9200' }] }).expect(200);
    expect((await http.get('/api/inspector/clusters')).body.clusters[0].hasPassword).toBe(true);
    await http.put('/api/inspector/clusters').send({ clusters: [{ id: 'prod', name: 'Prod', url: 'http://127.0.0.1:9200', password: null }] }).expect(200);
    expect((await http.get('/api/inspector/clusters')).body.clusters[0].hasPassword).toBe(false);
  });

  it('rejects invalid cluster input', async () => {
    const { http } = await setup();
    const r = await http.put('/api/inspector/clusters').send({ clusters: [{ id: 'x', name: 'X', url: 'ftp://nope' }] });
    expect(r.status).toBe(400);
    expect((await http.get('/api/inspector/clusters')).body.clusters).toHaveLength(1);
  });

  it('overview returns a 7-day style trend, groups and filters for Discover', async () => {
    const { http, mock } = await setup();
    const r = await http.get('/api/inspector/prod/overview?tz=420');
    expect(r.status).toBe(200);
    expect(r.body.total).toBe(6);
    expect(r.body.trend.map((b: { count: number }) => b.count)).toEqual([0, 2, 4]);
    expect(r.body.trend[0].to).toBe(r.body.trend[1].from);
    expect(r.body.groups).toEqual([{ key: 'boom', count: 4 }, { key: 'bang', count: 1 }]);
    expect(r.body.otherCount).toBe(1);
    expect(r.body.baseFilters[0]).toMatchObject({ field: 'level', op: 'in' });
    expect(r.body.services).toEqual([{ key: 'orders', count: 5 }, { key: 'billing', count: 1 }]);
    expect(r.body.servicesOther).toBe(2);
    const call = mock.calls.find((c) => String(c.init.body).includes('date_histogram'))!;
    expect(call.url).toBe('http://127.0.0.1:9200/logs-*/_search?ignore_unavailable=true&allow_no_indices=true');
    expect((call.init.headers as Record<string, string>).Authorization).toBe(`Basic ${Buffer.from('u:s3cret').toString('base64')}`);
  });

  it('search flattens hits and reports capped totals', async () => {
    const { http } = await setup();
    const r = await http.post('/api/inspector/prod/search').send({ from: 1, to: 2, q: 'x', filters: [{ field: 'level', op: 'is', value: 'ERROR' }] });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ total: 10000, totalRelation: 'gte', hits: [{ id: '1', doc: { message: 'hi', 'k8s.pod': 'p1' } }] });
    expect((await http.post('/api/inspector/prod/search').send({ from: 9, to: 1 })).status).toBe(400);
  });

  it('lists fields and returns 404 for an unknown cluster', async () => {
    const { http } = await setup();
    expect((await http.get('/api/inspector/prod/fields')).body.fields).toEqual(['level', 'message']);
    expect((await http.get('/api/inspector/nope/fields')).status).toBe(404);
    expect((await http.get('/api/inspector/BAD ID/fields')).status).toBe(400);
  });

  it('is mounted in the single-user app', async () => {
    const root = workspaceTmp('inspector-app-');
    temps.push(root);
    const r = await request(createApp({ dataDir: path.join(root, 'collections') }).app).get('/api/inspector/clusters');
    expect(r.status).toBe(200);
    expect(r.body.clusters).toEqual([]);
  });
});

describe('message grouping', () => {
  const a = '--2026-12-21 10:22:17.643 ERROR [noncis-loyalty-service, traceId=, spanId=] 1 --- [  AsyncThread-1] .a.i.SimpleAsyncUncaughtExceptionHandler :  Unexpected exception occurred invoking async method: public void svc.processNewMemberCampaign(long,java.lang.String,long)';
  it('strips the head of a Spring Boot line', () => {
    const n = normalizeMessage(a);
    expect(n.key).toBe('Unexpected exception occurred invoking async method: public void svc.processNewMemberCampaign(long,java.lang.String,long)');
    expect(n.phrase.startsWith('Unexpected exception occurred invoking async method:')).toBe(true);
  });
  it('groups the same error with different timestamps, ids and numbers', () => {
    const b = a.replace('10:22:17.643', '11:00:00.001');
    const c = '--2026-12-21 10:22:18.000 ERROR [x, traceId=ab12, spanId=] 1 --- [t-2] a.B : User 4711 not found';
    const d = '--2026-12-21 10:22:19.000 ERROR [x, traceId=ab12, spanId=] 1 --- [t-2] a.B : User 99 not found';
    const g = groupMessages([a, b, c, d, d]);
    expect(g.groups.map((x) => [x.key, x.count])).toEqual([['User <n> not found', 3], [normalizeMessage(a).key, 2]]);
    expect(g.groups[0].phrase).toBe('User');
  });
});

describe('overview fallbacks', () => {
  it('uses <field>.keyword for services and groups message text when the group field is empty', async () => {
    const dir = workspaceTmp('inspector-fb-');
    temps.push(dir);
    const store = new InspectorStore(dir);
    const msg = (t: string) => ({ _source: { message: `--2026-12-21 10:22:17.643 ERROR [svc, traceId=, spanId=] 1 --- [t-1] a.B : ${t}` } });
    const fetchImpl = async (_url: string, init: RequestInit) => {
      const body = JSON.parse(String(init.body));
      if (body.aggs?.services) {
        const f = body.aggs.services.terms.field;
        return Response.json({ aggregations: { services: { buckets: f === 'container_name.keyword' ? [{ key: 'orders', doc_count: 3 }] : [], sum_other_doc_count: 0 } } });
      }
      if (body.aggs) {
        return Response.json({ hits: { total: { value: 3, relation: 'eq' } }, aggregations: { trend: { buckets: [] }, groups: { buckets: [], sum_other_doc_count: 0 } } });
      }
      return Response.json({ hits: { hits: [msg('User 1 failed'), msg('User 2 failed'), msg('Disk full')] } });
    };
    const app = express();
    app.use(express.json());
    app.use('/api/inspector', inspectorRouter(store, fetchImpl));
    const http = request(app);
    await http.put('/api/inspector/clusters').send({ clusters: [{ id: 'p', name: 'P', url: 'http://127.0.0.1:9200', serviceField: 'container_name' }] }).expect(200);
    const r = await http.get('/api/inspector/p/overview');
    expect(r.status).toBe(200);
    expect(r.body.services).toEqual([{ key: 'orders', count: 3 }]);
    expect(r.body.servicesField).toBe('container_name.keyword');
    expect(r.body.groups.map((g: { key: string; count: number }) => [g.key, g.count])).toEqual([['User <n> failed', 2], ['Disk full', 1]]);
    expect(r.body.sampled).toBe(3);
  });
});
