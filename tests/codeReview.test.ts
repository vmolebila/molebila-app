import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { normalizeOpenAIBaseUrl, parseUnifiedDiff } from '../shared/codeReview';
import { createApp } from '../server/app';

const execFileAsync = promisify(execFile);
const temps: string[] = [];

async function makeTmpApp() {
  const root = await mkdtemp(path.join(os.tmpdir(), 'molebila-cr-'));
  temps.push(root);
  return { root, ...createApp({ dataDir: path.join(root, 'collections') }) };
}

async function git(cwd: string, args: string[]) {
  await execFileAsync('git', args, { cwd });
}

afterEach(async () => {
  await Promise.all(temps.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

describe('shared/codeReview helpers', () => {
  it('normalizes OpenAI-compatible base URLs', () => {
    expect(normalizeOpenAIBaseUrl('http://localhost:20128/v1/')).toBe('http://localhost:20128/v1');
    expect(normalizeOpenAIBaseUrl('http://localhost:20128/v1/chat/completions')).toBe('http://localhost:20128/v1');
    expect(normalizeOpenAIBaseUrl('http://localhost:20128/v1/models')).toBe('http://localhost:20128/v1');
  });

  it('parses unified diff and numstat into per-file changes', () => {
    const numstat = '2\t1\tsrc/app.ts\n3\t0\tsrc/new.ts\n';
    const patch = [
      'diff --git a/src/app.ts b/src/app.ts',
      'index 1111111..2222222 100644',
      '--- a/src/app.ts',
      '+++ b/src/app.ts',
      '@@ -1,2 +1,3 @@',
      '-const a = 1;',
      '+const a = 2;',
      '+const b = 3;',
      'diff --git a/src/new.ts b/src/new.ts',
      'new file mode 100644',
      'index 0000000..3333333',
      '--- /dev/null',
      '+++ b/src/new.ts',
      '@@ -0,0 +1,3 @@',
      '+export const x = 1;',
      '+export const y = 2;',
      '+export const z = 3;',
    ].join('\n');

    const files = parseUnifiedDiff(patch, numstat);
    expect(files).toHaveLength(2);
    expect(files[0]).toMatchObject({ path: 'src/app.ts', status: 'M', additions: 2, deletions: 1 });
    expect(files[1]).toMatchObject({ path: 'src/new.ts', status: 'A', additions: 3, deletions: 0 });
  });
});

describe('Code Review API (settings + git compare)', () => {
  it('saves encrypted API key and scans/compares git branches', async () => {
    const { app, root } = await makeTmpApp();

    // 1. Update settings with API key
    const reposRoot = path.join(root, 'repos');
    const repoDir = path.join(reposRoot, 'demo-service');
    await mkdir(repoDir, { recursive: true });

    const putRes = await request(app)
      .put('/api/code-review/settings')
      .send({
        reposRoot,
        baseUrl: 'http://localhost:20128/v1/chat/completions',
        apiKey: 'sk-9router-secret-1234',
        model: 'kr/claude-sonnet-4.5',
      })
      .expect(200);

    expect(putRes.body.baseUrl).toBe('http://localhost:20128/v1');
    expect(putRes.body.hasApiKey).toBe(true);
    expect(putRes.body.apiKeyMasked).toBe('sk-9••••1234');
    expect(putRes.body.model).toBe('kr/claude-sonnet-4.5');

    // Verify API key is encrypted on disk
    const settingsOnDisk = await readFile(path.join(root, 'code-review', 'settings.json'), 'utf8');
    expect(settingsOnDisk).not.toContain('sk-9router-secret-1234');
    expect(settingsOnDisk).toContain('"__enc": 1');

    // 2. Create real git repo with main & feature/login branches
    await git(repoDir, ['init', '-b', 'main']);
    await git(repoDir, ['config', 'user.email', 'dev@example.com']);
    await git(repoDir, ['config', 'user.name', 'Dev']);
    await writeFile(path.join(repoDir, 'index.ts'), 'export const v = 1;\n', 'utf8');
    await git(repoDir, ['add', '.']);
    await git(repoDir, ['commit', '-m', 'init']);

    await git(repoDir, ['checkout', '-b', 'feature/login']);
    await writeFile(path.join(repoDir, 'index.ts'), 'export const v = 2;\nexport const auth = true;\n', 'utf8');
    await writeFile(path.join(repoDir, 'login.ts'), 'export function login() { return true; }\n', 'utf8');
    await git(repoDir, ['add', '.']);
    await git(repoDir, ['commit', '-m', 'add login']);

    // 3. List repos from configured reposRoot
    const reposRes = await request(app).get('/api/code-review/repos').expect(200);
    expect(reposRes.body.repos).toHaveLength(1);
    expect(reposRes.body.repos[0]).toMatchObject({ name: 'demo-service', currentBranch: 'feature/login' });

    // 4. Get branches (auto-detects currentBranch)
    const brRes = await request(app)
      .get(`/api/code-review/branches?repo=${encodeURIComponent(repoDir)}`)
      .expect(200);
    expect(brRes.body.currentBranch).toBe('feature/login');
    expect(brRes.body.branches).toContain('main');
    expect(brRes.body.branches).toContain('feature/login');

    // 5. Compare branches
    const cmpRes = await request(app)
      .get(
        `/api/code-review/compare?repo=${encodeURIComponent(repoDir)}&source=feature/login&destination=main`,
      )
      .expect(200);
    expect(cmpRes.body.files).toHaveLength(2);
    expect(cmpRes.body.totalAdditions).toBe(3);
    expect(cmpRes.body.totalDeletions).toBe(1);

    // 6. Partial settings updates preserve the other tab's saved settings
    const onlyRepo = await request(app)
      .put('/api/code-review/settings')
      .send({ reposRoot: path.join(root, 'repos') })
      .expect(200);
    expect(onlyRepo.body.baseUrl).toBe('http://localhost:20128/v1');
    expect(onlyRepo.body.hasApiKey).toBe(true);
    expect(onlyRepo.body.model).toBe('kr/claude-sonnet-4.5');

    const getAfter = await request(app).get('/api/code-review/settings').expect(200);
    expect(getAfter.body).toMatchObject({
      reposRoot: path.join(root, 'repos'),
      baseUrl: 'http://localhost:20128/v1',
      hasApiKey: true,
      apiKeyMasked: 'sk-9••••1234',
      model: 'kr/claude-sonnet-4.5',
    });
  });
});
