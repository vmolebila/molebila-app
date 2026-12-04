import { execFile } from 'node:child_process';
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { Router, type NextFunction, type Request, type Response } from 'express';
import {
  DEFAULT_SYSTEM_PROMPT,
  normalizeOpenAIBaseUrl,
  parseUnifiedDiff,
  type CodeReviewResult,
  type CodeReviewSettings,
  type DiffCompareResult,
  type RepoEntry,
} from '../shared/codeReview.js';
import { atomicWriteJson, HttpError } from './fsutil.js';

const execFileAsync = promisify(execFile);
const MAX_GIT_BUFFER = 20 * 1024 * 1024;
const MAX_DIFF_CHARS_FOR_LLM = 120_000;

interface EncryptedPayload {
  __enc: 1;
  iv: string;
  tag: string;
  data: string;
}

interface StoredSettings {
  reposRoot: string;
  baseUrl: string;
  apiKey: EncryptedPayload | string;
  model: string;
  systemPrompt: string;
}

function isEncryptedPayload(v: unknown): v is EncryptedPayload {
  return Boolean(v && typeof v === 'object' && (v as EncryptedPayload).__enc === 1);
}

function encryptString(plain: string, key: Buffer): EncryptedPayload {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return {
    __enc: 1,
    iv: iv.toString('base64'),
    tag: cipher.getAuthTag().toString('base64'),
    data: enc.toString('base64'),
  };
}

function decryptString(payload: EncryptedPayload | string, key: Buffer): string {
  if (typeof payload === 'string') return payload;
  const decipher = createDecipheriv('aes-256-gcm', key, Buffer.from(payload.iv, 'base64'));
  decipher.setAuthTag(Buffer.from(payload.tag, 'base64'));
  return Buffer.concat([decipher.update(Buffer.from(payload.data, 'base64')), decipher.final()]).toString('utf8');
}

function maskKey(k: string): string {
  if (!k) return '';
  if (k.length <= 8) return '••••••••';
  return `${k.slice(0, 4)}••••${k.slice(-4)}`;
}

export function expandHome(p: string): string {
  const trimmed = p.trim();
  if (trimmed === '~') return os.homedir();
  if (trimmed.startsWith('~/') || trimmed.startsWith('~\\')) {
    return path.join(os.homedir(), trimmed.slice(2));
  }
  return trimmed;
}

function assertSafeRef(ref: string, label: string): string {
  const clean = ref.trim();
  if (!clean || clean.startsWith('-') || /[\0\r\n\s]/.test(clean) || clean.includes('..')) {
    throw new HttpError(400, `Invalid ${label}.`);
  }
  return clean;
}

async function runGit(cwd: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd, maxBuffer: MAX_GIT_BUFFER });
    return stdout;
  } catch (e: unknown) {
    const err = e as { stderr?: string; message?: string };
    throw new HttpError(400, (err.stderr || err.message || 'Git command failed').trim());
  }
}

async function isGitRepo(dirPath: string): Promise<boolean> {
  try {
    const st = await stat(path.join(dirPath, '.git'));
    return st.isDirectory() || st.isFile();
  } catch {
    return false;
  }
}

export async function listRepositories(rootInput: string): Promise<RepoEntry[]> {
  const resolvedRoot = path.resolve(expandHome(rootInput || process.cwd()));
  let entries: string[];
  try {
    entries = await readdir(resolvedRoot);
  } catch (e: unknown) {
    if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
      throw new HttpError(404, `Repositories folder not found: ${resolvedRoot}`);
    }
    throw new HttpError(400, `Cannot read folder: ${(e as Error).message}`);
  }

  const candidatePaths: { name: string; fullPath: string }[] = [];
  if (await isGitRepo(resolvedRoot)) {
    candidatePaths.push({ name: path.basename(resolvedRoot), fullPath: resolvedRoot });
  }

  for (const name of entries) {
    if (name.startsWith('.')) continue;
    const fullPath = path.join(resolvedRoot, name);
    try {
      const st = await stat(fullPath);
      if (st.isDirectory() && (await isGitRepo(fullPath))) {
        candidatePaths.push({ name, fullPath });
      }
    } catch {
      /* ignore unreadable entries */
    }
  }

  const repos: RepoEntry[] = await Promise.all(
    candidatePaths.map(async (c) => {
      let currentBranch = 'HEAD';
      try {
        currentBranch = (await runGit(c.fullPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim() || 'HEAD';
      } catch {
        /* empty repo with no commits yet */
      }
      return { name: c.name, path: c.fullPath, currentBranch };
    }),
  );

  return repos.sort((a, b) => a.name.localeCompare(b.name));
}

export async function getRepoBranches(repoPathInput: string): Promise<{ currentBranch: string; branches: string[] }> {
  const repoPath = path.resolve(expandHome(repoPathInput));
  if (!(await isGitRepo(repoPath))) {
    throw new HttpError(400, `Not a git repository: ${repoPath}`);
  }
  const currentBranch = (await runGit(repoPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim();
  const raw = await runGit(repoPath, ['for-each-ref', '--format=%(refname:short)', 'refs/heads', 'refs/remotes']);
  const seen = new Set<string>();
  const branches: string[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const b = line.trim();
    if (!b || b.endsWith('/HEAD')) continue;
    if (!seen.has(b)) {
      seen.add(b);
      branches.push(b);
    }
  }
  if (currentBranch && currentBranch !== 'HEAD' && !seen.has(currentBranch)) {
    branches.unshift(currentBranch);
  }
  return { currentBranch, branches };
}

export async function compareGitBranches(
  repoPathInput: string,
  sourceInput: string,
  destinationInput: string,
): Promise<DiffCompareResult> {
  const repoPath = path.resolve(expandHome(repoPathInput));
  if (!(await isGitRepo(repoPath))) {
    throw new HttpError(400, `Not a git repository: ${repoPath}`);
  }
  const sourceBranch = assertSafeRef(sourceInput, 'source branch');
  const destinationBranch = assertSafeRef(destinationInput, 'destination branch');

  // Verify both refs exist
  await runGit(repoPath, ['rev-parse', '--verify', `${sourceBranch}^{commit}`]);
  await runGit(repoPath, ['rev-parse', '--verify', `${destinationBranch}^{commit}`]);

  // Prefer three-dot merge-base diff (PR style), fall back to two-dot if unrelated histories
  let range = `${destinationBranch}...${sourceBranch}`;
  try {
    await runGit(repoPath, ['merge-base', destinationBranch, sourceBranch]);
  } catch {
    range = `${destinationBranch}..${sourceBranch}`;
  }

  const [numstat, patch] = await Promise.all([
    runGit(repoPath, ['diff', '--numstat', range]),
    runGit(repoPath, ['diff', '--patch', '--no-color', range]),
  ]);

  const files = parseUnifiedDiff(patch, numstat);
  const totalAdditions = files.reduce((sum, f) => sum + f.additions, 0);
  const totalDeletions = files.reduce((sum, f) => sum + f.deletions, 0);

  return {
    repoPath,
    sourceBranch,
    destinationBranch,
    files,
    totalAdditions,
    totalDeletions,
  };
}

export async function pickFolderDialog(defaultPathInput?: string): Promise<{ cancelled: boolean; path?: string }> {
  let startDir: string | undefined;
  if (defaultPathInput?.trim()) {
    const resolved = path.resolve(expandHome(defaultPathInput));
    try {
      const st = await stat(resolved);
      if (st.isDirectory()) startDir = resolved;
    } catch {
      /* ignore non-existent default */
    }
  }

  if (process.platform === 'darwin') {
    const script = startDir
      ? [
          'on run argv',
          '  set startDir to POSIX file (item 1 of argv)',
          '  try',
          '    set chosen to choose folder with prompt "Select Repositories Folder" default location startDir',
          '  on error number -128',
          '    return "__CANCELLED__"',
          '  end try',
          '  return POSIX path of chosen',
          'end run',
        ].join('\n')
      : [
          'try',
          '  set chosen to choose folder with prompt "Select Repositories Folder"',
          'on error number -128',
          '  return "__CANCELLED__"',
          'end try',
          'return POSIX path of chosen',
        ].join('\n');

    try {
      const args = ['-e', script, ...(startDir ? [startDir] : [])];
      const { stdout } = await execFileAsync('osascript', args, { timeout: 120_000 });
      const out = stdout.trim();
      if (!out || out === '__CANCELLED__') return { cancelled: true };
      return { cancelled: false, path: out.length > 1 && out.endsWith('/') ? out.slice(0, -1) : out };
    } catch (e: unknown) {
      throw new HttpError(500, `Failed to open Finder: ${(e as Error).message}`);
    }
  }

  if (process.platform === 'win32') {
    const ps = [
      'Add-Type -AssemblyName System.Windows.Forms',
      '$d = New-Object System.Windows.Forms.FolderBrowserDialog',
      '$d.Description = "Select Repositories Folder"',
      startDir ? `$d.SelectedPath = '${startDir.replace(/'/g, "''")}'` : '',
      'if ($d.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $d.SelectedPath }',
    ]
      .filter(Boolean)
      .join('; ');
    try {
      const { stdout } = await execFileAsync('powershell', ['-NoProfile', '-STA', '-Command', ps], { timeout: 120_000 });
      const out = stdout.trim();
      if (!out) return { cancelled: true };
      return { cancelled: false, path: out };
    } catch (e: unknown) {
      throw new HttpError(500, `Failed to open Explorer: ${(e as Error).message}`);
    }
  }

  // Linux (zenity)
  try {
    const args = ['--file-selection', '--directory', '--title=Select Repositories Folder'];
    if (startDir) args.push(`--filename=${startDir}/`);
    const { stdout } = await execFileAsync('zenity', args, { timeout: 120_000 });
    const out = stdout.trim();
    if (!out) return { cancelled: true };
    return { cancelled: false, path: out };
  } catch (e: unknown) {
    const err = e as { code?: number | string; message?: string };
    if (err.code === 1) return { cancelled: true };
    throw new HttpError(501, 'Native folder picker is not available on this OS/environment. Please type the path manually.');
  }
}

export class CodeReviewStore {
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
        /* generate new */
      }
      const key = randomBytes(32);
      await writeFile(keyFile, key.toString('hex'), { encoding: 'utf8', mode: 0o600 });
      return key;
    })();
    return this.keyPromise;
  }

  private defaultSettings(): StoredSettings {
    return {
      reposRoot: path.dirname(process.cwd()),
      baseUrl: 'http://localhost:20128/v1',
      apiKey: '',
      model: '',
      systemPrompt: DEFAULT_SYSTEM_PROMPT,
    };
  }

  async getRawSettings(): Promise<{ reposRoot: string; baseUrl: string; apiKey: string; model: string; systemPrompt: string }> {
    const file = path.join(this.dir, 'settings.json');
    const defaults = this.defaultSettings();
    try {
      const raw = await readFile(file, 'utf8');
      const parsed = JSON.parse(raw) as Partial<StoredSettings>;
      const key = await this.getKey();
      const apiKey = parsed.apiKey
        ? isEncryptedPayload(parsed.apiKey)
          ? decryptString(parsed.apiKey, key)
          : String(parsed.apiKey)
        : '';
      return {
        reposRoot: typeof parsed.reposRoot === 'string' && parsed.reposRoot.trim() ? parsed.reposRoot : defaults.reposRoot,
        baseUrl: typeof parsed.baseUrl === 'string' && parsed.baseUrl.trim() ? normalizeOpenAIBaseUrl(parsed.baseUrl) : defaults.baseUrl,
        apiKey,
        model: typeof parsed.model === 'string' ? parsed.model : '',
        systemPrompt: typeof parsed.systemPrompt === 'string' && parsed.systemPrompt.trim() ? parsed.systemPrompt : defaults.systemPrompt,
      };
    } catch (e: unknown) {
      if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') {
        return { ...defaults, apiKey: '' };
      }
      return { ...defaults, apiKey: '' };
    }
  }

  async getPublicSettings(): Promise<CodeReviewSettings> {
    const s = await this.getRawSettings();
    return {
      reposRoot: s.reposRoot,
      baseUrl: s.baseUrl,
      hasApiKey: Boolean(s.apiKey),
      apiKeyMasked: maskKey(s.apiKey),
      model: s.model,
      systemPrompt: s.systemPrompt,
    };
  }

  async updateSettings(patch: {
    reposRoot?: string;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    systemPrompt?: string;
  }): Promise<CodeReviewSettings> {
    const current = await this.getRawSettings();
    const key = await this.getKey();

    const nextApiKey = patch.clearApiKey
      ? ''
      : typeof patch.apiKey === 'string' && patch.apiKey.trim() !== ''
        ? patch.apiKey.trim()
        : current.apiKey;

    const next: StoredSettings = {
      reposRoot: typeof patch.reposRoot === 'string' && patch.reposRoot.trim() ? patch.reposRoot.trim() : current.reposRoot,
      baseUrl: typeof patch.baseUrl === 'string' && patch.baseUrl.trim() ? normalizeOpenAIBaseUrl(patch.baseUrl) : current.baseUrl,
      apiKey: nextApiKey ? encryptString(nextApiKey, key) : '',
      model: typeof patch.model === 'string' ? patch.model.trim() : current.model,
      systemPrompt:
        typeof patch.systemPrompt === 'string' && patch.systemPrompt.trim()
          ? patch.systemPrompt.trim()
          : current.systemPrompt,
    };

    await atomicWriteJson(path.join(this.dir, 'settings.json'), next);
    return this.getPublicSettings();
  }
}

export async function fetchAvailableModels(baseUrlInput: string, apiKey: string): Promise<string[]> {
  const baseUrl = normalizeOpenAIBaseUrl(baseUrlInput);
  if (!baseUrl) throw new HttpError(400, 'Provider URL is required.');

  const headers: Record<string, string> = { Accept: 'application/json' };
  if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

  let res: globalThis.Response;
  try {
    res = await fetch(`${baseUrl}/models`, { headers, signal: AbortSignal.timeout(15_000) });
  } catch (e: unknown) {
    throw new HttpError(502, `Failed to connect to ${baseUrl}/models: ${(e as Error).message}`);
  }

  const text = await res.text();
  if (!res.ok) {
    throw new HttpError(502, `Provider returned ${res.status}: ${text.slice(0, 300)}`);
  }

  let data: { data?: Array<{ id?: string }>; models?: Array<{ id?: string } | string> };
  try {
    data = JSON.parse(text);
  } catch {
    throw new HttpError(502, 'Provider /models did not return valid JSON.');
  }

  const ids: string[] = [];
  if (Array.isArray(data.data)) {
    for (const item of data.data) {
      if (item?.id) ids.push(String(item.id));
    }
  } else if (Array.isArray(data.models)) {
    for (const item of data.models) {
      if (typeof item === 'string') ids.push(item);
      else if (item?.id) ids.push(String(item.id));
    }
  }
  return [...new Set(ids)].sort();
}

export async function executeLlmReview(
  cfg: { baseUrl: string; apiKey: string; model: string; systemPrompt: string },
  diff: DiffCompareResult,
  customInstructions?: string,
): Promise<CodeReviewResult> {
  const baseUrl = normalizeOpenAIBaseUrl(cfg.baseUrl);
  if (!baseUrl) throw new HttpError(400, 'Provider URL is not configured. Open Settings to configure it.');
  if (!cfg.model) throw new HttpError(400, 'Model / combo is not configured. Open Settings to select a model.');
  if (diff.files.length === 0) {
    return {
      summary: `No file differences found between \`${diff.destinationBranch}\` and \`${diff.sourceBranch}\`.`,
      model: cfg.model,
      createdAt: new Date().toISOString(),
      filesReviewed: 0,
      diffTruncated: false,
    };
  }

  const combinedPatch = diff.files.map((f) => f.patch).join('\n');
  const diffTruncated = combinedPatch.length > MAX_DIFF_CHARS_FOR_LLM;
  const trimmedPatch = diffTruncated ? combinedPatch.slice(0, MAX_DIFF_CHARS_FOR_LLM) : combinedPatch;

  const fileList = diff.files
    .map((f) => `- [${f.status}] ${f.path} (+${f.additions} / -${f.deletions})`)
    .join('\n');

  const userPrompt = [
    `Repository: ${path.basename(diff.repoPath)}`,
    `Comparing: ${diff.sourceBranch} -> ${diff.destinationBranch}`,
    `Changed files (${diff.files.length}, +${diff.totalAdditions} / -${diff.totalDeletions}):`,
    fileList,
    customInstructions?.trim() ? `\nAdditional focus:\n${customInstructions.trim()}` : '',
    `\nGit diff:\n\`\`\`diff\n${trimmedPatch}\n\`\`\``,
    diffTruncated ? '\n(Note: Diff was truncated to fit context limit.)' : '',
  ]
    .filter(Boolean)
    .join('\n');

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (cfg.apiKey) headers.Authorization = `Bearer ${cfg.apiKey}`;

  let res: globalThis.Response;
  try {
    res = await fetch(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: cfg.model,
        messages: [
          { role: 'system', content: cfg.systemPrompt || DEFAULT_SYSTEM_PROMPT },
          { role: 'user', content: userPrompt },
        ],
        temperature: 0.2,
      }),
      signal: AbortSignal.timeout(120_000),
    });
  } catch (e: unknown) {
    throw new HttpError(502, `Failed to reach AI provider (${baseUrl}): ${(e as Error).message}`);
  }

  const rawText = await res.text();
  if (!res.ok) {
    throw new HttpError(502, `AI provider returned ${res.status}: ${rawText.slice(0, 400)}`);
  }

  let parsed: { choices?: Array<{ message?: { content?: string } }>; model?: string };
  try {
    parsed = JSON.parse(rawText);
  } catch {
    throw new HttpError(502, 'AI provider returned invalid JSON.');
  }

  const content = parsed.choices?.[0]?.message?.content;
  if (!content) {
    throw new HttpError(502, 'AI provider returned an empty review response.');
  }

  return {
    summary: content,
    model: parsed.model || cfg.model,
    createdAt: new Date().toISOString(),
    filesReviewed: diff.files.length,
    diffTruncated,
  };
}

const wrap =
  (fn: (req: Request, res: Response) => Promise<void>) =>
  (req: Request, res: Response, next: NextFunction) =>
    fn(req, res).catch(next);

export function codeReviewRouter(store: CodeReviewStore): Router {
  const r = Router();

  r.get('/settings', wrap(async (_req, res) => {
    res.json(await store.getPublicSettings());
  }));

  r.put('/settings', wrap(async (req, res) => {
    const updated = await store.updateSettings(req.body ?? {});
    res.json(updated);
  }));

  r.post('/pick-folder', wrap(async (req, res) => {
    const defaultPath = typeof req.body?.defaultPath === 'string' ? req.body.defaultPath : undefined;
    res.json(await pickFolderDialog(defaultPath));
  }));

  r.get('/repos', wrap(async (req, res) => {
    const settings = await store.getRawSettings();
    const root = typeof req.query.root === 'string' && req.query.root.trim() ? req.query.root : settings.reposRoot;
    const repos = await listRepositories(root);
    res.json({ root: path.resolve(expandHome(root)), repos });
  }));

  r.get('/branches', wrap(async (req, res) => {
    const repo = String(req.query.repo ?? '').trim();
    if (!repo) throw new HttpError(400, 'Query parameter "repo" is required.');
    res.json(await getRepoBranches(repo));
  }));

  r.get('/compare', wrap(async (req, res) => {
    const repo = String(req.query.repo ?? '').trim();
    const source = String(req.query.source ?? '').trim();
    const destination = String(req.query.destination ?? '').trim();
    if (!repo || !source || !destination) {
      throw new HttpError(400, 'Query parameters "repo", "source", and "destination" are required.');
    }
    res.json(await compareGitBranches(repo, source, destination));
  }));

  r.post('/models', wrap(async (req, res) => {
    const saved = await store.getRawSettings();
    const baseUrl = typeof req.body?.baseUrl === 'string' && req.body.baseUrl.trim() ? req.body.baseUrl : saved.baseUrl;
    const apiKey = typeof req.body?.apiKey === 'string' && req.body.apiKey.trim() ? req.body.apiKey.trim() : saved.apiKey;
    const models = await fetchAvailableModels(baseUrl, apiKey);
    res.json({ models });
  }));

  r.post('/review', wrap(async (req, res) => {
    const repo = String(req.body?.repoPath ?? '').trim();
    const source = String(req.body?.sourceBranch ?? '').trim();
    const destination = String(req.body?.destinationBranch ?? '').trim();
    const customInstructions = typeof req.body?.customInstructions === 'string' ? req.body.customInstructions : undefined;
    if (!repo || !source || !destination) {
      throw new HttpError(400, 'Repository, source branch, and destination branch are required.');
    }
    const diff = await compareGitBranches(repo, source, destination);
    const settings = await store.getRawSettings();
    const review = await executeLlmReview(settings, diff, customInstructions);
    res.json({ review, diff });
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
