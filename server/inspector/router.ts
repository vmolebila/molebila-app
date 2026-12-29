import { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../fsutil.js';
import {
  baseErrorFilters,
  buildOverviewBody,
  buildSampleBody,
  buildServicesBody,
  groupMessages,
  buildSearchBody,
  dashboardRange,
  fieldsFromMapping,
  flatten,
  isClusterId,
  normalizeSearch,
  type ClusterConfig,
  type ErrorGroup,
  type FieldsResult,
  type OverviewResult,
  type SearchResult,
} from '../../shared/inspector.js';
import { OpenSearch, type FetchLike } from './opensearch.js';
import type { InspectorStore } from './store.js';

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

const idParam = (v: unknown): string => {
  if (!isClusterId(v)) throw new HttpError(400, 'Invalid cluster id.');
  return v;
};

type ServicesOutcome = { d: any; field: string } | { error: string } | null;

/** Errors per service. Tries the field as given, then `<field>.keyword` (text fields cannot be aggregated). */
async function loadServices(os: OpenSearch, cluster: ClusterConfig, range: { from: number; to: number }): Promise<ServicesOutcome> {
  const candidates = [cluster.serviceField, ...(cluster.serviceField.endsWith('.keyword') ? [] : [`${cluster.serviceField}.keyword`])];
  let error = 'Cannot load services.';
  let first: ServicesOutcome = null;
  for (const field of candidates) {
    try {
      const d = await os.search(buildServicesBody({ ...cluster, serviceField: field }, range));
      if ((d?.aggregations?.services?.buckets ?? []).length > 0) return { d, field };
      first ??= { d, field };
    } catch (e) {
      if (e instanceof HttpError) error = e.message;
    }
  }
  return first ?? { error };
}

function serviceFields(svc: ServicesOutcome, total: number): Pick<OverviewResult, 'services' | 'servicesOther' | 'servicesError' | 'servicesField'> {
  if (!svc) return {};
  if ('error' in svc) return { servicesError: svc.error };
  const agg = svc.d?.aggregations?.services;
  const services = ((agg?.buckets ?? []) as { key: unknown; doc_count: number }[]).map((b) => ({ key: String(b.key), count: b.doc_count }));
  if (services.length === 0 && total > 0) return { servicesError: `No service name found in field "${svc.field}" for these ${total} errors. Check the Service field in Clusters.` };
  return { services, servicesOther: Number(agg?.sum_other_doc_count ?? 0), servicesField: svc.field };
}

export function inspectorRouter(store: InspectorStore, fetchImpl?: FetchLike): Router {
  const r = Router();

  const client = async (id: string) => {
    const { cluster, password } = await store.connection(id);
    return { cluster, os: new OpenSearch(cluster, password, fetchImpl) };
  };

  r.get('/clusters', wrap(async (_req, res) => void res.json({ clusters: await store.list() })));
  r.put('/clusters', wrap(async (req, res) => void res.json({ clusters: await store.save(req.body?.clusters) })));

  r.get('/:id/overview', wrap(async (req, res) => {
    const { cluster, os } = await client(idParam(req.params.id));
    const tz = Number(req.query.tz ?? 0);
    const offset = Number.isFinite(tz) && Math.abs(tz) <= 14 * 60 ? Math.trunc(tz) : 0;
    const range = dashboardRange(Date.now(), offset);
    const total0 = os.search(buildOverviewBody(cluster, range, offset));
    // The service widget is optional: a wrong service field must not break the rest of the dashboard.
    const servicesCall = cluster.serviceField ? loadServices(os, cluster, range) : Promise.resolve(null);
    const [data, svc] = await Promise.all([total0, servicesCall]);
    const total = Number(data?.hits?.total?.value ?? data?.hits?.total ?? 0);
    const trend = ((data?.aggregations?.trend?.buckets ?? []) as { key: number; doc_count: number }[]).map((b, i, all) => ({
      from: b.key,
      to: all[i + 1]?.key ?? b.key + 86_400_000,
      count: b.doc_count,
    }));
    let groups = ((data?.aggregations?.groups?.buckets ?? []) as { key: unknown; doc_count: number }[]).map((b) => ({ key: String(b.key), count: b.doc_count }));
    let otherCount = Number(data?.aggregations?.groups?.sum_other_doc_count ?? 0);
    let sampled: number | undefined;
    let groupsError: string | undefined;
    if (groups.length === 0 && total > 0) {
      // No group-by field, or it holds nothing (unmapped, or messages longer than the keyword limit):
      // read the newest errors and group their message text.
      const sample = await os.search(buildSampleBody(cluster, range));
      const messages = ((sample?.hits?.hits ?? []) as any[]).map((h) => String(flatten(h._source)[cluster.messageField] ?? ''));
      if (messages.length > 0 && messages.every((m) => m.trim() === '')) {
        groupsError = `The ${messages.length} newest errors have no value in field "${cluster.messageField}". Open one in Discover to find the right message field.`;
      }
      const g = groupsError ? { groups: [], otherCount: 0 } : groupMessages(messages);
      groups = g.groups;
      sampled = messages.length;
      otherCount = g.otherCount + Math.max(0, total - messages.length);
    }
    const body: OverviewResult = { range, total, trend, groups, otherCount, ...(sampled !== undefined ? { sampled } : {}), ...(groupsError ? { groupsError } : {}), ...serviceFields(svc, total), baseFilters: baseErrorFilters(cluster) };
    res.json(body);
  }));

  r.get('/:id/fields', wrap(async (req, res) => {
    const { cluster, os } = await client(idParam(req.params.id));
    // Some users may not read `_mapping` (or it is huge). Fall back to the keys of the newest documents.
    let fields: string[] = [];
    let mappingError: unknown = null;
    try {
      fields = fieldsFromMapping(await os.mapping());
    } catch (e) {
      mappingError = e;
    }
    if (fields.length === 0) {
      const sample = await os
        .search({ size: 50, sort: [{ [cluster.timeField]: { order: 'desc', unmapped_type: 'date' } }], query: { match_all: {} } })
        .catch((e) => {
          throw mappingError ?? e;
        });
      const set = new Set<string>();
      for (const h of (sample?.hits?.hits ?? []) as any[]) for (const k of Object.keys(flatten(h._source))) set.add(k);
      fields = [...set].sort();
    }
    const body: FieldsResult = { fields };
    res.json(body);
  }));

  r.post('/:id/search', wrap(async (req, res) => {
    const { cluster, os } = await client(idParam(req.params.id));
    const n = normalizeSearch(req.body);
    if (!n.ok) throw new HttpError(400, n.error);
    const data = await os.search(buildSearchBody(cluster, n.req));
    const total = data?.hits?.total;
    const body: SearchResult = {
      total: Number(total?.value ?? total ?? 0),
      totalRelation: total?.relation === 'gte' ? 'gte' : 'eq',
      page: n.req.page,
      size: n.req.size,
      hits: ((data?.hits?.hits ?? []) as any[]).map((h) => ({ id: String(h._id), index: String(h._index), doc: flatten(h._source) })),
    };
    res.json(body);
  }));

  // The single-user app has no shared error handler, so answer with JSON here (same shape as the other routers).
  r.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if ((err as { type?: string })?.type) return next(err);
    console.error('[molebila] inspector route error', (err as Error)?.message);
    res.status(500).json({ error: 'Internal error in Inspector.' });
  });
  return r;
}
