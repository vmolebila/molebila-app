import { useState } from 'react';
import { DEFAULT_LIST_ID, DEFAULT_PROJECT_ID, type Structure, type StructureKind } from '../../../shared/task';
import type { Place } from '../../../shared/taskQuery';

export interface SidebarActions {
  onAdd: (kind: StructureKind, parent: { projectId?: string; folderId?: string }) => void;
  onRename: (kind: StructureKind, id: string, current: string) => void;
  onDelete: (kind: StructureKind, id: string, name: string) => void;
  /** A task was dropped on a list in the sidebar. */
  onMoveTask: (taskId: string, listId: string) => void;
}

const iconBtn = 'rounded px-1 text-[11px] text-on-surface-variant hover:bg-surface-high hover:text-on-surface focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent';

function Row({
  label,
  count,
  depth,
  active,
  onSelect,
  actions,
  testId,
  onDropId,
}: {
  label: string;
  count: number;
  depth: number;
  active: boolean;
  onSelect: () => void;
  actions?: React.ReactNode;
  testId?: string;
  onDropId?: (taskId: string) => void;
}) {
  const [over, setOver] = useState(false);
  return (
    <li>
      <div
        className={`group flex items-center rounded-[10px] pr-1 ${over ? 'ring-2 ring-accent' : ''} ${active ? 'bg-secondary-container font-medium text-on-secondary-container' : 'text-on-surface-variant hover:bg-surface-container'}`}
        style={{ paddingLeft: 6 + depth * 12 }}
        onDragOver={onDropId ? (e) => (e.preventDefault(), setOver(true)) : undefined}
        onDragLeave={onDropId ? () => setOver(false) : undefined}
        onDrop={
          onDropId
            ? (e) => {
                e.preventDefault();
                setOver(false);
                const id = e.dataTransfer.getData('text/plain');
                if (id) onDropId(id);
              }
            : undefined
        }
      >
        <button type="button" data-testid={testId} aria-current={active ? 'true' : undefined} onClick={onSelect} className="flex min-w-0 flex-1 items-center gap-2 rounded py-1 text-left text-[13px] focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent">
          <span className="truncate">{label}</span>
          {count > 0 && <span className="ml-auto rounded bg-surface-high px-1.5 text-[11px] text-on-surface-variant">{count}</span>}
        </button>
        <span className="flex opacity-0 focus-within:opacity-100 group-hover:opacity-100">{actions}</span>
      </div>
    </li>
  );
}

export default function Sidebar({
  structure,
  counts,
  total,
  place,
  onPlace,
  actions,
}: {
  structure: Structure;
  /** Open (not done, not archived) task count by list id. */
  counts: Record<string, number>;
  total: number;
  place: Place;
  onPlace: (p: Place) => void;
  actions: SidebarActions;
}) {
  const is = (kind: string, id: string) => place?.kind === kind && place.id === id;
  const sum = (ids: string[]) => ids.reduce((n, id) => n + (counts[id] ?? 0), 0);
  const projects = [...structure.projects].sort((a, b) => a.order - b.order);
  return (
    <nav aria-label="Project, folder dan list" className="flex min-h-0 flex-1 flex-col" data-testid="task-sidebar">
      <div className="flex items-center justify-between px-3 py-2">
        <span className="text-[12px] font-medium text-on-surface-variant">Project</span>
        <button type="button" data-testid="add-project" className={iconBtn} aria-label="Tambah project" onClick={() => actions.onAdd('projects', {})}>
          + Project
        </button>
      </div>
      <ul className="flex-1 overflow-auto px-2 pb-3 pm-scroll">
        <Row label="Semua task" count={total} depth={0} active={place === null} onSelect={() => onPlace(null)} testId="place-all" />
        {projects.map((p) => {
          const folders = structure.folders.filter((f) => f.projectId === p.id).sort((a, b) => a.order - b.order);
          const lists = structure.lists.filter((l) => l.projectId === p.id);
          const rootLists = lists.filter((l) => !l.folderId).sort((a, b) => a.order - b.order);
          return (
            <li key={p.id} className="mt-2">
              <ul>
                <Row
                  label={p.name}
                  depth={0}
                  count={sum(lists.map((l) => l.id))}
                  active={is('project', p.id)}
                  onSelect={() => onPlace({ kind: 'project', id: p.id })}
                  testId={`place-project-${p.name}`}
                  actions={
                    <>
                      <button type="button" className={iconBtn} aria-label={`Tambah folder di ${p.name}`} title="Tambah folder" onClick={() => actions.onAdd('folders', { projectId: p.id })}>
                        ▤+
                      </button>
                      <button type="button" className={iconBtn} aria-label={`Tambah list di ${p.name}`} title="Tambah list" onClick={() => actions.onAdd('lists', { projectId: p.id })}>
                        ≡+
                      </button>
                      <button type="button" className={iconBtn} aria-label={`Ubah nama ${p.name}`} title="Ubah nama" onClick={() => actions.onRename('projects', p.id, p.name)}>
                        ✎
                      </button>
                      {p.id !== DEFAULT_PROJECT_ID && (
                        <button type="button" className={iconBtn} aria-label={`Hapus ${p.name}`} title="Hapus" onClick={() => actions.onDelete('projects', p.id, p.name)}>
                          ✕
                        </button>
                      )}
                    </>
                  }
                />
                {folders.map((f) => {
                  const fl = lists.filter((l) => l.folderId === f.id).sort((a, b) => a.order - b.order);
                  return (
                    <li key={f.id}>
                      <ul>
                        <Row
                          label={`▸ ${f.name}`}
                          depth={1}
                          count={sum(fl.map((l) => l.id))}
                          active={is('folder', f.id)}
                          onSelect={() => onPlace({ kind: 'folder', id: f.id })}
                          testId={`place-folder-${f.name}`}
                          actions={
                            <>
                              <button type="button" className={iconBtn} aria-label={`Tambah list di ${f.name}`} title="Tambah list" onClick={() => actions.onAdd('lists', { projectId: p.id, folderId: f.id })}>
                                ≡+
                              </button>
                              <button type="button" className={iconBtn} aria-label={`Ubah nama ${f.name}`} title="Ubah nama" onClick={() => actions.onRename('folders', f.id, f.name)}>
                                ✎
                              </button>
                              <button type="button" className={iconBtn} aria-label={`Hapus ${f.name}`} title="Hapus" onClick={() => actions.onDelete('folders', f.id, f.name)}>
                                ✕
                              </button>
                            </>
                          }
                        />
                        {fl.map((l) => (
                          <ListRow key={l.id} id={l.id} name={l.name} depth={2} count={counts[l.id] ?? 0} active={is('list', l.id)} onPlace={onPlace} actions={actions} />
                        ))}
                      </ul>
                    </li>
                  );
                })}
                {rootLists.map((l) => (
                  <ListRow key={l.id} id={l.id} name={l.name} depth={1} count={counts[l.id] ?? 0} active={is('list', l.id)} onPlace={onPlace} actions={actions} />
                ))}
              </ul>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

function ListRow({ id, name, depth, count, active, onPlace, actions }: { id: string; name: string; depth: number; count: number; active: boolean; onPlace: (p: Place) => void; actions: SidebarActions }) {
  return (
    <Row
      label={name}
      depth={depth}
      count={count}
      active={active}
      onSelect={() => onPlace({ kind: 'list', id })}
      testId={`place-list-${name}`}
      onDropId={(taskId) => actions.onMoveTask(taskId, id)}
      actions={
        <>
          <button type="button" className={iconBtn} aria-label={`Ubah nama ${name}`} title="Ubah nama" onClick={() => actions.onRename('lists', id, name)}>
            ✎
          </button>
          {id !== DEFAULT_LIST_ID && (
            <button type="button" className={iconBtn} aria-label={`Hapus ${name}`} title="Hapus" onClick={() => actions.onDelete('lists', id, name)}>
              ✕
            </button>
          )}
        </>
      }
    />
  );
}
