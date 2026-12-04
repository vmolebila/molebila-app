import type { CodeReviewResult, CodeReviewSettings, DiffCompareResult, RepoEntry } from '../../shared/codeReview';

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty */
  }
  if (!res.ok) {
    throw new Error(String(data?.error || `Request failed (${res.status})`));
  }
  return data as T;
}

const jsonInit = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});

const enc = encodeURIComponent;

export const codeReviewApi = {
  getSettings: () => req<CodeReviewSettings>('/api/code-review/settings'),
  updateSettings: (patch: {
    reposRoot?: string;
    baseUrl?: string;
    apiKey?: string;
    clearApiKey?: boolean;
    model?: string;
    systemPrompt?: string;
  }) => req<CodeReviewSettings>('/api/code-review/settings', jsonInit('PUT', patch)),

  pickFolder: (defaultPath?: string) =>
    req<{ cancelled: boolean; path?: string }>('/api/code-review/pick-folder', jsonInit('POST', { defaultPath })),

  listRepos: (root?: string) =>
    req<{ root: string; repos: RepoEntry[] }>(
      root ? `/api/code-review/repos?root=${enc(root)}` : '/api/code-review/repos',
    ),

  getBranches: (repo: string) =>
    req<{ currentBranch: string; branches: string[] }>(`/api/code-review/branches?repo=${enc(repo)}`),

  compareBranches: (repo: string, source: string, destination: string) =>
    req<DiffCompareResult>(
      `/api/code-review/compare?repo=${enc(repo)}&source=${enc(source)}&destination=${enc(destination)}`,
    ),

  fetchModels: (baseUrl?: string, apiKey?: string) =>
    req<{ models: string[] }>('/api/code-review/models', jsonInit('POST', { baseUrl, apiKey })),

  runReview: (payload: {
    repoPath: string;
    sourceBranch: string;
    destinationBranch: string;
    customInstructions?: string;
  }) =>
    req<{ review: CodeReviewResult; diff: DiffCompareResult }>('/api/code-review/review', jsonInit('POST', payload)),
};
