import { Router, type NextFunction, type Request, type Response } from 'express';
import type { ImportUploadFile } from '../../../../shared/litedba.js';
import { HttpError } from '../../../fsutil.js';
import type { LiteDbaJsonStore } from '../../storage/jsonStore.js';
import { applyPlan } from './apply.js';
import { parseProject } from './parse.js';
import { buildPlan, toPublicPlan } from './plan.js';
import { readInput, type Limits, LIMITS } from './readInput.js';

const wrap = (fn: (req: Request, res: Response) => Promise<void>) => (req: Request, res: Response, next: NextFunction) => void fn(req, res).catch(next);

function planFrom(store: LiteDbaJsonStore, files: unknown, limits: Limits) {
  const input = readInput(files as ImportUploadFile[], limits);
  return buildPlan(store, input.projects.map(parseProject), input.ignored);
}

/**
 * POST /preview { files }                     -> plan (no writes)
 * POST /commit  { files, planHash, include }  -> per-project results
 * The commit recomputes the plan from the same files; a different hash means the data changed since the preview.
 */
export function importRoutes(store: LiteDbaJsonStore, limits: Limits = LIMITS): Router {
  const r = Router();
  r.post(
    '/preview',
    wrap(async (req, res) => {
      res.json(toPublicPlan(planFrom(store, req.body?.files, limits)));
    }),
  );
  r.post(
    '/commit',
    wrap(async (req, res) => {
      const { files, planHash, include } = req.body ?? {};
      if (typeof planHash !== 'string' || !Array.isArray(include) || !include.every((x) => typeof x === 'string')) {
        throw new HttpError(400, 'Body must be { files, planHash, include: string[] }.');
      }
      const plan = planFrom(store, files, limits);
      if (plan.planHash !== planHash) throw new HttpError(409, 'Data changed since the preview. Please preview again.');
      res.json({ results: await applyPlan(store, plan, include) });
    }),
  );
  return r;
}
