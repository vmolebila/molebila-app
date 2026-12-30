import { DEFAULT_PROJECT_ID, type LiteDbaProject } from '../../../shared/litedba';
import { Dropdown, type DropdownItem } from '../Dropdown';
interface Props {
  projects: LiteDbaProject[];
  value: string;
  onChange: (id: string) => void;
  onCreate: () => void;
  onRename: (p: LiteDbaProject) => void;
  onDelete: (p: LiteDbaProject) => void;
  onImport: () => void;
}
const Icon = ({ d }: { d: string[] }) => (
  <svg viewBox="0 0 24 24" className="h-4 w-4 shrink-0" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {d.map((p) => (
      <path key={p} d={p} />
    ))}
  </svg>
);
/** Sidebar control: the Lite DBA project (workspace) dropdown and a "more" menu with Add, Edit, Delete and Import. */
export default function ProjectSwitcher({ projects, value, onChange, onCreate, onRename, onDelete, onImport }: Props) {
  const current = projects.find((p) => p.id === value);
  const items: DropdownItem[] = [
    { id: 'litedba-project-new', label: 'Add workspace', icon: <Icon d={['M12 5v14', 'M5 12h14']} />, onSelect: onCreate },
    ...(current ? [{ id: 'litedba-project-rename', label: 'Edit workspace', icon: <Icon d={['M12 20h9', 'M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z']} />, onSelect: () => onRename(current) }] : []),
    ...(current && current.id !== DEFAULT_PROJECT_ID ? [{ id: 'litedba-project-delete', label: 'Delete workspace', icon: <Icon d={['M3 6h18', 'M8 6V4h8v2', 'M6 6l1 14h10l1-14']} />, onSelect: () => onDelete(current) }] : []),
    { id: 'litedba-import-open', label: 'Import DBeaver', icon: <Icon d={['M12 3v12', 'M7 8l5-5 5 5', 'M5 21h14']} />, onSelect: onImport },
  ];
  return (
    <div className="flex w-full items-center gap-1.5">
      <label className="sr-only" htmlFor="litedba-project">
        Workspace
      </label>
      <select
        id="litedba-project"
        data-testid="litedba-project-switcher"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="min-w-0 flex-1 rounded-[10px] border border-control bg-surface-lowest px-2 py-1.5 text-xs text-on-surface outline-none focus:border-accent"
      >
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
            {p.source?.kind === 'dbeaver' ? ' (DBeaver)' : ''}
          </option>
        ))}
      </select>
      <Dropdown
        testId="litedba-project-menu"
        triggerTestId="litedba-project-more"
        label="Workspace actions"
        align="right"
        items={items}
        menuClassName="min-w-[11rem] text-[13px]"
        triggerClassName="flex h-8 w-8 shrink-0 items-center justify-center rounded-[10px] border border-outline-variant text-on-surface-variant hover:bg-surface-container hover:text-on-surface focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent aria-expanded:bg-surface-container"
        trigger={
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="currentColor" aria-hidden="true">
            <circle cx="12" cy="5" r="1.8" />
            <circle cx="12" cy="12" r="1.8" />
            <circle cx="12" cy="19" r="1.8" />
          </svg>
        }
      />
    </div>
  );
}
