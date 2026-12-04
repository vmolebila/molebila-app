export interface CodeReviewSettings {
  reposRoot: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  model: string;
  systemPrompt: string;
}

export interface RepoEntry {
  name: string;
  path: string;
  currentBranch: string;
}

export type FileChangeStatus = 'A' | 'M' | 'D' | 'R' | 'C' | 'T' | 'U';

export interface FileChange {
  path: string;
  oldPath?: string;
  status: FileChangeStatus;
  additions: number;
  deletions: number;
  patch: string;
}

export interface DiffCompareResult {
  repoPath: string;
  sourceBranch: string;
  destinationBranch: string;
  files: FileChange[];
  totalAdditions: number;
  totalDeletions: number;
}

export interface CodeReviewResult {
  summary: string;
  model: string;
  createdAt: string;
  filesReviewed: number;
  diffTruncated: boolean;
}

export const DEFAULT_SYSTEM_PROMPT = `You are a senior software engineer performing a thorough code review on a git diff.
Analyze the changes and provide a clear, structured Markdown review covering:
1. **Summary** — Brief overview of what changed.
2. **Potential Bugs & Logic Issues** — Edge cases, null/undefined handling, race conditions, or broken assumptions.
3. **Security & Data Integrity** — Injection risks, auth/permission gaps, exposed secrets, or unsafe parsing.
4. **Performance & Maintainability** — Unnecessary work, duplication, unclear naming, or missing error handling.
5. **Actionable Recommendations** — Concrete fixes referencing exact file paths and symbols.`;

/** Normalize an OpenAI-compatible base URL (e.g. 9router `http://localhost:20128/v1`). */
export function normalizeOpenAIBaseUrl(raw: string): string {
  let u = raw.trim().replace(/\/+$/, '');
  u = u.replace(/\/chat\/completions$/i, '');
  u = u.replace(/\/models$/i, '');
  return u.replace(/\/+$/, '');
}

/** Parse `git diff --numstat` + `git diff --patch --no-color` into structured per-file changes. */
export function parseUnifiedDiff(patchText: string, numstatText: string): FileChange[] {
  const stats = new Map<string, { additions: number; deletions: number }>();
  for (const line of numstatText.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const parts = line.split('\t');
    if (parts.length < 3) continue;
    const add = parts[0] === '-' ? 0 : Number.parseInt(parts[0], 10) || 0;
    const del = parts[1] === '-' ? 0 : Number.parseInt(parts[1], 10) || 0;
    const rawPath = parts.slice(2).join('\t').trim();
    // Handle rename format in numstat like `old => new` or `{old => new}`
    const normalized = rawPath.replace(/\{([^{}]*?)\s*=>\s*([^{}]*?)\}/g, '$2');
    const arrowIdx = normalized.indexOf(' => ');
    const finalPath = arrowIdx !== -1 ? normalized.slice(arrowIdx + 4).trim() : normalized;
    stats.set(finalPath, { additions: add, deletions: del });
  }

  const files: FileChange[] = [];
  const chunks = patchText.split(/^diff --git /m).filter((c) => c.trim().length > 0);

  for (const chunk of chunks) {
    const fullChunk = `diff --git ${chunk}`;
    const lines = fullChunk.split(/\r?\n/);
    const header = lines[0] ?? '';

    let oldPath: string | undefined;
    let newPath = '';
    let status: FileChangeStatus = 'M';

    for (const l of lines.slice(1, 8)) {
      if (l.startsWith('new file mode')) status = 'A';
      else if (l.startsWith('deleted file mode')) status = 'D';
      else if (l.startsWith('rename from ')) {
        status = 'R';
        oldPath = l.slice('rename from '.length).trim();
      } else if (l.startsWith('rename to ')) {
        newPath = l.slice('rename to '.length).trim();
      } else if (l.startsWith('--- a/')) {
        oldPath = oldPath ?? l.slice(6).trim();
      } else if (l.startsWith('+++ b/')) {
        newPath = l.slice(6).trim();
      }
    }

    if (!newPath) {
      if (status === 'D' && oldPath) {
        newPath = oldPath;
      } else {
        const m = /^diff --git a\/(.+?) b\/(.+)$/.exec(header);
        newPath = m ? m[2] : header.slice('diff --git '.length).trim();
      }
    }

    const st = stats.get(newPath) ?? countPatchLines(lines);
    files.push({
      path: newPath,
      oldPath: oldPath && oldPath !== newPath ? oldPath : undefined,
      status,
      additions: st.additions,
      deletions: st.deletions,
      patch: fullChunk,
    });
  }

  return files;
}

function countPatchLines(lines: string[]): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const l of lines) {
    if (l.startsWith('+++') || l.startsWith('---')) continue;
    if (l.startsWith('+')) additions++;
    else if (l.startsWith('-')) deletions++;
  }
  return { additions, deletions };
}
