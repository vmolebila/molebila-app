import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  formatDotEnv,
  normalizeFolderPath,
  parseDotEnv,
  resolveSecretValue,
  type SecretFolder,
  type SecretItem,
  type SecretProject,
  type SecretProjectSummary,
} from '../../shared/secrets';
import AccountMenu from '../components/AccountMenu';
import { ConfirmModal, Modal, PromptModal, btnGhost, btnPrimary, copyText } from '../components/ui';
import { secretsApi } from '../lib/secretsApi';

type ViewTab = 'secrets' | 'compare' | 'audit';

type ActiveModal =
  | { type: 'new-project' }
  | { type: 'rename-project' }
  | { type: 'delete-project' }
  | { type: 'new-env' }
  | { type: 'delete-env'; slug: string }
  | { type: 'new-folder' }
  | { type: 'delete-folder'; folder: SecretFolder }
  | { type: 'secret'; secret?: SecretItem; presetEnv?: string; presetKey?: string }
  | { type: 'delete-secret'; secret: SecretItem }
  | { type: 'history'; secret: SecretItem }
  | { type: 'import-env' };

const formatTime = (iso: string) => {
  try {
    return new Date(iso).toLocaleString('en-GB', { dateStyle: 'short', timeStyle: 'short', hour12: false });
  } catch {
    return iso;
  }
};

export default function SecretManager() {
  const [projects, setProjects] = useState<SecretProjectSummary[]>([]);
  const [project, setProject] = useState<SecretProject | null>(null);
  const [loading, setLoading] = useState(true);
  const [envSlug, setEnvSlug] = useState('dev');
  const [folderPath, setFolderPath] = useState('/');
  const [viewTab, setViewTab] = useState<ViewTab>('secrets');
  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [revealedIds, setRevealedIds] = useState<Set<string>>(new Set());
  const [revealAll, setRevealAll] = useState(false);
  const [modal, setModal] = useState<ActiveModal | null>(null);
  const [toast, setToast] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const notify = useCallback((kind: 'ok' | 'error', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((t) => (t && t.text === text ? null : t)), kind === 'ok' ? 3200 : 6000);
  }, []);

  const loadProject = useCallback(
    async (id: string) => {
      try {
        const p = await secretsApi.getProject(id);
        setProject(p);
        setEnvSlug((prev) => (p.environments.some((e) => e.slug === prev) ? prev : p.environments[0]?.slug ?? 'dev'));
        setFolderPath('/');
      } catch (e: unknown) {
        notify('error', (e as Error).message);
      }
    },
    [notify],
  );

  const refreshProjects = useCallback(
    async (selectId?: string) => {
      try {
        const { projects: list } = await secretsApi.listProjects();
        setProjects(list);
        const targetId = selectId ?? (project && list.some((x) => x.id === project.id) ? project.id : list[0]?.id);
        if (targetId) await loadProject(targetId);
        else setProject(null);
      } catch (e: unknown) {
        notify('error', (e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [loadProject, notify, project],
  );

  useEffect(() => {
    document.title = 'Secret Manager · molebila';
    void refreshProjects();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const applyProjectUpdate = (updated: SecretProject) => {
    setProject(updated);
    setProjects((prev) =>
      prev.map((p) =>
        p.id === updated.id
          ? { id: updated.id, name: updated.name, description: updated.description, environments: updated.environments, secretCount: updated.secrets.length, updatedAt: updated.updatedAt }
          : p,
      ),
    );
  };

  // Child folders of current (envSlug, folderPath)
  const childFolders = useMemo(() => {
    if (!project) return [];
    return project.folders
      .filter((f) => {
        if (f.environment !== envSlug) return false;
        const parent = f.path.slice(0, f.path.lastIndexOf('/')) || '/';
        return parent === folderPath;
      })
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [project, envSlug, folderPath]);

  // Secrets in current (envSlug, folderPath)
  const scopedSecrets = useMemo(() => {
    if (!project) return [];
    const q = search.trim().toLowerCase();
    return project.secrets
      .filter((s) => s.environment === envSlug && s.path === folderPath)
      .filter((s) => !tagFilter || s.tags.includes(tagFilter))
      .filter((s) => !q || s.key.toLowerCase().includes(q) || s.comment.toLowerCase().includes(q) || s.tags.some((t) => t.includes(q)))
      .sort((a, b) => a.key.localeCompare(b.key));
  }, [project, envSlug, folderPath, search, tagFilter]);

  const allTags = useMemo(() => {
    if (!project) return [];
    const set = new Set<string>();
    for (const s of project.secrets) {
      if (s.environment === envSlug && s.path === folderPath) {
        s.tags.forEach((t) => set.add(t));
      }
    }
    return [...set].sort();
  }, [project, envSlug, folderPath]);

  const breadcrumbs = useMemo(() => {
    if (folderPath === '/') return [{ label: 'root (/)', path: '/' }];
    const parts = folderPath.split('/').filter(Boolean);
    const items = [{ label: 'root (/)', path: '/' }];
    let acc = '';
    for (const part of parts) {
      acc += `/${part}`;
      items.push({ label: part, path: acc });
    }
    return items;
  }, [folderPath]);

  const toggleReveal = (id: string) => {
    setRevealedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const handleExportEnv = async () => {
    if (!project) return;
    const resolvedLines = scopedSecrets.map((s) => ({
      ...s,
      value: resolveSecretValue(s, project.secrets).resolved,
    }));
    const content = formatDotEnv(resolvedLines);
    const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${project.name.toLowerCase().replace(/[^a-z0-9_-]+/g, '-')}.${envSlug}.env`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    try {
      const updated = await secretsApi.recordExport(project.id, envSlug, folderPath, scopedSecrets.length);
      applyProjectUpdate(updated);
      notify('ok', `Exported ${scopedSecrets.length} secret(s) as .env`);
    } catch {
      notify('ok', `Downloaded .env (${scopedSecrets.length} secrets)`);
    }
  };

  return (
    <div className="flex min-h-screen flex-col bg-pm-bg text-pm-text">
      {/* Top Bar */}
      <header className="flex flex-wrap items-center gap-3 border-b border-pm-border bg-pm-panel px-4 py-2.5">
        <Link to="/" className="rounded px-2 py-1 font-mono text-xs text-pm-mute hover:bg-white/10 hover:text-white">
          ← Home
        </Link>
        <div className="flex items-center gap-2">
          <span className="flex h-7 w-7 items-center justify-center rounded-md bg-neon-cyan/15 text-neon-cyan">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z" />
              <path d="M9 12l2 2 4-4" />
            </svg>
          </span>
          <h1 className="font-display text-sm font-bold tracking-wider text-white sm:text-base">Secret Manager</h1>
          <span className="hidden rounded border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 font-mono text-[10px] text-emerald-300 sm:inline">
            AES-256-GCM at rest
          </span>
        </div>

        <div className="ml-auto flex items-center gap-2">
          <button type="button" className={btnPrimary} data-testid="new-project-btn" onClick={() => setModal({ type: 'new-project' })}>
            + New Project
          </button>
          <AccountMenu />
        </div>
      </header>

      {/* Main Split Layout */}
      <div className="flex min-h-0 flex-1 flex-col md:flex-row">
        {/* Left Sidebar: Projects */}
        <aside aria-label="Secret projects" className="w-full shrink-0 border-b border-pm-border bg-[#1b1b1b] p-3 md:w-64 md:border-b-0 md:border-r">
          <div className="mb-2 flex items-center justify-between">
            <span className="font-mono text-[11px] uppercase tracking-wider text-pm-mute">Projects ({projects.length})</span>
          </div>
          {loading ? (
            <p className="py-4 text-xs text-pm-mute">Loading projects…</p>
          ) : projects.length === 0 ? (
            <p className="py-4 text-xs text-pm-mute">No projects yet. Create one to start managing secrets.</p>
          ) : (
            <ul className="space-y-1">
              {projects.map((p) => {
                const active = project?.id === p.id;
                return (
                  <li key={p.id}>
                    <button
                      type="button"
                      onClick={() => void loadProject(p.id)}
                      className={`flex w-full items-center justify-between rounded px-2.5 py-2 text-left text-[13px] transition ${
                        active ? 'bg-pm-orange/15 text-white ring-1 ring-pm-orange/50' : 'text-pm-text hover:bg-white/5'
                      }`}
                    >
                      <span className="truncate font-medium">{p.name}</span>
                      <span className="ml-2 shrink-0 rounded bg-white/10 px-1.5 py-0.5 font-mono text-[10px] text-pm-mute">
                        {p.secretCount}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Main Content */}
        <main className="min-w-0 flex-1 p-4 sm:p-6">
          {!project ? (
            <div className="mx-auto mt-12 max-w-lg rounded-xl border border-pm-border bg-pm-panel p-8 text-center">
              <h2 className="font-display text-lg font-bold text-white">Welcome to Secret Manager</h2>
              <p className="mt-2 text-sm text-pm-mute">
                Centralize your application secrets across environments (`dev`, `staging`, `prod`) and nested folders with AES-256-GCM encryption at rest, version history, rollback, `.env` import/export, and audit logs.
              </p>
              <button type="button" className={`${btnPrimary} mt-5`} onClick={() => setModal({ type: 'new-project' })}>
                Create Your First Project
              </button>
            </div>
          ) : (
            <div className="mx-auto max-w-6xl space-y-4">
              {/* Project Header */}
              <div className="flex flex-wrap items-start justify-between gap-3 rounded-lg border border-pm-border bg-pm-panel p-4">
                <div>
                  <div className="flex items-center gap-2">
                    <h2 className="text-lg font-bold text-white" data-testid="active-project-name">
                      {project.name}
                    </h2>
                    <button
                      type="button"
                      onClick={() => setModal({ type: 'rename-project' })}
                      className="rounded px-1.5 py-0.5 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                    >
                      Rename
                    </button>
                    <button
                      type="button"
                      onClick={() => setModal({ type: 'delete-project' })}
                      className="rounded px-1.5 py-0.5 text-xs text-[#ff8080] hover:bg-red-500/10"
                    >
                      Delete
                    </button>
                  </div>
                  {project.description && <p className="mt-1 text-xs text-pm-mute">{project.description}</p>}
                </div>

                {/* View Mode Tabs */}
                <div className="flex rounded-md border border-pm-border bg-pm-bg p-0.5 text-xs" role="tablist">
                  {(
                    [
                      ['secrets', 'Secrets'],
                      ['compare', 'Compare Environments'],
                      ['audit', `Audit Logs (${project.auditLogs.length})`],
                    ] as [ViewTab, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      role="tab"
                      aria-selected={viewTab === id}
                      onClick={() => setViewTab(id)}
                      className={`rounded px-3 py-1.5 font-medium transition ${
                        viewTab === id ? 'bg-pm-orange text-white' : 'text-pm-mute hover:text-white'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              {viewTab === 'secrets' && (
                <>
                  {/* Environment Selector Bar */}
                  <div className="flex flex-wrap items-center gap-2 border-b border-pm-border pb-3">
                    <span className="font-mono text-[11px] uppercase tracking-wider text-pm-mute">Environment:</span>
                    {project.environments.map((env) => {
                      const active = env.slug === envSlug;
                      return (
                        <div key={env.slug} className="inline-flex items-center">
                          <button
                            type="button"
                            onClick={() => {
                              setEnvSlug(env.slug);
                              setFolderPath('/');
                              setTagFilter(null);
                            }}
                            className={`rounded-md px-3 py-1.5 text-xs font-medium transition ${
                              active
                                ? 'bg-neon-cyan/20 text-neon-cyan ring-1 ring-neon-cyan/50'
                                : 'border border-pm-border bg-pm-panel text-pm-mute hover:text-white'
                            }`}
                          >
                            {env.name} <span className="ml-1 font-mono text-[10px] opacity-75">({env.slug})</span>
                          </button>
                          {project.environments.length > 1 && active && (
                            <button
                              type="button"
                              title={`Delete ${env.slug}`}
                              onClick={() => setModal({ type: 'delete-env', slug: env.slug })}
                              className="ml-1 rounded px-1.5 py-1 text-xs text-pm-mute hover:bg-red-500/15 hover:text-[#ff8080]"
                            >
                              ×
                            </button>
                          )}
                        </div>
                      );
                    })}
                    <button type="button" className={`${btnGhost} !py-1 text-xs`} onClick={() => setModal({ type: 'new-env' })}>
                      + Env
                    </button>
                  </div>

                  {/* Breadcrumbs & Actions Toolbar */}
                  <div className="flex flex-wrap items-center gap-2">
                    <nav aria-label="Folder breadcrumbs" className="flex flex-wrap items-center gap-1 rounded border border-pm-border bg-pm-panel px-2.5 py-1.5 font-mono text-xs">
                      {breadcrumbs.map((b, i) => (
                        <span key={b.path} className="flex items-center gap-1">
                          {i > 0 && <span className="text-pm-mute">/</span>}
                          <button
                            type="button"
                            onClick={() => setFolderPath(b.path)}
                            className={`rounded px-1 py-0.5 hover:bg-white/10 ${b.path === folderPath ? 'font-bold text-white' : 'text-pm-mute'}`}
                          >
                            {b.label}
                          </button>
                        </span>
                      ))}
                    </nav>

                    <button type="button" className={btnGhost} onClick={() => setModal({ type: 'new-folder' })}>
                      + Folder
                    </button>

                    <div className="ml-auto flex flex-wrap items-center gap-2">
                      <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Filter keys, comments, tags…"
                        className="pm-input w-48 text-xs sm:w-56"
                        aria-label="Filter secrets"
                      />
                      <button type="button" className={btnGhost} onClick={() => setRevealAll((r) => !r)}>
                        {revealAll ? 'Hide All' : 'Reveal All'}
                      </button>
                      <button type="button" className={btnGhost} onClick={() => setModal({ type: 'import-env' })}>
                        Import .env
                      </button>
                      <button type="button" className={btnGhost} onClick={() => void handleExportEnv()}>
                        Export .env
                      </button>
                      <button
                        type="button"
                        className={btnPrimary}
                        data-testid="add-secret-btn"
                        onClick={() => setModal({ type: 'secret' })}
                      >
                        + Add Secret
                      </button>
                    </div>
                  </div>

                  {/* Tag Filter Pills */}
                  {allTags.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 text-xs">
                      <span className="text-pm-mute">Tags:</span>
                      <button
                        type="button"
                        onClick={() => setTagFilter(null)}
                        className={`rounded-full px-2.5 py-0.5 ${!tagFilter ? 'bg-pm-orange text-white' : 'bg-pm-panel text-pm-mute hover:text-white'}`}
                      >
                        All
                      </button>
                      {allTags.map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setTagFilter(tagFilter === t ? null : t)}
                          className={`rounded-full px-2.5 py-0.5 font-mono ${tagFilter === t ? 'bg-neon-violet/30 text-neon-violet ring-1 ring-neon-violet' : 'bg-pm-panel text-pm-mute hover:text-white'}`}
                        >
                          #{t}
                        </button>
                      ))}
                    </div>
                  )}

                  {/* Child Folders */}
                  {childFolders.length > 0 && (
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      {childFolders.map((f) => (
                        <div
                          key={f.id}
                          className="flex items-center justify-between rounded border border-pm-border bg-pm-panel px-3 py-2 hover:border-neon-cyan/50"
                        >
                          <button
                            type="button"
                            onClick={() => setFolderPath(f.path)}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left font-mono text-xs text-white"
                          >
                            <span className="text-neon-cyan">📁</span>
                            <span className="truncate">{f.name}</span>
                          </button>
                          <button
                            type="button"
                            title="Delete folder"
                            onClick={() => setModal({ type: 'delete-folder', folder: f })}
                            className="ml-2 rounded px-1.5 py-0.5 text-xs text-pm-mute hover:bg-red-500/15 hover:text-[#ff8080]"
                          >
                            ×
                          </button>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Secrets Spreadsheet Table */}
                  <div className="overflow-x-auto rounded-lg border border-pm-border bg-pm-panel">
                    <table className="w-full border-collapse text-left text-[13px]">
                      <thead>
                        <tr className="border-b border-pm-border bg-[#242424] font-mono text-[11px] uppercase tracking-wider text-pm-mute">
                          <th className="px-3 py-2.5">Key</th>
                          <th className="px-3 py-2.5">Value</th>
                          <th className="px-3 py-2.5">Tags & Comment</th>
                          <th className="px-3 py-2.5">Version</th>
                          <th className="px-3 py-2.5 text-right">Actions</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-pm-border/60">
                        {scopedSecrets.length === 0 ? (
                          <tr>
                            <td colSpan={5} className="px-4 py-8 text-center text-xs text-pm-mute">
                              No secrets in <span className="font-mono text-white">{envSlug}:{folderPath}</span>. Click{' '}
                              <strong className="text-white">+ Add Secret</strong> or <strong className="text-white">Import .env</strong>.
                            </td>
                          </tr>
                        ) : (
                          scopedSecrets.map((s) => {
                            const visible = revealAll || revealedIds.has(s.id);
                            const refResult = resolveSecretValue(s, project.secrets);
                            return (
                              <tr key={s.id} className="hover:bg-white/[0.02]" data-testid={`secret-row-${s.key}`}>
                                <td className="px-3 py-2.5 align-top font-mono font-medium text-white">{s.key}</td>
                                <td className="px-3 py-2.5 align-top font-mono">
                                  <div className="flex items-center gap-2">
                                    <span className={`max-w-xs break-all ${visible ? 'text-emerald-300' : 'text-pm-mute'}`}>
                                      {visible ? s.value || '(empty)' : '••••••••••••'}
                                    </span>
                                    {refResult.hasRefs && (
                                      <span
                                        title={
                                          refResult.unresolved.length
                                            ? `Unresolved: ${refResult.unresolved.join(', ')}`
                                            : `Resolved: ${refResult.resolved}`
                                        }
                                        className={`rounded px-1.5 py-0.5 text-[10px] ${
                                          refResult.unresolved.length
                                            ? 'bg-red-500/20 text-[#ff8080]'
                                            : 'bg-neon-cyan/15 text-neon-cyan'
                                        }`}
                                      >
                                        {refResult.unresolved.length ? 'ref err' : 'ref'}
                                      </span>
                                    )}
                                  </div>
                                  {visible && refResult.hasRefs && !refResult.unresolved.length && (
                                    <div className="mt-1 text-[11px] text-pm-mute">→ {refResult.resolved}</div>
                                  )}
                                </td>
                                <td className="px-3 py-2.5 align-top">
                                  <div className="flex flex-wrap gap-1">
                                    {s.tags.map((t) => (
                                      <span key={t} className="rounded bg-neon-violet/15 px-1.5 py-0.5 font-mono text-[10px] text-neon-violet">
                                        #{t}
                                      </span>
                                    ))}
                                  </div>
                                  {s.comment && <p className="mt-1 text-xs text-pm-mute">{s.comment}</p>}
                                </td>
                                <td className="px-3 py-2.5 align-top">
                                  <button
                                    type="button"
                                    onClick={() => setModal({ type: 'history', secret: s })}
                                    className="rounded border border-pm-border bg-pm-bg px-2 py-0.5 font-mono text-[11px] text-pm-text hover:border-pm-orange"
                                    title="View version history & rollback"
                                  >
                                    v{s.version}
                                  </button>
                                </td>
                                <td className="px-3 py-2.5 text-right align-top">
                                  <div className="inline-flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() => toggleReveal(s.id)}
                                      className="rounded px-2 py-1 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                                    >
                                      {visible ? 'Hide' : 'Show'}
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void copyText(refResult.resolved).then((ok) =>
                                          notify(ok ? 'ok' : 'error', ok ? `Copied ${s.key}` : 'Clipboard unavailable'),
                                        )
                                      }
                                      className="rounded px-2 py-1 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                                    >
                                      Copy
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setModal({ type: 'secret', secret: s })}
                                      className="rounded px-2 py-1 text-xs text-pm-mute hover:bg-white/10 hover:text-white"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setModal({ type: 'delete-secret', secret: s })}
                                      className="rounded px-2 py-1 text-xs text-[#ff8080] hover:bg-red-500/15"
                                    >
                                      Delete
                                    </button>
                                  </div>
                                </td>
                              </tr>
                            );
                          })
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )}

              {viewTab === 'compare' && (
                <CompareEnvironmentsView
                  project={project}
                  folderPath={folderPath}
                  onAddMissing={(env, key) => setModal({ type: 'secret', presetEnv: env, presetKey: key })}
                  onEditSecret={(secret) => setModal({ type: 'secret', secret })}
                />
              )}

              {viewTab === 'audit' && <AuditLogsView project={project} />}
            </div>
          )}
        </main>
      </div>

      {/* Modals */}
      {modal?.type === 'new-project' && (
        <PromptModal
          title="New Secret Project"
          label="Project name"
          confirm="Create"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            try {
              const created = await secretsApi.createProject(name);
              setModal(null);
              await refreshProjects(created.id);
              notify('ok', `Created project "${created.name}"`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'rename-project' && project && (
        <PromptModal
          title="Rename Project"
          label="Project name"
          initial={project.name}
          confirm="Save"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            try {
              const updated = await secretsApi.updateProject(project.id, { name });
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', 'Project renamed');
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'delete-project' && project && (
        <ConfirmModal
          title="Delete Project"
          message={`Delete "${project.name}" and all its environments, secrets, and audit logs? This cannot be undone.`}
          confirm="Delete Project"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              await secretsApi.deleteProject(project.id);
              setModal(null);
              await refreshProjects();
              notify('ok', 'Project deleted');
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'new-env' && project && (
        <PromptModal
          title="Add Environment"
          label="Environment name (e.g. QA, UAT, Sandbox)"
          confirm="Add"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            try {
              const updated = await secretsApi.addEnvironment(project.id, name);
              applyProjectUpdate(updated);
              setEnvSlug(updated.environments[updated.environments.length - 1].slug);
              setModal(null);
              notify('ok', `Added environment "${name}"`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'delete-env' && project && (
        <ConfirmModal
          title="Delete Environment"
          message={`Delete environment "${modal.slug}" and all secrets inside it?`}
          confirm="Delete"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              const updated = await secretsApi.deleteEnvironment(project.id, modal.slug);
              applyProjectUpdate(updated);
              setEnvSlug(updated.environments[0]?.slug ?? 'dev');
              setFolderPath('/');
              setModal(null);
              notify('ok', `Deleted environment "${modal.slug}"`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'new-folder' && project && (
        <PromptModal
          title={`New Folder in ${envSlug}:${folderPath}`}
          label="Folder name"
          confirm="Create"
          onClose={() => setModal(null)}
          onSubmit={async (name) => {
            try {
              const updated = await secretsApi.createFolder(project.id, envSlug, folderPath, name);
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', `Created folder "${name}"`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'delete-folder' && project && (
        <ConfirmModal
          title="Delete Folder"
          message={`Delete folder "${modal.folder.path}" and all nested folders and secrets inside it?`}
          confirm="Delete"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              const updated = await secretsApi.deleteFolder(project.id, modal.folder.id);
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', `Deleted folder "${modal.folder.path}"`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'secret' && project && (
        <SecretEditorModal
          project={project}
          environment={modal.presetEnv ?? modal.secret?.environment ?? envSlug}
          path={modal.secret?.path ?? folderPath}
          secret={modal.secret}
          presetKey={modal.presetKey}
          onClose={() => setModal(null)}
          onSave={async (data) => {
            try {
              const updated = modal.secret
                ? await secretsApi.updateSecret(project.id, modal.secret.id, data)
                : await secretsApi.upsertSecret(project.id, {
                    environment: modal.presetEnv ?? envSlug,
                    path: normalizeFolderPath(folderPath),
                    ...data,
                  });
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', modal.secret ? `Updated ${data.key}` : `Saved ${data.key}`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'delete-secret' && project && (
        <ConfirmModal
          title="Delete Secret"
          message={`Delete secret "${modal.secret.key}" from ${modal.secret.environment}:${modal.secret.path}?`}
          confirm="Delete"
          onClose={() => setModal(null)}
          onConfirm={async () => {
            try {
              const updated = await secretsApi.deleteSecret(project.id, modal.secret.id);
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', `Deleted ${modal.secret.key}`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'history' && project && (
        <HistoryModal
          secret={modal.secret}
          onClose={() => setModal(null)}
          onRollback={async (version) => {
            try {
              const updated = await secretsApi.rollbackSecret(project.id, modal.secret.id, version);
              applyProjectUpdate(updated);
              setModal(null);
              notify('ok', `Rolled back ${modal.secret.key} to v${version}`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

      {modal?.type === 'import-env' && project && (
        <ImportEnvModal
          environment={envSlug}
          path={folderPath}
          onClose={() => setModal(null)}
          onImport={async (entries, overwrite) => {
            try {
              const res = await secretsApi.importSecrets(project.id, envSlug, folderPath, entries, overwrite);
              applyProjectUpdate(res.project);
              setModal(null);
              notify('ok', `Imported: ${res.created} created, ${res.updated} updated, ${res.skipped} skipped`);
            } catch (e: unknown) {
              notify('error', (e as Error).message);
            }
          }}
        />
      )}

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

function SecretEditorModal({
  project,
  environment,
  path,
  secret,
  presetKey,
  onClose,
  onSave,
}: {
  project: SecretProject;
  environment: string;
  path: string;
  secret?: SecretItem;
  presetKey?: string;
  onClose: () => void;
  onSave: (data: { key: string; value: string; comment: string; tags: string[] }) => Promise<void>;
}) {
  const [key, setKey] = useState(secret?.key ?? presetKey ?? '');
  const [value, setValue] = useState(secret?.value ?? '');
  const [comment, setComment] = useState(secret?.comment ?? '');
  const [tagsText, setTagsText] = useState((secret?.tags ?? []).join(', '));
  const [showVal, setShowVal] = useState(true);
  const [saving, setSaving] = useState(false);

  const preview = useMemo(
    () => resolveSecretValue({ key: key || 'TEMP', value, environment, path }, project.secrets),
    [key, value, environment, path, project.secrets],
  );

  return (
    <Modal title={secret ? `Edit ${secret.key}` : `Add Secret (${environment}:${path})`} onClose={onClose} wide>
      <form
        className="space-y-3"
        onSubmit={async (e) => {
          e.preventDefault();
          setSaving(true);
          try {
            const tags = tagsText
              .split(',')
              .map((t) => t.trim())
              .filter(Boolean);
            await onSave({ key, value, comment, tags });
          } finally {
            setSaving(false);
          }
        }}
      >
        <div>
          <label className="mb-1 block text-xs text-pm-mute" htmlFor="sec-key">
            Key
          </label>
          <input
            id="sec-key"
            autoFocus
            className="pm-input w-full font-mono"
            placeholder="DATABASE_URL"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            required
          />
        </div>
        <div>
          <div className="mb-1 flex items-center justify-between">
            <label className="text-xs text-pm-mute" htmlFor="sec-val">
              Value (supports {'${OTHER_KEY}'} or {'${env.OTHER_KEY}'} references)
            </label>
            <button type="button" onClick={() => setShowVal((s) => !s)} className="text-[11px] text-pm-mute hover:text-white">
              {showVal ? 'Mask' : 'Reveal'}
            </button>
          </div>
          {showVal ? (
            <textarea
              id="sec-val"
              rows={3}
              className="pm-input w-full font-mono"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          ) : (
            <input
              id="sec-val"
              type="password"
              className="pm-input w-full font-mono"
              value={value}
              onChange={(e) => setValue(e.target.value)}
            />
          )}
          {preview.hasRefs && (
            <p className={`mt-1 font-mono text-[11px] ${preview.unresolved.length ? 'text-[#ff8080]' : 'text-neon-cyan'}`}>
              {preview.unresolved.length
                ? `Unresolved ref: ${preview.unresolved.join(', ')}`
                : `Resolved preview: ${preview.resolved}`}
            </p>
          )}
        </div>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs text-pm-mute" htmlFor="sec-tags">
              Tags (comma separated)
            </label>
            <input
              id="sec-tags"
              className="pm-input w-full font-mono"
              placeholder="database, auth"
              value={tagsText}
              onChange={(e) => setTagsText(e.target.value)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs text-pm-mute" htmlFor="sec-comment">
              Comment
            </label>
            <input
              id="sec-comment"
              className="pm-input w-full"
              placeholder="Used by billing service"
              value={comment}
              onChange={(e) => setComment(e.target.value)}
            />
          </div>
        </div>
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className={btnPrimary} disabled={saving || !key.trim()}>
            {saving ? 'Saving…' : 'Save Secret'}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function HistoryModal({
  secret,
  onClose,
  onRollback,
}: {
  secret: SecretItem;
  onClose: () => void;
  onRollback: (version: number) => Promise<void>;
}) {
  const [showAll, setShowAll] = useState(false);
  return (
    <Modal title={`Version History · ${secret.key}`} onClose={onClose} wide>
      <div className="mb-3 flex items-center justify-between text-xs text-pm-mute">
        <span>
          Current: <strong className="font-mono text-white">v{secret.version}</strong> ({secret.environment}:{secret.path})
        </span>
        <button type="button" className="text-pm-mute hover:text-white" onClick={() => setShowAll((s) => !s)}>
          {showAll ? 'Mask values' : 'Reveal values'}
        </button>
      </div>
      <div className="max-h-80 space-y-2 overflow-y-auto pr-1">
        {secret.history.map((h) => (
          <div key={h.version} className="flex items-start justify-between gap-3 rounded border border-pm-border bg-pm-bg p-3 text-xs">
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <span className="rounded bg-white/10 px-1.5 py-0.5 font-mono font-bold text-white">v{h.version}</span>
                <span className="text-pm-mute">{formatTime(h.updatedAt)}</span>
                <span className="text-pm-mute">by {h.actor}</span>
              </div>
              <p className="mt-1.5 break-all font-mono text-emerald-300">{showAll ? h.value || '(empty)' : '••••••••••••'}</p>
              {h.comment && <p className="mt-1 text-pm-mute">{h.comment}</p>}
            </div>
            {h.version !== secret.version && (
              <button type="button" className={`${btnGhost} shrink-0 text-xs`} onClick={() => void onRollback(h.version)}>
                Rollback
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="mt-4 flex justify-end">
        <button type="button" className={btnGhost} onClick={onClose}>
          Close
        </button>
      </div>
    </Modal>
  );
}

function ImportEnvModal({
  environment,
  path,
  onClose,
  onImport,
}: {
  environment: string;
  path: string;
  onClose: () => void;
  onImport: (entries: { key: string; value: string }[], overwrite: boolean) => Promise<void>;
}) {
  const [text, setText] = useState('');
  const [overwrite, setOverwrite] = useState(true);
  const parsed = useMemo(() => parseDotEnv(text), [text]);

  return (
    <Modal title={`Import .env into ${environment}:${path}`} onClose={onClose} wide>
      <div className="space-y-3">
        <textarea
          rows={8}
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={'DATABASE_URL=postgres://localhost:5432/app\nJWT_SECRET="super-secret"'}
          className="pm-input w-full font-mono text-xs"
        />
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
          <label className="flex cursor-pointer items-center gap-2 text-pm-mute">
            <input type="checkbox" className="accent-[#FF6C37]" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />
            Overwrite existing keys
          </label>
          <span className="font-mono text-pm-mute">Detected {parsed.length} valid key(s)</span>
        </div>
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className={btnPrimary}
            disabled={parsed.length === 0}
            onClick={() => void onImport(parsed, overwrite)}
          >
            Import {parsed.length} Secret(s)
          </button>
        </div>
      </div>
    </Modal>
  );
}

function CompareEnvironmentsView({
  project,
  folderPath,
  onAddMissing,
  onEditSecret,
}: {
  project: SecretProject;
  folderPath: string;
  onAddMissing: (envSlug: string, key: string) => void;
  onEditSecret: (secret: SecretItem) => void;
}) {
  const keys = useMemo(() => {
    const set = new Set<string>();
    for (const s of project.secrets) {
      if (s.path === folderPath) set.add(s.key);
    }
    return [...set].sort();
  }, [project.secrets, folderPath]);

  return (
    <div className="overflow-x-auto rounded-lg border border-pm-border bg-pm-panel">
      <div className="border-b border-pm-border px-4 py-2.5 text-xs text-pm-mute">
        Comparing folder <span className="font-mono text-white">{folderPath}</span> across {project.environments.length} environment(s)
      </div>
      <table className="w-full border-collapse text-left text-xs">
        <thead>
          <tr className="border-b border-pm-border bg-[#242424] font-mono text-[11px] uppercase text-pm-mute">
            <th className="px-3 py-2.5">Secret Key</th>
            {project.environments.map((e) => (
              <th key={e.slug} className="px-3 py-2.5">
                {e.name} ({e.slug})
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-pm-border/60">
          {keys.length === 0 ? (
            <tr>
              <td colSpan={project.environments.length + 1} className="px-4 py-8 text-center text-pm-mute">
                No secrets at path {folderPath} to compare yet.
              </td>
            </tr>
          ) : (
            keys.map((key) => (
              <tr key={key} className="hover:bg-white/[0.02]">
                <td className="px-3 py-2.5 font-mono font-medium text-white">{key}</td>
                {project.environments.map((env) => {
                  const found = project.secrets.find((s) => s.environment === env.slug && s.path === folderPath && s.key === key);
                  return (
                    <td key={env.slug} className="px-3 py-2.5">
                      {found ? (
                        <button
                          type="button"
                          onClick={() => onEditSecret(found)}
                          className="inline-flex items-center gap-1.5 rounded bg-emerald-500/15 px-2 py-0.5 font-mono text-[11px] text-emerald-300 hover:bg-emerald-500/25"
                        >
                          <span>Set (v{found.version})</span>
                        </button>
                      ) : (
                        <button
                          type="button"
                          onClick={() => onAddMissing(env.slug, key)}
                          className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 font-mono text-[11px] text-amber-300 hover:bg-amber-500/25"
                        >
                          Missing · + Add
                        </button>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))
          )}
        </tbody>
      </table>
    </div>
  );
}

function AuditLogsView({ project }: { project: SecretProject }) {
  const [filter, setFilter] = useState('');
  const logs = useMemo(() => {
    const q = filter.trim().toLowerCase();
    if (!q) return project.auditLogs;
    return project.auditLogs.filter(
      (l) =>
        l.action.toLowerCase().includes(q) ||
        l.detail.toLowerCase().includes(q) ||
        (l.environment ?? '').toLowerCase().includes(q) ||
        (l.target ?? '').toLowerCase().includes(q),
    );
  }, [project.auditLogs, filter]);

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs text-pm-mute">Newest events first (secret values are never stored in audit logs).</span>
        <input
          type="search"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Filter audit logs…"
          className="pm-input w-56 text-xs"
        />
      </div>
      <div className="overflow-x-auto rounded-lg border border-pm-border bg-pm-panel">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-pm-border bg-[#242424] font-mono text-[11px] uppercase text-pm-mute">
              <th className="px-3 py-2">Timestamp</th>
              <th className="px-3 py-2">Action</th>
              <th className="px-3 py-2">Scope</th>
              <th className="px-3 py-2">Actor</th>
              <th className="px-3 py-2">Detail</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-pm-border/60">
            {logs.length === 0 ? (
              <tr>
                <td colSpan={5} className="px-4 py-8 text-center text-pm-mute">
                  No matching audit log entries.
                </td>
              </tr>
            ) : (
              logs.map((l) => (
                <tr key={l.id} className="hover:bg-white/[0.02]">
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-pm-mute">{formatTime(l.timestamp)}</td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono">
                    <span className="rounded bg-white/10 px-1.5 py-0.5 text-[11px] text-neon-cyan">{l.action}</span>
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-pm-mute">
                    {l.environment ? `${l.environment}${l.path ? `:${l.path}` : ''}` : 'project'}
                  </td>
                  <td className="whitespace-nowrap px-3 py-2 font-mono text-pm-text">{l.actor}</td>
                  <td className="px-3 py-2 text-pm-text">{l.detail}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
