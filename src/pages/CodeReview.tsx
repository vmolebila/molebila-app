import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import {
  DEFAULT_SYSTEM_PROMPT,
  type CodeReviewResult,
  type CodeReviewSettings,
  type DiffCompareResult,
  type FileChange,
  type RepoEntry,
} from '../../shared/codeReview';
import AccountMenu from '../components/AccountMenu';
import { btnGhost, btnPrimary, copyText } from '../components/ui';
import { codeReviewApi } from '../lib/codeReviewApi';

type SidebarSection = 'review' | 'settings';

const STATUS_STYLE: Record<string, { label: string; cls: string }> = {
  A: { label: 'A', cls: 'bg-emerald-500/20 text-emerald-300 border-emerald-500/40' },
  M: { label: 'M', cls: 'bg-amber-500/20 text-amber-300 border-amber-500/40' },
  D: { label: 'D', cls: 'bg-red-500/20 text-red-300 border-red-500/40' },
  R: { label: 'R', cls: 'bg-neon-cyan/20 text-neon-cyan border-neon-cyan/40' },
};

export default function CodeReview() {
  const [section, setSection] = useState<SidebarSection>('review');
  const [settings, setSettings] = useState<CodeReviewSettings | null>(null);
  const [repos, setRepos] = useState<RepoEntry[]>([]);
  const [reposLoading, setReposLoading] = useState(false);

  // Code Review selection state
  const [repoPath, setRepoPath] = useState('');
  const [customRepoMode, setCustomRepoMode] = useState(false);
  const [branches, setBranches] = useState<string[]>([]);
  const [sourceBranch, setSourceBranch] = useState('');
  const [destinationBranch, setDestinationBranch] = useState('');
  const [customInstructions, setCustomInstructions] = useState('');

  // Results & flexible split-view state
  const [diffResult, setDiffResult] = useState<DiffCompareResult | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [showChanges, setShowChanges] = useState(false);
  const [selectedFilePath, setSelectedFilePath] = useState<string | null>(null);
  const [fileFilter, setFileFilter] = useState('');

  const [reviewResult, setReviewResult] = useState<CodeReviewResult | null>(null);
  const [reviewing, setReviewing] = useState(false);
  const [showReview, setShowReview] = useState(false);

  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const notify = useCallback((kind: 'ok' | 'error', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((t) => (t && t.text === text ? null : t)), kind === 'ok' ? 3500 : 6500);
  }, []);

  const loadRepos = useCallback(
    async (rootOverride?: string) => {
      setReposLoading(true);
      try {
        const res = await codeReviewApi.listRepos(rootOverride);
        setRepos(res.repos);
        setRepoPath((prev) => {
          if (prev && res.repos.some((r) => r.path === prev)) return prev;
          return res.repos[0]?.path ?? '';
        });
      } catch (e: unknown) {
        setRepos([]);
        notify('error', (e as Error).message);
      } finally {
        setReposLoading(false);
      }
    },
    [notify],
  );

  useEffect(() => {
    document.title = 'Code Review · molebila';
    (async () => {
      try {
        const s = await codeReviewApi.getSettings();
        setSettings(s);
        await loadRepos(s.reposRoot);
      } catch (e: unknown) {
        notify('error', (e as Error).message);
      }
    })();
  }, [loadRepos, notify]);

  // Auto-load branches & auto-detect current branch when repoPath changes
  useEffect(() => {
    if (!repoPath.trim()) {
      setBranches([]);
      setSourceBranch('');
      setDestinationBranch('');
      return;
    }
    let cancelled = false;
    (async () => {
      try {
        const res = await codeReviewApi.getBranches(repoPath);
        if (cancelled) return;
        setBranches(res.branches);
        const detectedSource = res.currentBranch && res.currentBranch !== 'HEAD' ? res.currentBranch : res.branches[0] ?? '';
        setSourceBranch(detectedSource);
        const preferredDest = ['main', 'master', 'develop', 'dev'].find(
          (b) => res.branches.includes(b) && b !== detectedSource,
        );
        setDestinationBranch(preferredDest ?? res.branches.find((b) => b !== detectedSource) ?? '');
        setDiffResult(null);
        setReviewResult(null);
        setShowChanges(false);
        setShowReview(false);
      } catch (e: unknown) {
        if (!cancelled) {
          setBranches([]);
          notify('error', (e as Error).message);
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [repoPath, notify]);

  // Reset cached diff when branches change
  useEffect(() => {
    setDiffResult(null);
    setSelectedFilePath(null);
  }, [sourceBranch, destinationBranch]);

  const allSelected = Boolean(repoPath.trim() && sourceBranch.trim() && destinationBranch.trim());

  const ensureDiffLoaded = async (): Promise<DiffCompareResult | null> => {
    if (!allSelected) return null;
    if (
      diffResult &&
      diffResult.repoPath === repoPath &&
      diffResult.sourceBranch === sourceBranch &&
      diffResult.destinationBranch === destinationBranch
    ) {
      return diffResult;
    }
    setDiffLoading(true);
    try {
      const res = await codeReviewApi.compareBranches(repoPath, sourceBranch, destinationBranch);
      setDiffResult(res);
      setSelectedFilePath(res.files[0]?.path ?? null);
      return res;
    } catch (e: unknown) {
      notify('error', (e as Error).message);
      return null;
    } finally {
      setDiffLoading(false);
    }
  };

  const handleToggleFileChanges = async () => {
    if (showChanges) {
      setShowChanges(false);
      return;
    }
    const res = await ensureDiffLoaded();
    if (res) setShowChanges(true);
  };

  const handleRunReview = async () => {
    if (!allSelected) return;
    if (!settings?.model) {
      notify('error', 'Model belum dikonfigurasi. Silakan atur URL, API Key, dan Model di menu Settings.');
      setSection('settings');
      return;
    }
    setReviewing(true);
    setShowReview(true);
    try {
      const res = await codeReviewApi.runReview({
        repoPath,
        sourceBranch,
        destinationBranch,
        customInstructions,
      });
      setReviewResult(res.review);
      setDiffResult(res.diff);
      if (!selectedFilePath && res.diff.files[0]) {
        setSelectedFilePath(res.diff.files[0].path);
      }
      notify('ok', `Code review selesai (${res.review.filesReviewed} file)`);
    } catch (e: unknown) {
      notify('error', (e as Error).message);
    } finally {
      setReviewing(false);
    }
  };

  const isSplit = showReview && showChanges;

  return (
    <div className="flex min-h-screen flex-col bg-pm-bg text-pm-text">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center gap-3 border-b border-pm-border bg-pm-panel px-4 py-2.5">
        <Link to="/" className="rounded px-2 py-1 font-mono text-xs text-pm-mute hover:bg-white/10 hover:text-white">
          ← Home
        </Link>
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-neon-violet/15 text-neon-violet">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="18" cy="6" r="3" />
              <circle cx="6" cy="6" r="3" />
              <path d="M6 9v9a3 3 0 0 0 3 3h6" />
              <path d="M18 9v12" />
            </svg>
          </span>
          <h1 className="font-display text-sm font-bold tracking-wider text-white sm:text-base">Code Review</h1>
          {settings?.model ? (
            <span className="hidden rounded border border-neon-cyan/30 bg-neon-cyan/10 px-2 py-0.5 font-mono text-[10px] text-neon-cyan sm:inline">
              {settings.model}
            </span>
          ) : (
            <button
              type="button"
              onClick={() => setSection('settings')}
              className="hidden rounded border border-amber-500/40 bg-amber-500/10 px-2 py-0.5 font-mono text-[10px] text-amber-300 hover:bg-amber-500/20 sm:inline"
            >
              Configure AI Model →
            </button>
          )}
        </div>

        <div className="ml-auto flex items-center gap-2">
          <AccountMenu />
        </div>
      </header>

      {/* Body Split: Sidebar + Main */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Left Sidebar */}
        <aside aria-label="Code Review navigation" className="w-full shrink-0 border-b border-pm-border bg-[#1b1b1b] p-3 md:w-64 md:border-b-0 md:border-r">
          <div className="mb-2 font-mono text-[11px] uppercase tracking-wider text-pm-mute">Navigation</div>
          <nav className="space-y-1">
            <button
              type="button"
              onClick={() => setSection('review')}
              data-testid="nav-review"
              className={`flex w-full items-center gap-2.5 rounded px-3 py-2 text-left text-[13px] font-medium transition ${
                section === 'review'
                  ? 'bg-pm-orange/15 text-white ring-1 ring-pm-orange/50'
                  : 'text-pm-text hover:bg-white/5'
              }`}
            >
              <span aria-hidden="true">⚡</span>
              <span>Code Review</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setSection('settings');
                void codeReviewApi.getSettings().then(setSettings).catch((e: unknown) => notify('error', (e as Error).message));
              }}
              data-testid="nav-settings"
              className={`flex w-full items-center gap-2.5 rounded px-3 py-2 text-left text-[13px] font-medium transition ${
                section === 'settings'
                  ? 'bg-pm-orange/15 text-white ring-1 ring-pm-orange/50'
                  : 'text-pm-text hover:bg-white/5'
              }`}
            >
              <span aria-hidden="true">⚙</span>
              <span>Settings / Pengaturan</span>
            </button>
          </nav>

          {/* Active Config Summary */}
          {settings && (
            <div className="mt-6 rounded-lg border border-pm-border bg-pm-panel/60 p-3 text-xs">
              <div className="font-mono text-[10px] uppercase tracking-wider text-pm-mute">Active Config</div>
              <div className="mt-2 space-y-1.5">
                <div>
                  <span className="text-pm-mute">Repos Root:</span>
                  <div className="truncate font-mono text-[11px] text-white" title={settings.reposRoot}>
                    {settings.reposRoot}
                  </div>
                </div>
                <div>
                  <span className="text-pm-mute">Endpoint:</span>
                  <div className="truncate font-mono text-[11px] text-neon-cyan" title={settings.baseUrl}>
                    {settings.baseUrl}
                  </div>
                </div>
                <div>
                  <span className="text-pm-mute">Model / Combo:</span>
                  <div className="truncate font-mono text-[11px] text-white">
                    {settings.model || <span className="text-amber-300">(not set)</span>}
                  </div>
                </div>
              </div>
            </div>
          )}
        </aside>

        {/* Main Workspace */}
        <main className="min-w-0 flex-1 p-4 sm:p-6">
          {section === 'settings' ? (
            <SettingsView
              settings={settings}
              onSaved={async (updated) => {
                setSettings(updated);
                await loadRepos(updated.reposRoot);
              }}
              notify={notify}
            />
          ) : (
            <div className="mx-auto max-w-[1600px] space-y-4">
              {/* Selector & Action Bar */}
              <section aria-label="Review configuration" className="rounded-lg border border-pm-border bg-pm-panel p-4">
                <div className="grid grid-cols-1 gap-3 md:grid-cols-12">
                  {/* Repository Picker */}
                  <div className="md:col-span-5">
                    <div className="mb-1 flex items-center justify-between">
                      <label htmlFor="repo-select" className="text-xs font-medium text-pm-mute">
                        Repository Folder
                      </label>
                      <div className="flex items-center gap-2 text-[11px]">
                        <button
                          type="button"
                          onClick={() => setCustomRepoMode((m) => !m)}
                          className="text-neon-cyan hover:underline"
                        >
                          {customRepoMode ? 'Use list' : 'Custom path'}
                        </button>
                        <button
                          type="button"
                          onClick={() => void loadRepos(settings?.reposRoot)}
                          className="text-pm-mute hover:text-white"
                          disabled={reposLoading}
                        >
                          {reposLoading ? 'Loading…' : '↻ Refresh'}
                        </button>
                      </div>
                    </div>
                    {customRepoMode ? (
                      <input
                        id="repo-select"
                        type="text"
                        className="pm-input w-full font-mono text-xs"
                        value={repoPath}
                        onChange={(e) => setRepoPath(e.target.value)}
                        placeholder="/path/to/git/repo"
                      />
                    ) : (
                      <select
                        id="repo-select"
                        data-testid="repo-select"
                        className="pm-input w-full font-mono text-xs"
                        value={repoPath}
                        onChange={(e) => setRepoPath(e.target.value)}
                      >
                        <option value="">
                          {reposLoading ? 'Scanning repositories…' : repos.length ? 'Select repository…' : 'No git repos found in root'}
                        </option>
                        {repos.map((r) => (
                          <option key={r.path} value={r.path}>
                            {r.name} ({r.currentBranch})
                          </option>
                        ))}
                      </select>
                    )}
                  </div>

                  {/* Source Branch (auto-detected) */}
                  <div className="md:col-span-3">
                    <label htmlFor="source-branch" className="mb-1 block text-xs font-medium text-pm-mute">
                      Source Branch <span className="text-[10px] text-neon-cyan">(auto-detected)</span>
                    </label>
                    <select
                      id="source-branch"
                      data-testid="source-branch"
                      className="pm-input w-full font-mono text-xs"
                      value={sourceBranch}
                      onChange={(e) => setSourceBranch(e.target.value)}
                      disabled={branches.length === 0}
                    >
                      <option value="">Select source…</option>
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Destination Branch */}
                  <div className="md:col-span-4">
                    <label htmlFor="dest-branch" className="mb-1 block text-xs font-medium text-pm-mute">
                      Destination Branch (Base)
                    </label>
                    <select
                      id="dest-branch"
                      data-testid="dest-branch"
                      className="pm-input w-full font-mono text-xs"
                      value={destinationBranch}
                      onChange={(e) => setDestinationBranch(e.target.value)}
                      disabled={branches.length === 0}
                    >
                      <option value="">Select destination…</option>
                      {branches.map((b) => (
                        <option key={b} value={b}>
                          {b}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {/* Second Row: Custom focus + Review & File Changes buttons */}
                <div className="mt-3 flex flex-wrap items-center gap-2.5 border-t border-pm-border/60 pt-3">
                  <input
                    type="text"
                    value={customInstructions}
                    onChange={(e) => setCustomInstructions(e.target.value)}
                    placeholder="Optional focus (e.g. cek security, race condition, memory leak)…"
                    className="pm-input min-w-[220px] flex-1 text-xs"
                    aria-label="Additional review instructions"
                  />

                  <button
                    type="button"
                    data-testid="toggle-changes-btn"
                    disabled={!allSelected || diffLoading}
                    onClick={() => void handleToggleFileChanges()}
                    className={`${btnGhost} flex items-center gap-1.5 ${
                      showChanges ? 'border-neon-cyan/60 bg-neon-cyan/15 text-neon-cyan' : ''
                    }`}
                  >
                    <span>{diffLoading ? 'Loading Diff…' : showChanges ? 'Hide File Changes' : 'File Changes'}</span>
                    {diffResult && (
                      <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px]">
                        {diffResult.files.length}
                      </span>
                    )}
                  </button>

                  <button
                    type="button"
                    data-testid="run-review-btn"
                    disabled={!allSelected || reviewing}
                    onClick={() => void handleRunReview()}
                    className={btnPrimary}
                  >
                    {reviewing ? 'Reviewing…' : 'Review'}
                  </button>
                </div>
              </section>

              {/* Empty Welcome State */}
              {!showReview && !showChanges && (
                <div className="rounded-xl border border-dashed border-pm-border bg-pm-panel/40 p-10 text-center">
                  <h2 className="font-display text-base font-bold text-white">Ready to Review</h2>
                  <p className="mx-auto mt-2 max-w-xl text-xs leading-relaxed text-pm-mute">
                    Pilih <strong className="text-white">Repository Folder</strong>, <strong className="text-white">Source Branch</strong> (otomatis mendeteksi branch aktif), dan <strong className="text-white">Destination Branch</strong>. Klik <strong className="text-white">File Changes</strong> untuk inspeksi diff, atau klik <strong className="text-pm-orange">Review</strong> untuk menjalankan AI code review.
                  </p>
                </div>
              )}

              {/* Flexible Single or Split View */}
              {(showReview || showChanges) && (
                <div className={`grid grid-cols-1 gap-4 ${isSplit ? 'lg:grid-cols-2' : ''}`}>
                  {/* Review Result Pane */}
                  {showReview && (
                    <section
                      aria-label="Code review result"
                      data-testid="review-result-panel"
                      className="flex min-h-[420px] flex-col rounded-lg border border-pm-border bg-pm-panel"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pm-border px-4 py-2.5">
                        <div className="flex items-center gap-2">
                          <h2 className="text-sm font-semibold text-white">AI Review Result</h2>
                          {reviewResult && (
                            <span className="rounded bg-neon-violet/15 px-2 py-0.5 font-mono text-[10px] text-neon-violet">
                              {reviewResult.model}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2">
                          {reviewResult && (
                            <button
                              type="button"
                              className="rounded px-2 py-1 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                              onClick={() =>
                                void copyText(reviewResult.summary).then((ok) =>
                                  notify(ok ? 'ok' : 'error', ok ? 'Review copied' : 'Clipboard unavailable'),
                                )
                              }
                            >
                              Copy
                            </button>
                          )}
                          <button
                            type="button"
                            className="rounded px-2 py-1 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                            onClick={() => void handleToggleFileChanges()}
                          >
                            {showChanges ? 'Hide Changes' : 'Split with File Changes'}
                          </button>
                        </div>
                      </div>

                      <div className="pm-scroll flex-1 overflow-y-auto p-4 text-[13px] leading-relaxed">
                        {reviewing ? (
                          <div className="space-y-3 py-8 text-center">
                            <div className="mx-auto h-6 w-6 animate-spin rounded-full border-2 border-pm-orange border-t-transparent" />
                            <p className="font-mono text-xs text-pm-mute">
                              Analyzing diff ({sourceBranch} → {destinationBranch}) with {settings?.model}…
                            </p>
                          </div>
                        ) : reviewResult ? (
                          <div className="space-y-3">
                            {reviewResult.diffTruncated && (
                              <div className="rounded border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-200">
                                Diff cukup besar sehingga sebagian dipotong agar sesuai batas konteks model.
                              </div>
                            )}
                            <MarkdownBlock text={reviewResult.summary} />
                          </div>
                        ) : (
                          <p className="py-8 text-center text-xs text-pm-mute">No review output yet.</p>
                        )}
                      </div>
                    </section>
                  )}

                  {/* File Changes Pane */}
                  {showChanges && diffResult && (
                    <FileChangesPanel
                      diff={diffResult}
                      selectedPath={selectedFilePath}
                      onSelectPath={setSelectedFilePath}
                      filter={fileFilter}
                      onFilterChange={setFileFilter}
                    />
                  )}
                </div>
              )}
            </div>
          )}
        </main>
      </div>

      {toast && (
        <div
          role="status"
          className={`fixed bottom-4 right-4 z-50 rounded-md border px-4 py-2.5 text-xs font-medium shadow-xl ${
            toast.kind === 'ok'
              ? 'border-emerald-500/40 bg-[#14261c] text-emerald-200'
              : 'border-red-500/40 bg-[#2a1515] text-red-200'
          }`}
        >
          {toast.text}
        </div>
      )}
    </div>
  );
}

function FileChangesPanel({
  diff,
  selectedPath,
  onSelectPath,
  filter,
  onFilterChange,
}: {
  diff: DiffCompareResult;
  selectedPath: string | null;
  onSelectPath: (p: string) => void;
  filter: string;
  onFilterChange: (v: string) => void;
}) {
  const filteredFiles = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return diff.files;
    return diff.files.filter((f) => f.path.toLowerCase().includes(q));
  }, [diff.files, filter]);

  const activeFile: FileChange | undefined =
    filteredFiles.find((f) => f.path === selectedPath) ?? filteredFiles[0];

  return (
    <section
      aria-label="File changes"
      data-testid="file-changes-panel"
      className="flex min-h-[420px] flex-col rounded-lg border border-pm-border bg-pm-panel"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-pm-border px-4 py-2.5">
        <div className="flex items-center gap-2 text-xs">
          <h2 className="text-sm font-semibold text-white">File Changes</h2>
          <span className="font-mono text-pm-mute">
            ({diff.files.length} file{diff.files.length === 1 ? '' : 's'})
          </span>
          <span className="font-mono text-emerald-400">+{diff.totalAdditions}</span>
          <span className="font-mono text-red-400">-{diff.totalDeletions}</span>
        </div>
        <input
          type="search"
          value={filter}
          onChange={(e) => onFilterChange(e.target.value)}
          placeholder="Filter files…"
          className="pm-input w-44 py-1 text-xs"
          aria-label="Filter changed files"
        />
      </div>

      {diff.files.length === 0 ? (
        <div className="p-8 text-center text-xs text-pm-mute">
          No differences between <span className="font-mono text-white">{diff.destinationBranch}</span> and{' '}
          <span className="font-mono text-white">{diff.sourceBranch}</span>.
        </div>
      ) : (
        <div className="grid min-h-0 flex-1 grid-cols-1 md:grid-cols-12">
          {/* File List */}
          <div className="pm-scroll max-h-64 overflow-y-auto border-b border-pm-border bg-[#1e1e1e] md:col-span-4 md:max-h-[600px] md:border-b-0 md:border-r">
            <ul className="divide-y divide-pm-border/40">
              {filteredFiles.map((f) => {
                const st = STATUS_STYLE[f.status] ?? STATUS_STYLE.M;
                const active = activeFile?.path === f.path;
                return (
                  <li key={f.path}>
                    <button
                      type="button"
                      onClick={() => onSelectPath(f.path)}
                      className={`flex w-full items-center gap-2 px-3 py-2 text-left text-xs transition ${
                        active ? 'bg-pm-orange/15 text-white' : 'text-pm-text hover:bg-white/5'
                      }`}
                    >
                      <span className={`shrink-0 rounded border px-1 py-0.2 font-mono text-[10px] font-bold ${st.cls}`}>
                        {st.label}
                      </span>
                      <span className="min-w-0 flex-1 truncate font-mono text-[11.5px]" title={f.path}>
                        {f.path}
                      </span>
                      <span className="shrink-0 font-mono text-[10px]">
                        <span className="text-emerald-400">+{f.additions}</span>{' '}
                        <span className="text-red-400">-{f.deletions}</span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          </div>

          {/* Diff Patch Viewer */}
          <div className="pm-scroll flex min-w-0 flex-col overflow-auto bg-[#171717] md:col-span-8 md:max-h-[600px]">
            {activeFile ? (
              <>
                <div className="sticky top-0 z-10 flex items-center justify-between border-b border-pm-border bg-[#202020] px-3 py-2 font-mono text-xs">
                  <span className="truncate text-white">
                    {activeFile.oldPath ? `${activeFile.oldPath} → ${activeFile.path}` : activeFile.path}
                  </span>
                  <span className="ml-2 shrink-0 text-[11px]">
                    <span className="text-emerald-400">+{activeFile.additions}</span>{' '}
                    <span className="text-red-400">-{activeFile.deletions}</span>
                  </span>
                </div>
                <pre className="p-2 font-mono text-[11.5px] leading-5">
                  {activeFile.patch.split(/\r?\n/).map((line, idx) => {
                    let cls = 'text-pm-text';
                    if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('diff --git') || line.startsWith('index ')) {
                      cls = 'text-pm-mute';
                    } else if (line.startsWith('@@')) {
                      cls = 'bg-neon-cyan/10 text-neon-cyan';
                    } else if (line.startsWith('+')) {
                      cls = 'bg-emerald-500/15 text-emerald-200';
                    } else if (line.startsWith('-')) {
                      cls = 'bg-red-500/15 text-red-200';
                    }
                    return (
                      <div key={idx} className={`whitespace-pre px-2 ${cls}`}>
                        {line || ' '}
                      </div>
                    );
                  })}
                </pre>
              </>
            ) : (
              <p className="p-6 text-center text-xs text-pm-mute">No matching files.</p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}

type SettingsTab = 'repository' | 'ai';

function SettingsView({
  settings,
  onSaved,
  notify,
}: {
  settings: CodeReviewSettings | null;
  onSaved: (updated: CodeReviewSettings) => Promise<void>;
  notify: (kind: 'ok' | 'error', text: string) => void;
}) {
  const [activeTab, setActiveTab] = useState<SettingsTab>('repository');
  const [reposRoot, setReposRoot] = useState(settings?.reposRoot ?? '');
  const [baseUrl, setBaseUrl] = useState(settings?.baseUrl ?? 'http://localhost:20128/v1');
  const [apiKey, setApiKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [model, setModel] = useState(settings?.model ?? '');
  const [systemPrompt, setSystemPrompt] = useState(settings?.systemPrompt ?? DEFAULT_SYSTEM_PROMPT);
  const [models, setModels] = useState<string[]>([]);
  const [fetchingModels, setFetchingModels] = useState(false);
  const [pickingFolder, setPickingFolder] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    if (!settings) return;
    setReposRoot(settings.reposRoot);
    setBaseUrl(settings.baseUrl);
    setModel(settings.model);
    setSystemPrompt(settings.systemPrompt);
  }, [settings]);

  const handleFetchModels = async () => {
    setFetchingModels(true);
    try {
      const res = await codeReviewApi.fetchModels(baseUrl, apiKey || undefined);
      setModels(res.models);
      if (res.models.length > 0 && !model) setModel(res.models[0]);
      notify('ok', `Found ${res.models.length} model(s) / combo(s)`);
    } catch (e: unknown) {
      notify('error', (e as Error).message);
    } finally {
      setFetchingModels(false);
    }
  };

  const handlePickFolder = async () => {
    if (pickingFolder) return;
    setPickingFolder(true);
    try {
      const res = await codeReviewApi.pickFolder(reposRoot);
      if (!res.cancelled && res.path) {
        setReposRoot(res.path);
      }
    } catch (e: unknown) {
      notify('error', (e as Error).message);
    } finally {
      setPickingFolder(false);
    }
  };

  const handleSaveRepo = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await codeReviewApi.updateSettings({ reposRoot });
      await onSaved(updated);
      notify('ok', 'Repository settings saved');
    } catch (e: unknown) {
      notify('error', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const handleSaveAi = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    try {
      const updated = await codeReviewApi.updateSettings({
        baseUrl,
        apiKey: apiKey || undefined,
        model,
        systemPrompt,
      });
      setApiKey('');
      await onSaved(updated);
      notify('ok', 'AI provider settings saved');
    } catch (e: unknown) {
      notify('error', (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mx-auto max-w-3xl space-y-5" data-testid="code-review-settings-form">
      {/* Settings Tabs */}
      <div className="flex gap-2 border-b border-pm-border pb-3" role="tablist" aria-label="Settings sections">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'repository'}
          data-testid="settings-tab-repository"
          onClick={() => setActiveTab('repository')}
          className={`rounded-md px-4 py-2 text-xs font-semibold transition ${
            activeTab === 'repository'
              ? 'bg-pm-orange text-white'
              : 'border border-pm-border bg-pm-panel text-pm-mute hover:text-white'
          }`}
        >
          Repository Settings
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'ai'}
          data-testid="settings-tab-ai"
          onClick={() => setActiveTab('ai')}
          className={`rounded-md px-4 py-2 text-xs font-semibold transition ${
            activeTab === 'ai'
              ? 'bg-pm-orange text-white'
              : 'border border-pm-border bg-pm-panel text-pm-mute hover:text-white'
          }`}
        >
          AI Provider Connection
        </button>
      </div>

      {activeTab === 'repository' && (
        <form onSubmit={handleSaveRepo} className="space-y-4" data-testid="settings-panel-repository">
          <div className="rounded-lg border border-pm-border bg-pm-panel p-5">
            <h2 className="text-base font-bold text-white">Repository Settings</h2>
            <p className="mt-1 text-xs text-pm-mute">
              Tentukan folder default tempat repository Git berada. Halaman Code Review akan otomatis memuat daftar repository dari folder ini.
            </p>
            <div className="mt-4">
              <label htmlFor="cfg-repos-root" className="mb-1 block text-xs text-pm-mute">
                Default Path Repositories (klik path untuk membuka Finder / Explorer)
              </label>
              <div className="flex gap-2">
                <input
                  id="cfg-repos-root"
                  type="text"
                  className="pm-input flex-1 cursor-pointer font-mono text-xs"
                  value={reposRoot}
                  onClick={() => void handlePickFolder()}
                  onChange={(e) => setReposRoot(e.target.value)}
                  placeholder="~/Documents/dev/poc"
                  required
                />
                <button
                  type="button"
                  onClick={() => void handlePickFolder()}
                  disabled={pickingFolder}
                  className={`${btnGhost} shrink-0 text-xs`}
                >
                  {pickingFolder ? 'Opening…' : 'Browse…'}
                </button>
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : 'Save Repository Settings'}
            </button>
          </div>
        </form>
      )}

      {activeTab === 'ai' && (
        <form onSubmit={handleSaveAi} className="space-y-4" data-testid="settings-panel-ai">
          <div className="rounded-lg border border-pm-border bg-pm-panel p-5">
            <h2 className="text-base font-bold text-white">AI Provider Connection (9router / OpenAI-Compatible)</h2>
            <p className="mt-1 text-xs text-pm-mute">
              Hubungkan ke 9router (<span className="font-mono">http://localhost:20128/v1</span>) atau endpoint OpenAI-compatible lainnya. API key disimpan terenkripsi AES-256-GCM di server.
            </p>

            <div className="mt-4 space-y-4">
              <div>
                <label htmlFor="cfg-url" className="mb-1 block text-xs text-pm-mute">
                  Provider Base URL
                </label>
                <input
                  id="cfg-url"
                  type="text"
                  className="pm-input w-full font-mono text-xs"
                  value={baseUrl}
                  onChange={(e) => setBaseUrl(e.target.value)}
                  placeholder="http://localhost:20128/v1"
                  required
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="cfg-apikey" className="text-xs text-pm-mute">
                    API Key{' '}
                    {settings?.hasApiKey && (
                      <span className="ml-1 rounded bg-emerald-500/15 px-1.5 py-0.5 font-mono text-[10px] text-emerald-300">
                        Saved: {settings.apiKeyMasked}
                      </span>
                    )}
                  </label>
                  <div className="flex items-center gap-2 text-[11px]">
                    <button type="button" onClick={() => setShowKey((s) => !s)} className="text-pm-mute hover:text-white">
                      {showKey ? 'Hide' : 'Show'}
                    </button>
                    {settings?.hasApiKey && (
                      <button
                        type="button"
                        onClick={async () => {
                          const updated = await codeReviewApi.updateSettings({ clearApiKey: true });
                          await onSaved(updated);
                          notify('ok', 'API key cleared');
                        }}
                        className="text-[#ff8080] hover:underline"
                      >
                        Clear Key
                      </button>
                    )}
                  </div>
                </div>
                <input
                  id="cfg-apikey"
                  type={showKey ? 'text' : 'password'}
                  className="pm-input w-full font-mono text-xs"
                  value={apiKey}
                  onChange={(e) => setApiKey(e.target.value)}
                  placeholder={settings?.hasApiKey ? 'Leave blank to keep existing API key' : 'sk-...'}
                />
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="cfg-model" className="text-xs text-pm-mute">
                    Model / Combo
                  </label>
                  <button
                    type="button"
                    onClick={() => void handleFetchModels()}
                    disabled={fetchingModels || !baseUrl.trim()}
                    className="font-mono text-[11px] text-neon-cyan hover:underline disabled:opacity-50"
                  >
                    {fetchingModels ? 'Fetching…' : '↻ Fetch Models / Combos'}
                  </button>
                </div>
                <input
                  id="cfg-model"
                  type="text"
                  className="pm-input w-full font-mono text-xs"
                  value={model}
                  onChange={(e) => setModel(e.target.value)}
                  placeholder="e.g. kr/claude-sonnet-4.5 or combo-name"
                />
                {models.length > 0 && (
                  <div className="mt-2">
                    <div className="mb-1 text-[11px] text-pm-mute">Available from provider ({models.length}):</div>
                    <div className="flex max-h-36 flex-wrap gap-1.5 overflow-y-auto rounded border border-pm-border bg-pm-bg p-2">
                      {models.map((m) => (
                        <button
                          key={m}
                          type="button"
                          onClick={() => setModel(m)}
                          className={`rounded px-2 py-0.5 font-mono text-[11px] transition ${
                            model === m ? 'bg-pm-orange text-white' : 'bg-pm-panel text-pm-text hover:bg-white/10'
                          }`}
                        >
                          {m}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label htmlFor="cfg-prompt" className="text-xs text-pm-mute">
                    System Prompt
                  </label>
                  <button
                    type="button"
                    onClick={() => setSystemPrompt(DEFAULT_SYSTEM_PROMPT)}
                    className="text-[11px] text-pm-mute hover:text-white"
                  >
                    Reset Default
                  </button>
                </div>
                <textarea
                  id="cfg-prompt"
                  rows={5}
                  className="pm-input w-full font-mono text-xs"
                  value={systemPrompt}
                  onChange={(e) => setSystemPrompt(e.target.value)}
                />
              </div>
            </div>
          </div>

          <div className="flex justify-end">
            <button type="submit" className={btnPrimary} disabled={saving}>
              {saving ? 'Saving…' : 'Save AI Provider Settings'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Lightweight, safe Markdown renderer for LLM code review output. */
function MarkdownBlock({ text }: { text: string }) {
  const blocks = useMemo(() => {
    const out: ReactNode[] = [];
    const lines = text.split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (line.startsWith('```')) {
        const lang = line.slice(3).trim();
        const codeLines: string[] = [];
        i++;
        while (i < lines.length && !lines[i].startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing ```
        out.push(
          <pre key={`code-${i}`} className="overflow-x-auto rounded border border-pm-border bg-[#161616] p-3 font-mono text-[12px] text-emerald-200">
            {lang && <div className="mb-1 text-[10px] uppercase text-pm-mute">{lang}</div>}
            <code>{codeLines.join('\n')}</code>
          </pre>,
        );
        continue;
      }
      if (/^#{1,3}\s+/.test(line)) {
        const clean = line.replace(/^#{1,3}\s+/, '');
        out.push(
          <h3 key={`h-${i}`} className="pt-2 text-sm font-bold text-white">
            {inlineFormat(clean)}
          </h3>,
        );
      } else if (/^\s*[-*]\s+/.test(line)) {
        out.push(
          <div key={`li-${i}`} className="flex gap-2 pl-2">
            <span className="text-pm-orange">•</span>
            <span className="flex-1">{inlineFormat(line.replace(/^\s*[-*]\s+/, ''))}</span>
          </div>,
        );
      } else if (/^\s*\d+\.\s+/.test(line)) {
        const m = /^\s*(\d+\.)\s+(.*)$/.exec(line)!;
        out.push(
          <div key={`ol-${i}`} className="flex gap-2 pl-2">
            <span className="font-mono text-neon-cyan">{m[1]}</span>
            <span className="flex-1">{inlineFormat(m[2])}</span>
          </div>,
        );
      } else if (line.trim() === '') {
        out.push(<div key={`sp-${i}`} className="h-1" />);
      } else {
        out.push(<p key={`p-${i}`}>{inlineFormat(line)}</p>);
      }
      i++;
    }
    return out;
  }, [text]);

  return <div className="space-y-1.5 text-pm-text">{blocks}</div>;
}

function inlineFormat(s: string): ReactNode[] {
  const parts = s.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((p, idx) => {
    if (p.startsWith('`') && p.endsWith('`') && p.length > 2) {
      return (
        <code key={idx} className="rounded bg-white/10 px-1 py-0.5 font-mono text-[12px] text-neon-cyan">
          {p.slice(1, -1)}
        </code>
      );
    }
    if (p.startsWith('**') && p.endsWith('**') && p.length > 4) {
      return (
        <strong key={idx} className="font-semibold text-white">
          {p.slice(2, -2)}
        </strong>
      );
    }
    return p;
  });
}
