import { DEFAULT_PROJECT_ID, type LiteDbaProject } from '../../../shared/litedba';

interface Props {
  projects: LiteDbaProject[];
  value: string;
  onChange: (id: string) => void;
  onCreate: () => void;
  onRename: (p: LiteDbaProject) => void;
  onDelete: (p: LiteDbaProject) => void;
}

const btn = 'rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] text-slate-300 transition hover:border-neon-cyan/50 hover:text-white';

/** Header control: pick the Lite DBA project, plus New / Rename / Delete. */
export default function ProjectSwitcher({ projects, value, onChange, onCreate, onRename, onDelete }: Props) {
  const current = projects.find((p) => p.id === value);
  return (
    <div className="flex items-center gap-1.5">
      <label className="sr-only" htmlFor="litedba-project">
        Project
      </label>
      <select
        id="litedba-project"
        data-testid="litedba-project-switcher"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="max-w-[14rem] rounded-lg border border-white/15 bg-black/40 px-2 py-1 text-xs text-white outline-none focus:border-neon-cyan"
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.source?.kind === 'dbeaver' ? ' (DBeaver)' : ''}
          </option>
        ))}
      </select>
      <button type="button" className={btn} onClick={onCreate} title="New project" aria-label="New project" data-testid="litedba-project-new">
        +
      </button>
      {current && (
        <button type="button" className={btn} onClick={() => onRename(current)} title="Rename project" aria-label="Rename project">
          ✎
        </button>
      )}
      {current && current.id !== DEFAULT_PROJECT_ID && (
        <button
          type="button"
          className={`${btn} text-error hover:border-error/50`}
          onClick={() => onDelete(current)}
          title="Delete project"
          aria-label="Delete project"
          data-testid="litedba-project-delete"
        >
          ✕
        </button>
      )}
    </div>
  );
}
