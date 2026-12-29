import { Router, type NextFunction, type Request, type Response } from 'express';
import { HttpError } from '../fsutil.js';
import { isId, type StructureKind } from '../../shared/task.js';
import type { BitbucketSync } from './bitbucket/sync.js';
import type { JiraSync } from './jira/sync.js';
import type { TaskSync } from './sync.js';
import type { TaskStore } from './store.js';

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

const idParam = (v: unknown, what = 'id'): string => {
  if (!isId(v)) throw new HttpError(400, `Invalid ${what}.`);
  return v;
};

const KINDS: StructureKind[] = ['projects', 'folders', 'lists'];
const kindParam = (v: unknown): StructureKind => {
  if (!KINDS.includes(v as StructureKind)) throw new HttpError(404, 'Not found.');
  return v as StructureKind;
};

export interface TaskRouterDeps {
  jira: JiraSync;
  bitbucket: BitbucketSync;
  sync: TaskSync;
}

export function taskRouter(store: TaskStore, deps: TaskRouterDeps): Router {
  const r = Router();

  r.get('/bootstrap', wrap(async (_req, res) => void res.json(await store.bootstrap())));

  r.post('/tasks', wrap(async (req, res) => void res.status(201).json(await store.createTask(req.body))));
  r.patch('/tasks/:id', wrap(async (req, res) => void res.json(await store.updateTask(idParam(req.params.id), req.body))));
  r.delete('/tasks/:id', wrap(async (req, res) => void res.json(await store.deleteTask(idParam(req.params.id)))));
  r.post('/tasks/:id/move', wrap(async (req, res) => void res.json(await store.moveTask(idParam(req.params.id), req.body))));

  r.post('/tasks/:id/comments', wrap(async (req, res) => {
    const author = res.locals.userId ? String(res.locals.userId) : undefined;
    res.status(201).json(await store.addComment(idParam(req.params.id), req.body?.body, author));
  }));
  r.patch('/tasks/:id/comments/:cid', wrap(async (req, res) => {
    res.json(await store.updateComment(idParam(req.params.id), idParam(req.params.cid, 'comment id'), req.body?.body));
  }));
  r.delete('/tasks/:id/comments/:cid', wrap(async (req, res) => {
    await store.deleteComment(idParam(req.params.id), idParam(req.params.cid, 'comment id'));
    res.json({ ok: true });
  }));

  r.post('/structure/:kind', wrap(async (req, res) => void res.status(201).json(await store.createStructure(kindParam(req.params.kind), req.body))));
  r.patch('/structure/:kind/:id', wrap(async (req, res) => void res.json(await store.updateStructure(kindParam(req.params.kind), idParam(req.params.id), req.body))));
  r.delete('/structure/:kind/:id', wrap(async (req, res) => void res.json(await store.deleteStructure(kindParam(req.params.kind), idParam(req.params.id)))));

  r.put('/statuses', wrap(async (req, res) => void res.json({ statuses: await store.putStatuses(req.body?.statuses, req.body?.replacements) })));

  r.get('/settings', wrap(async (_req, res) => void res.json((await store.bootstrap()).settings)));
  r.put('/settings', wrap(async (req, res) => void res.json(await store.putSettings(req.body))));

  r.get('/notifications', wrap(async (_req, res) => void res.json(await store.listNotifications())));
  r.post('/notifications/read', wrap(async (req, res) => {
    const ids = req.body?.ids;
    if (ids !== 'all' && !(Array.isArray(ids) && ids.every(isId))) throw new HttpError(400, 'ids must be "all" or a list of ids.');
    res.json({ unread: await store.markRead(ids) });
  }));
  r.delete('/notifications', wrap(async (_req, res) => {
    await store.clearNotifications();
    res.json({ ok: true });
  }));
  r.post('/reminders/check', wrap(async (req, res) => void res.json(await store.checkReminders(req.body?.today))));

  // Jira (read-only sync)
  r.post('/jira/test', wrap(async (_req, res) => void res.json(await deps.jira.test())));
  r.post('/jira/sync', wrap(async (_req, res) => void res.json(await deps.jira.run())));
  r.post('/bitbucket/test', wrap(async (_req, res) => void res.json(await deps.bitbucket.test())));
  r.get('/bitbucket/repos', wrap(async (_req, res) => void res.json({ repos: await deps.bitbucket.repos() })));
  r.post('/sync', wrap(async (_req, res) => void res.json(await deps.sync.run())));
  r.get('/jira/tasks/:id/comments', wrap(async (req, res) => void res.json(await deps.jira.comments(idParam(req.params.id)))));

  // The single-user app has no shared error handler, so answer with JSON here (same shape as the other routers).
  r.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    if ((err as { type?: string })?.type) return next(err);
    console.error('[molebila] task route error', (err as Error)?.message);
    res.status(500).json({ error: 'Internal error while accessing tasks.' });
  });

  return r;
}
