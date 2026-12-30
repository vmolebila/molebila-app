import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { indexCollection, nodeKey, type RequestLocation } from '../lib/location';
import { filterTree, findItem, isFolder } from '../lib/tree';
import type { Doc } from '../lib/types';
import { ActionMenu, MethodBadge, btnGhost } from './ui';

export interface SidebarActions {
  onOpen: (collection: Doc, item: Doc) => void;
  onNewCollection: () => void;
  onImport: () => void;
  onRenameCollection: (c: Doc) => void;
  onDeleteCollection: (c: Doc) => void;
  onDuplicateCollection: (c: Doc) => void;
  onExportCollection: (c: Doc) => void;
  onExportFolder: (c: Doc, folder: Doc) => void;
  onVariables: (c: Doc) => void;
  onAddRequest: (c: Doc, folderId: string | null) => void;
  onAddFolder: (c: Doc, parentId: string | null) => void;
  onRenameItem: (c: Doc, item: Doc) => void;
  onDeleteItem: (c: Doc, item: Doc) => void;
  onDuplicateItem: (c: Doc, item: Doc) => void;
}

/** Scroll request: `key` is a row's data-node value; `seq` changes on every reveal. */
export interface RevealTarget {
  key: string;
  seq: number;
}

interface Props {
  collections: Doc[];
  warnings: string[];
  loading: boolean;
  /** Location of the active tab's request (null for ad-hoc requests). */
  activeLocation: RequestLocation | null;
  revealTarget: RevealTarget | null;
  /** Manual "Locate active request" (works when auto-reveal is off). */
  onLocate: () => void;
  actions: SidebarActions;
  /** Ids of collapsed collections/folders (persisted in the auto-saved workspace). */
  collapsedIds: string[];
  onToggle: (id: string) => void;
}

const idOf = (c: Doc): string => c.info._postman_id;

interface NodeProps {
  c: Doc;
  items: Doc[];
  open: boolean;
  searching: boolean;
  /** Collapsed folder ids of this collection (memo key); `collapsed` itself is not compared. */
  collapsedSig: string;
  collapsed: Set<string>;
  /** Only set for the collection that owns the active request. */
  activeItemId: string | undefined;
  a: SidebarActions;
  toggle: (id: string) => void;
}

/** One collection subtree. Memoized: switching tabs re-renders only the old and the new owning collection. */
const CollectionNode = memo(
  function CollectionNode({ c, items, open, searching, collapsed, activeItemId, a, toggle }: NodeProps) {
    const id = idOf(c);
    const active = activeItemId !== undefined;
    const renderItems = (list: Doc[], depth: number) =>
      list.map((it) => {
        const pad = { paddingLeft: 8 + depth * 14 };
        if (isFolder(it)) {
          const fOpen = searching || !collapsed.has(it.id);
          return (
            <li key={it.id} role="treeitem" aria-expanded={fOpen}>
              <div className="group mx-2 flex items-center gap-1 rounded-[10px] pr-1 hover:bg-surface-container" style={pad} data-node={nodeKey(id, it.id)}>
                <button onClick={() => toggle(it.id)} className="flex min-w-0 flex-1 items-center gap-1.5 py-1 text-left text-[13px]" data-testid={`folder-${it.name}`}>
                  <span aria-hidden="true" className="w-3 text-[11px] text-pm-mute">{fOpen ? '▾' : '▸'}</span>
                  <span aria-hidden="true">📁</span>
                  <span className="truncate">{it.name}</span>
                </button>
                <ActionMenu
                  label={`Folder actions: ${it.name}`}
                  items={[
                    { label: 'Add request', onClick: () => a.onAddRequest(c, it.id) },
                    { label: 'Add folder', onClick: () => a.onAddFolder(c, it.id) },
                    { label: 'Rename', onClick: () => a.onRenameItem(c, it) },
                    { label: 'Duplicate', onClick: () => a.onDuplicateItem(c, it) },
                    { label: 'Export', onClick: () => a.onExportFolder(c, it) },
                    { label: 'Delete', onClick: () => a.onDeleteItem(c, it), danger: true },
                  ]}
                />
              </div>
              {fOpen && <ul role="group">{renderItems(it.item, depth + 1)}</ul>}
            </li>
          );
        }
        const sel = it.id === activeItemId;
        return (
          <li key={it.id} role="treeitem" aria-selected={sel}>
            <div className={`group mx-2 flex items-center gap-1 rounded-[10px] border pr-1 ${sel ? 'border-outline-variant bg-surface-lowest' : 'border-transparent hover:bg-surface-container'}`} style={pad} data-node={nodeKey(id, it.id)} data-active={sel || undefined}>
              <button onClick={() => a.onOpen(c, it)} className="flex min-w-0 flex-1 items-center gap-2 py-1 text-left text-[13px]" data-testid={`request-${it.name}`}>
                <span className="w-9 shrink-0"><MethodBadge method={String(it.request?.method ?? 'GET').toUpperCase()} /></span>
                <span className="truncate">{it.name}</span>
              </button>
              <ActionMenu
                label={`Request actions: ${it.name}`}
                items={[
                  { label: 'Rename', onClick: () => a.onRenameItem(c, it) },
                  { label: 'Duplicate', onClick: () => a.onDuplicateItem(c, it) },
                  { label: 'Delete', onClick: () => a.onDeleteItem(c, it), danger: true },
                ]}
              />
            </div>
          </li>
        );
      });

    return (
      <li role="treeitem" aria-expanded={open} data-testid={`collection-${c.info.name}`} data-active={active || undefined}>
        <div className={`group mx-2 flex items-center gap-1 rounded-[10px] px-1 hover:bg-surface-container ${active ? 'bg-secondary-container/50' : ''}`} data-node={nodeKey(id)}>
          <button onClick={() => toggle(id)} className="flex min-w-0 flex-1 items-center gap-1.5 px-1 py-1.5 text-left text-[13px] font-medium" data-testid={`collection-toggle-${c.info.name}`}>
            <span aria-hidden="true" className="w-3 text-[11px] text-pm-mute">{open ? '▾' : '▸'}</span>
            <span className={`truncate ${active ? 'text-pm-text' : ''}`}>{c.info.name}</span>
            {active && <span aria-hidden="true" title="Contains the active request" className="ml-1 h-1.5 w-1.5 shrink-0 rounded-full bg-pm-orange" />}
          </button>
          <ActionMenu
            label={`Collection actions: ${c.info.name}`}
            items={[
              { label: 'Add request', onClick: () => a.onAddRequest(c, null) },
              { label: 'Add folder', onClick: () => a.onAddFolder(c, null) },
              { label: 'Variables', onClick: () => a.onVariables(c) },
              { label: 'Rename', onClick: () => a.onRenameCollection(c) },
              { label: 'Duplicate', onClick: () => a.onDuplicateCollection(c) },
              { label: 'Export', onClick: () => a.onExportCollection(c) },
              { label: 'Delete', onClick: () => a.onDeleteCollection(c), danger: true },
            ]}
          />
        </div>
        {open && (
          <ul role="group">
            {renderItems(items, 1)}
            {items.length === 0 && <li className="py-1 pl-8 text-xs text-pm-mute">Empty collection</li>}
          </ul>
        )}
      </li>
    );
  },
  (p, n) => p.c === n.c && p.items === n.items && p.open === n.open && p.searching === n.searching && p.collapsedSig === n.collapsedSig && p.activeItemId === n.activeItemId && p.a === n.a && p.toggle === n.toggle,
);

export default function Sidebar({ collections, warnings, loading, activeLocation, revealTarget, onLocate, actions, collapsedIds, onToggle }: Props) {
  const [q, setQ] = useState('');
  const collapsed = useMemo(() => new Set(collapsedIds), [collapsedIds]);
  const searching = q.trim() !== '';
  const treeRef = useRef<HTMLDivElement>(null);

  // Stable callbacks so memoized collection nodes skip re-rendering when the page re-renders.
  const latest = useRef({ actions, onToggle });
  latest.current = { actions, onToggle };
  const a = useMemo<SidebarActions>(() => {
    const call =
      <K extends keyof SidebarActions>(k: K) =>
      (...args: Parameters<SidebarActions[K]>) =>
        (latest.current.actions[k] as (...x: Parameters<SidebarActions[K]>) => void)(...args);
    return {
      onOpen: call('onOpen'),
      onNewCollection: call('onNewCollection'),
      onImport: call('onImport'),
      onRenameCollection: call('onRenameCollection'),
      onDeleteCollection: call('onDeleteCollection'),
      onDuplicateCollection: call('onDuplicateCollection'),
      onExportCollection: call('onExportCollection'),
      onExportFolder: call('onExportFolder'),
      onVariables: call('onVariables'),
      onAddRequest: call('onAddRequest'),
      onAddFolder: call('onAddFolder'),
      onRenameItem: call('onRenameItem'),
      onDeleteItem: call('onDeleteItem'),
      onDuplicateItem: call('onDuplicateItem'),
    };
  }, []);
  const toggle = useCallback((id: string) => latest.current.onToggle(id), []);

  const visible = useMemo(
    () =>
      collections
        .map((c) => ({ c, items: filterTree(c.item, q) }))
        .filter(({ c, items }) => !searching || items.length > 0 || String(c.info.name).toLowerCase().includes(q.trim().toLowerCase())),
    [collections, q, searching],
  );

  // The search filter is never changed automatically; a hint offers to show the hidden active request.
  const activeHidden = useMemo(() => {
    if (!searching || !activeLocation) return false;
    const v = visible.find((x) => idOf(x.c) === activeLocation.collectionId);
    return !v || !findItem(v.items, activeLocation.itemId);
  }, [searching, activeLocation, visible]);

  useEffect(() => {
    if (!revealTarget) return;
    const el = treeRef.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(revealTarget.key)}"]`);
    if (!el) return;
    const reduce = typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    // nearest: no scrolling when the row is already visible; scrollIntoView never moves focus
    el.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: reduce ? 'auto' : 'smooth' });
  }, [revealTarget]);

  const locate = () => {
    if (activeHidden) setQ('');
    onLocate();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex items-center gap-2 border-b border-pm-border p-2">
        <button onClick={actions.onNewCollection} className={`${btnGhost} flex-1 !py-1`} data-testid="new-collection">
          New
        </button>
        <button onClick={actions.onImport} className={`${btnGhost} flex-1 !py-1`} data-testid="import-btn">
          Import
        </button>
        <button
          onClick={locate}
          disabled={!activeLocation}
          aria-label="Locate active request in collection"
          title={activeLocation ? 'Locate active request in collection' : 'The active request is not saved in a collection'}
          className={`${btnGhost} !px-2 !py-1`}
          data-testid="locate-btn"
        >
          <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
            <circle cx="12" cy="12" r="7" />
            <circle cx="12" cy="12" r="2" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3" />
          </svg>
        </button>
      </div>
      <div className="border-b border-pm-border p-2">
        <input aria-label="Search collections" className="pm-input w-full" placeholder="Search collections" value={q} onChange={(e) => setQ(e.target.value)} />
        {activeHidden && (
          <button onClick={locate} data-testid="locate-hint" className="mt-1.5 flex w-full items-center gap-1 text-left text-[11px] text-pm-mute hover:text-on-surface">
            Active request hidden by search · <span className="text-pm-orange">Show</span>
          </button>
        )}
      </div>
      <div className="px-4 pb-1 pt-3 text-[12px] font-medium text-pm-mute">Collections</div>
      <div ref={treeRef} className="pm-scroll min-h-0 flex-1 overflow-y-auto pb-4">
        {loading && <p className="p-3 text-xs text-pm-mute">Loading…</p>}
        {!loading && collections.length === 0 && (
          <p className="p-3 text-xs text-pm-mute" data-testid="no-collections">
            No collections yet. Click New to create one, or Import a Postman collection.
          </p>
        )}
        {!loading && collections.length > 0 && visible.length === 0 && <p className="p-3 text-xs text-pm-mute">No matches.</p>}
        <ul role="tree" aria-label="Collections">
          {visible.map(({ c, items }) => {
            const id = idOf(c);
            const folders = indexCollection(c).folders;
            return (
              <CollectionNode
                key={id}
                c={c}
                items={items}
                open={searching || !collapsed.has(id)}
                searching={searching}
                collapsed={collapsed}
                collapsedSig={collapsedIds.filter((x) => folders.has(x)).join(',')}
                activeItemId={activeLocation?.collectionId === id ? activeLocation.itemId : undefined}
                a={a}
                toggle={toggle}
              />
            );
          })}
        </ul>
        {warnings.length > 0 && (
          <div className="m-2 rounded border border-warning/40 bg-warning/10 p-2 text-[11px] text-warning" role="alert" data-testid="load-warnings">
            {warnings.map((w) => (
              <p key={w}>{w}</p>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
