import { createCipheriv, createDecipheriv, createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  normalizeFolderPath,
  slugifyEnv,
  type SecretAuditLog,
  type SecretEnvironment,
  type SecretFolder,
  type SecretItem,
  type SecretProject,
  type SecretProjectSummary,
} from '../shared/secrets.js';
import { atomicWriteJson, HttpError, safeJsonFile } from './fsutil.js';

interface EncryptedPayload {
  __enc: 1;
  iv: string;
  tag: string;
  data: string;
}

const DEFAULT_ENVS: SecretEnvironment[] = [
  { slug: 'dev', name: 'Development' },
  { slug: 'staging', name: 'Staging' },
  { slug: 'prod', name: 'Production' },
];

const MAX_AUDIT_LOGS = 500;
const KEY_RE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/;

function isEncryptedPayload(v: unknown): v is EncryptedPayload {
  return Boolean(v && typeof v === 'object' && (v as EncryptedPayload).__enc === 1);
}

function encryptString(plain: string, key: Buffer): EncryptedPayload {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    __enc: 1,
    iv: iv.toString('base64'),
    tag: tag.toString('base64'),
    data: enc.toString('base64'),
  };
}

function decryptString(payload: EncryptedPayload | string, key: Buffer): string {
  if (typeof payload === 'string') return payload;
  const iv = Buffer.from(payload.iv, 'base64');
  const tag = Buffer.from(payload.tag, 'base64');
  const data = Buffer.from(payload.data, 'base64');
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
}

function nowIso(): string {
  return new Date().toISOString();
}

function sanitizeTags(tags: unknown): string[] {
  if (!Array.isArray(tags)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const t of tags) {
    const clean = String(t ?? '').trim().toLowerCase().slice(0, 32);
    if (clean && !seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

function appendAudit(
  project: SecretProject,
  entry: Omit<SecretAuditLog, 'id' | 'timestamp'>,
): void {
  project.auditLogs.unshift({
    id: randomUUID(),
    timestamp: nowIso(),
    ...entry,
  });
  if (project.auditLogs.length > MAX_AUDIT_LOGS) {
    project.auditLogs.length = MAX_AUDIT_LOGS;
  }
}

export class SecretStore {
  private keyPromise: Promise<Buffer> | null = null;

  constructor(private dir: string) {}

  private async getKey(): Promise<Buffer> {
    if (this.keyPromise) return this.keyPromise;
    this.keyPromise = (async () => {
      const envKey = process.env.SECRET_MANAGER_KEY;
      if (envKey && envKey.trim()) {
        return createHash('sha256').update(envKey.trim()).digest();
      }
      await mkdir(this.dir, { recursive: true });
      const keyFile = path.join(this.dir, '.master.key');
      try {
        const hex = (await readFile(keyFile, 'utf8')).trim();
        if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
      } catch {
        /* generate new key */
      }
      const key = randomBytes(32);
      await writeFile(keyFile, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      return key;
    })();
    return this.keyPromise;
  }

  private async readProject(id: string): Promise<SecretProject> {
    const file = safeJsonFile(this.dir, id);
    let raw: string;
    try {
      raw = await readFile(file, 'utf8');
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new HttpError(404, 'Secret project not found.');
      }
      throw e;
    }
    const parsed = JSON.parse(raw);
    const key = await this.getKey();
    const secrets: SecretItem[] = Array.isArray(parsed.secrets)
      ? parsed.secrets.map((s: Record<string, unknown>) => ({
          ...(s as unknown as SecretItem),
          value: isEncryptedPayload(s.value) ? decryptString(s.value, key) : String(s.value ?? ''),
          history: Array.isArray(s.history)
            ? s.history.map((h: Record<string, unknown>) => ({
                ...(h as unknown as SecretItem['history'][number]),
                value: isEncryptedPayload(h.value) ? decryptString(h.value, key) : String(h.value ?? ''),
              }))
            : [],
        }))
      : [];

    return {
      schemaVersion: 1,
      id: String(parsed.id ?? id),
      name: String(parsed.name ?? 'Untitled Project'),
      description: String(parsed.description ?? ''),
      environments: Array.isArray(parsed.environments) && parsed.environments.length ? parsed.environments : [...DEFAULT_ENVS],
      folders: Array.isArray(parsed.folders) ? parsed.folders : [],
      secrets,
      auditLogs: Array.isArray(parsed.auditLogs) ? parsed.auditLogs : [],
      secretCount: secrets.length,
      createdAt: String(parsed.createdAt ?? nowIso()),
      updatedAt: String(parsed.updatedAt ?? nowIso()),
    };
  }

  private async writeProject(project: SecretProject): Promise<SecretProject> {
    const file = safeJsonFile(this.dir, project.id);
    const key = await this.getKey();
    project.updatedAt = nowIso();
    project.secretCount = project.secrets.length;

    const stored = {
      ...project,
      secrets: project.secrets.map((s) => ({
        ...s,
        value: encryptString(s.value, key),
        history: s.history.map((h) => ({
          ...h,
          value: encryptString(h.value, key),
        })),
      })),
    };
    await atomicWriteJson(file, stored);
    return project;
  }

  async listProjects(): Promise<SecretProjectSummary[]> {
    let entries: string[];
    try {
      entries = await readdir(this.dir);
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
      throw e;
    }
    const summaries: SecretProjectSummary[] = [];
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -5);
      try {
        const p = await this.readProject(id);
        summaries.push({
          id: p.id,
          name: p.name,
          description: p.description,
          environments: p.environments,
          secretCount: p.secrets.length,
          updatedAt: p.updatedAt,
        });
      } catch {
        /* skip corrupted project files */
      }
    }
    return summaries.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getProject(id: string): Promise<SecretProject> {
    return this.readProject(id);
  }

  async createProject(name: string, description = '', actor = 'local-user'): Promise<SecretProject> {
    const cleanName = String(name ?? '').trim();
    if (!cleanName) throw new HttpError(400, 'Project name is required.');
    const ts = nowIso();
    const project: SecretProject = {
      schemaVersion: 1,
      id: randomUUID(),
      name: cleanName.slice(0, 80),
      description: String(description ?? '').trim().slice(0, 300),
      environments: DEFAULT_ENVS.map((e) => ({ ...e })),
      folders: [],
      secrets: [],
      auditLogs: [],
      secretCount: 0,
      createdAt: ts,
      updatedAt: ts,
    };
    appendAudit(project, {
      actor,
      action: 'project.create',
      target: project.name,
      detail: `Created project "${project.name}" with environments: dev, staging, prod`,
    });
    return this.writeProject(project);
  }

  async updateProject(id: string, patch: { name?: string; description?: string }, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(id);
    if (patch.name !== undefined) {
      const clean = String(patch.name).trim();
      if (!clean) throw new HttpError(400, 'Project name cannot be empty.');
      project.name = clean.slice(0, 80);
    }
    if (patch.description !== undefined) {
      project.description = String(patch.description).trim().slice(0, 300);
    }
    appendAudit(project, {
      actor,
      action: 'project.rename',
      target: project.name,
      detail: `Updated project details (${project.name})`,
    });
    return this.writeProject(project);
  }

  async deleteProject(id: string): Promise<void> {
    const file = safeJsonFile(this.dir, id);
    try {
      await readFile(file, 'utf8');
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
        throw new HttpError(404, 'Secret project not found.');
      }
      throw e;
    }
    await rm(file, { force: true });
  }

  async addEnvironment(projectId: string, name: string, rawSlug?: string, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const cleanName = String(name ?? '').trim();
    if (!cleanName) throw new HttpError(400, 'Environment name is required.');
    const slug = slugifyEnv(rawSlug || cleanName);
    if (!slug) throw new HttpError(400, 'Environment slug is invalid.');
    if (project.environments.some((e) => e.slug === slug)) {
      throw new HttpError(409, `Environment "${slug}" already exists.`);
    }
    project.environments.push({ slug, name: cleanName.slice(0, 40) });
    appendAudit(project, {
      actor,
      action: 'env.create',
      environment: slug,
      target: slug,
      detail: `Added environment "${cleanName}" (${slug})`,
    });
    return this.writeProject(project);
  }

  async deleteEnvironment(projectId: string, slug: string, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    if (project.environments.length <= 1) {
      throw new HttpError(400, 'Project must have at least one environment.');
    }
    const idx = project.environments.findIndex((e) => e.slug === slug);
    if (idx === -1) throw new HttpError(404, 'Environment not found.');
    project.environments.splice(idx, 1);
    project.folders = project.folders.filter((f) => f.environment !== slug);
    project.secrets = project.secrets.filter((s) => s.environment !== slug);
    appendAudit(project, {
      actor,
      action: 'env.delete',
      environment: slug,
      target: slug,
      detail: `Deleted environment "${slug}" and its secrets`,
    });
    return this.writeProject(project);
  }

  async createFolder(projectId: string, environment: string, parentPath: string, name: string, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    if (!project.environments.some((e) => e.slug === environment)) {
      throw new HttpError(404, 'Environment not found.');
    }
    const cleanName = String(name ?? '').trim().replace(/\//g, '');
    if (!cleanName || !/^[A-Za-z0-9_.-]{1,64}$/.test(cleanName)) {
      throw new HttpError(400, 'Folder name must be 1-64 characters (letters, numbers, _, -, .).');
    }
    const base = normalizeFolderPath(parentPath || '/');
    const fullPath = base === '/' ? `/${cleanName}` : `${base}/${cleanName}`;
    if (project.folders.some((f) => f.environment === environment && f.path === fullPath)) {
      throw new HttpError(409, `Folder "${fullPath}" already exists.`);
    }
    const folder: SecretFolder = {
      id: randomUUID(),
      name: cleanName,
      path: fullPath,
      environment,
      createdAt: nowIso(),
    };
    project.folders.push(folder);
    appendAudit(project, {
      actor,
      action: 'folder.create',
      environment,
      path: fullPath,
      target: fullPath,
      detail: `Created folder ${fullPath} in ${environment}`,
    });
    return this.writeProject(project);
  }

  async deleteFolder(projectId: string, folderId: string, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const folder = project.folders.find((f) => f.id === folderId);
    if (!folder) throw new HttpError(404, 'Folder not found.');
    const prefix = `${folder.path}/`;
    project.folders = project.folders.filter(
      (f) => !(f.environment === folder.environment && (f.path === folder.path || f.path.startsWith(prefix))),
    );
    project.secrets = project.secrets.filter(
      (s) => !(s.environment === folder.environment && (s.path === folder.path || s.path.startsWith(prefix))),
    );
    appendAudit(project, {
      actor,
      action: 'folder.delete',
      environment: folder.environment,
      path: folder.path,
      target: folder.path,
      detail: `Deleted folder ${folder.path} in ${folder.environment}`,
    });
    return this.writeProject(project);
  }

  async upsertSecret(
    projectId: string,
    input: { environment: string; path?: string; key: string; value: string; comment?: string; tags?: string[] },
    actor = 'local-user',
  ): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    if (!project.environments.some((e) => e.slug === input.environment)) {
      throw new HttpError(404, 'Environment not found.');
    }
    const key = String(input.key ?? '').trim();
    if (!KEY_RE.test(key)) {
      throw new HttpError(400, 'Secret key must start with a letter or _ and contain only A-Z, 0-9, _, -, .');
    }
    const folderPath = normalizeFolderPath(input.path || '/');
    const value = String(input.value ?? '');
    const comment = String(input.comment ?? '').trim().slice(0, 300);
    const tags = sanitizeTags(input.tags);
    const ts = nowIso();

    const existing = project.secrets.find(
      (s) => s.environment === input.environment && s.path === folderPath && s.key === key,
    );
    if (existing) {
      existing.version += 1;
      existing.value = value;
      existing.comment = comment;
      existing.tags = tags;
      existing.updatedAt = ts;
      existing.history.unshift({ version: existing.version, value, comment, updatedAt: ts, actor });
      appendAudit(project, {
        actor,
        action: 'secret.update',
        environment: input.environment,
        path: folderPath,
        target: key,
        detail: `Updated secret ${key} (v${existing.version})`,
      });
    } else {
      const item: SecretItem = {
        id: randomUUID(),
        key,
        value,
        comment,
        tags,
        environment: input.environment,
        path: folderPath,
        version: 1,
        createdAt: ts,
        updatedAt: ts,
        history: [{ version: 1, value, comment, updatedAt: ts, actor }],
      };
      project.secrets.push(item);
      appendAudit(project, {
        actor,
        action: 'secret.create',
        environment: input.environment,
        path: folderPath,
        target: key,
        detail: `Created secret ${key} (v1)`,
      });
    }
    return this.writeProject(project);
  }

  async updateSecret(
    projectId: string,
    secretId: string,
    patch: { key?: string; value?: string; comment?: string; tags?: string[] },
    actor = 'local-user',
  ): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const item = project.secrets.find((s) => s.id === secretId);
    if (!item) throw new HttpError(404, 'Secret not found.');

    const nextKey = patch.key !== undefined ? String(patch.key).trim() : item.key;
    if (!KEY_RE.test(nextKey)) {
      throw new HttpError(400, 'Secret key must start with a letter or _ and contain only A-Z, 0-9, _, -, .');
    }
    if (
      nextKey !== item.key &&
      project.secrets.some((s) => s.id !== secretId && s.environment === item.environment && s.path === item.path && s.key === nextKey)
    ) {
      throw new HttpError(409, `Secret "${nextKey}" already exists in ${item.environment}:${item.path}.`);
    }

    const nextValue = patch.value !== undefined ? String(patch.value) : item.value;
    const nextComment = patch.comment !== undefined ? String(patch.comment).trim().slice(0, 300) : item.comment;
    const nextTags = patch.tags !== undefined ? sanitizeTags(patch.tags) : item.tags;
    const valueChanged = nextValue !== item.value;
    const ts = nowIso();

    item.key = nextKey;
    item.value = nextValue;
    item.comment = nextComment;
    item.tags = nextTags;
    item.updatedAt = ts;

    if (valueChanged) {
      item.version += 1;
      item.history.unshift({ version: item.version, value: nextValue, comment: nextComment, updatedAt: ts, actor });
    }

    appendAudit(project, {
      actor,
      action: 'secret.update',
      environment: item.environment,
      path: item.path,
      target: item.key,
      detail: valueChanged ? `Updated secret ${item.key} (v${item.version})` : `Updated metadata for ${item.key}`,
    });
    return this.writeProject(project);
  }

  async deleteSecret(projectId: string, secretId: string, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const idx = project.secrets.findIndex((s) => s.id === secretId);
    if (idx === -1) throw new HttpError(404, 'Secret not found.');
    const [removed] = project.secrets.splice(idx, 1);
    appendAudit(project, {
      actor,
      action: 'secret.delete',
      environment: removed.environment,
      path: removed.path,
      target: removed.key,
      detail: `Deleted secret ${removed.key}`,
    });
    return this.writeProject(project);
  }

  async rollbackSecret(projectId: string, secretId: string, version: number, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const item = project.secrets.find((s) => s.id === secretId);
    if (!item) throw new HttpError(404, 'Secret not found.');
    const targetVer = item.history.find((h) => h.version === version);
    if (!targetVer) throw new HttpError(404, `Version v${version} not found.`);

    const ts = nowIso();
    item.version += 1;
    item.value = targetVer.value;
    if (targetVer.comment !== undefined) item.comment = targetVer.comment;
    item.updatedAt = ts;
    item.history.unshift({
      version: item.version,
      value: targetVer.value,
      comment: `Rolled back to v${version}`,
      updatedAt: ts,
      actor,
    });

    appendAudit(project, {
      actor,
      action: 'secret.rollback',
      environment: item.environment,
      path: item.path,
      target: item.key,
      detail: `Rolled back ${item.key} from v${item.version - 1} to v${version} (now v${item.version})`,
    });
    return this.writeProject(project);
  }

  async importSecrets(
    projectId: string,
    environment: string,
    folderPathRaw: string,
    entries: { key: string; value: string }[],
    overwrite = true,
    actor = 'local-user',
  ): Promise<{ project: SecretProject; created: number; updated: number; skipped: number }> {
    const project = await this.readProject(projectId);
    if (!project.environments.some((e) => e.slug === environment)) {
      throw new HttpError(404, 'Environment not found.');
    }
    const folderPath = normalizeFolderPath(folderPathRaw || '/');
    let created = 0;
    let updated = 0;
    let skipped = 0;
    const ts = nowIso();

    for (const entry of entries) {
      const key = String(entry.key ?? '').trim();
      if (!KEY_RE.test(key)) {
        skipped++;
        continue;
      }
      const value = String(entry.value ?? '');
      const existing = project.secrets.find(
        (s) => s.environment === environment && s.path === folderPath && s.key === key,
      );
      if (existing) {
        if (!overwrite) {
          skipped++;
          continue;
        }
        if (existing.value !== value) {
          existing.version += 1;
          existing.value = value;
          existing.updatedAt = ts;
          existing.history.unshift({ version: existing.version, value, comment: 'Imported from .env', updatedAt: ts, actor });
        }
        updated++;
      } else {
        project.secrets.push({
          id: randomUUID(),
          key,
          value,
          comment: '',
          tags: [],
          environment,
          path: folderPath,
          version: 1,
          createdAt: ts,
          updatedAt: ts,
          history: [{ version: 1, value, comment: 'Imported from .env', updatedAt: ts, actor }],
        });
        created++;
      }
    }

    appendAudit(project, {
      actor,
      action: 'secret.import',
      environment,
      path: folderPath,
      detail: `Imported .env into ${environment}:${folderPath} (${created} created, ${updated} updated, ${skipped} skipped)`,
    });
    await this.writeProject(project);
    return { project, created, updated, skipped };
  }

  async recordExport(projectId: string, environment: string, folderPathRaw: string, count: number, actor = 'local-user'): Promise<SecretProject> {
    const project = await this.readProject(projectId);
    const folderPath = normalizeFolderPath(folderPathRaw || '/');
    appendAudit(project, {
      actor,
      action: 'secret.export',
      environment,
      path: folderPath,
      detail: `Exported ${count} secret(s) from ${environment}:${folderPath} as .env`,
    });
    return this.writeProject(project);
  }
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

const actorOf = (_req: Request, res: Response) => String(res.locals.userId ?? 'local-user');

export function secretsRouter(store: SecretStore): Router {
  const r = Router();

  r.get('/projects', wrap(async (_req, res) => {
    const projects = await store.listProjects();
    res.json({ projects });
  }));

  r.post('/projects', wrap(async (req, res) => {
    const project = await store.createProject(req.body?.name, req.body?.description, actorOf(req, res));
    res.status(201).json(project);
  }));

  r.get('/projects/:id', wrap(async (req, res) => {
    const project = await store.getProject(String(req.params.id));
    res.json(project);
  }));

  r.patch('/projects/:id', wrap(async (req, res) => {
    const project = await store.updateProject(String(req.params.id), { name: req.body?.name, description: req.body?.description }, actorOf(req, res));
    res.json(project);
  }));

  r.delete('/projects/:id', wrap(async (req, res) => {
    await store.deleteProject(String(req.params.id));
    res.status(204).end();
  }));

  r.post('/projects/:id/environments', wrap(async (req, res) => {
    const project = await store.addEnvironment(String(req.params.id), req.body?.name, req.body?.slug, actorOf(req, res));
    res.status(201).json(project);
  }));

  r.delete('/projects/:id/environments/:slug', wrap(async (req, res) => {
    const project = await store.deleteEnvironment(String(req.params.id), String(req.params.slug), actorOf(req, res));
    res.json(project);
  }));

  r.post('/projects/:id/folders', wrap(async (req, res) => {
    const project = await store.createFolder(
      String(req.params.id),
      String(req.body?.environment ?? ''),
      String(req.body?.parentPath ?? '/'),
      String(req.body?.name ?? ''),
      actorOf(req, res),
    );
    res.status(201).json(project);
  }));

  r.delete('/projects/:id/folders/:folderId', wrap(async (req, res) => {
    const project = await store.deleteFolder(String(req.params.id), String(req.params.folderId), actorOf(req, res));
    res.json(project);
  }));

  r.post('/projects/:id/secrets', wrap(async (req, res) => {
    const project = await store.upsertSecret(String(req.params.id), req.body ?? {}, actorOf(req, res));
    res.status(201).json(project);
  }));

  r.patch('/projects/:id/secrets/:secretId', wrap(async (req, res) => {
    const project = await store.updateSecret(String(req.params.id), String(req.params.secretId), req.body ?? {}, actorOf(req, res));
    res.json(project);
  }));

  r.delete('/projects/:id/secrets/:secretId', wrap(async (req, res) => {
    const project = await store.deleteSecret(String(req.params.id), String(req.params.secretId), actorOf(req, res));
    res.json(project);
  }));

  r.post('/projects/:id/secrets/:secretId/rollback', wrap(async (req, res) => {
    const version = Number(req.body?.version);
    if (!Number.isInteger(version) || version < 1) throw new HttpError(400, 'Invalid version number.');
    const project = await store.rollbackSecret(String(req.params.id), String(req.params.secretId), version, actorOf(req, res));
    res.json(project);
  }));

  r.post('/projects/:id/import', wrap(async (req, res) => {
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const result = await store.importSecrets(
      String(req.params.id),
      String(req.body?.environment ?? ''),
      String(req.body?.path ?? '/'),
      entries,
      req.body?.overwrite !== false,
      actorOf(req, res),
    );
    res.json(result);
  }));

  r.post('/projects/:id/export-log', wrap(async (req, res) => {
    const project = await store.recordExport(
      String(req.params.id),
      String(req.body?.environment ?? ''),
      String(req.body?.path ?? '/'),
      Number(req.body?.count ?? 0),
      actorOf(req, res),
    );
    res.json(project);
  }));

  r.use((err: unknown, _req: Request, res: Response, next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({ error: err.message });
      return;
    }
    next(err);
  });

  return r;
}
