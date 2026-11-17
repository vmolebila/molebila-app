import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { buildVarMap, type VarMap } from '../../shared/resolver';
import { pickNewest } from '../../shared/workspace';
import { EnvSelector, EnvironmentManager, QuickLook } from '../components/Environments';
import { ImportModal, SaveModal, VariablesModal, type SaveResult } from '../components/Modals';
import RequestBuilder from '../components/RequestBuilder';
import ResponsePanel from '../components/ResponsePanel';
import Sidebar, { type RevealTarget, type SidebarActions } from '../components/Sidebar';
import { ConfirmModal, MethodBadge, Modal, PromptModal, btn, btnGhost } from '../components/ui';
import { api, download, envApi, logsApi, runCorsCheck, sendRequest, settingsApi, unresolvedIn, workspaceApi, type SendContext } from '../lib/api';
import DataImport from '../components/DataImport';
import LogsPanel from '../components/LogsPanel';
import SettingsModal from '../components/SettingsModal';
import { DEFAULT_CURL_PREFS, type CurlPrefs } from '../lib/curl';
import { draftFromCurl, isCurlCommand } from '../lib/curlImport';
import { mkKV, paramsFromUrl, withTrailingEmpty } from '../lib/kv';
import { AutoSaver, LS_KEY, httpTransport, installLifecycleFlush, readLocal, type SaveStatus, type SnapshotData, type StorageLike } from '../lib/autosave';
import { draftToItem, itemToDraft, newDraft } from '../lib/postman';
import { draftToTab, restoreSession, type RestoredSession } from '../lib/session';
import { addFolder, addItem, duplicateItem, findItem, removeItem, renameItem, replaceItem } from '../lib/tree';
import { ancestorIds, buildLocationIndex, expandFor, locate, locateFolder, nodeKey, revealKeyOf, type RequestLocation } from '../lib/location';
import type { Doc, Draft, Resolution } from '../lib/types';
import { VarContext } from '../lib/varContext';

type ModalState =
  | { type: 'prompt'; title: string; label: string; initial?: string; confirm: string; onSubmit: (v: string) => void }
  | { type: 'confirm'; title: string; message: string; confirm: string; onConfirm: () => void }
  | { type: 'import' }
  | { type: 'save'; uid: string }
  | { type: 'vars'; collectionId: string }
  | { type: 'envs'; initialId?: string | null }
  | { type: 'settings'; section?: 'general' | 'data' }
  | { type: 'data-import'; backupId?: string };

const cid = (c: Doc): string => c.info._postman_id;
const EMPTY_GLOBALS: Doc = { id: 'globals', name: 'Globals', values: [], _postman_variable_scope: 'globals' };
const COLLECTION_SYNC_MS = 800;
const OTHER_TAB_NOTICE = 'This workspace was changed in another browser tab (newer revision). Last write wins: your next change here will overwrite it. Reload this page to load the other version.';
const CONFLICT_NOTICE = 'The saved workspace had a newer revision from another tab or window. Last write wins: it was overwritten with this tab\'s state.';

function getStorage(): StorageLike | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const hhmmss = (t?: number) => (t ? new Date(t).toLocaleTimeString('en-GB', { hour12: false }) : '');

interface PageState {
  tabs: Draft[];
  activeUid: string;
  envId: string | null;
  collapsed: string[];
  autoSaveToCollection: boolean;
  curl: CurlPrefs;
  logsSeenAt: number;
}
const toData = (s: PageState): SnapshotData => ({
  tabs: s.tabs.map(draftToTab),
  activeUid: s.activeUid,
  environmentId: s.envId,
  collapsed: s.collapsed,
  autoSaveToCollection: s.autoSaveToCollection,
  curl: s.curl,
  logsSeenAt: s.logsSeenAt,
});

/** Rebuild an editable draft from a request-log entry (raw {{variables}} when available). */
function draftFromLog(e: Doc, origin: string): Draft {
  const d = e.draft ?? {};
  const rows = (r: unknown) => withTrailingEmpty(Array.isArray(r) ? r.map((x: Doc) => mkKV(String(x.key ?? ''), String(x.value ?? ''), x.enabled !== false)) : []);
  const url = typeof d.url === 'string' && d.url ? d.url : String(e.resolvedUrl ?? '');
  const a = d.auth ?? {};
  const b = d.body ?? {};
  return newDraft(origin, {
    name: e.requestName ? `${e.requestName} (from log)` : 'Untitled Request',
    method: (String(d.method ?? e.method ?? 'GET').toUpperCase() as Draft['method']) || 'GET',
    url,
    params: withTrailingEmpty(paramsFromUrl(url, [])),
    headers: rows(d.headers),
    auth: { type: ['bearer', 'basic', 'apikey'].includes(a.type) ? a.type : 'none', token: a.token ?? '', username: a.username ?? '', password: a.password ?? '', key: a.key ?? '', value: a.value ?? '', in: a.in === 'query' ? 'query' : 'header' },
    body: { mode: ['raw', 'urlencoded', 'formdata'].includes(b.mode) ? b.mode : 'none', rawType: ['json', 'text', 'xml'].includes(b.rawType) ? b.rawType : 'json', raw: b.raw ?? '', urlencoded: rows(b.urlencoded), formdata: rows(b.formdata) },
    dirty: true,
  });
}

/** "Collection / Folder / Request" of the active request; each segment reveals that node in the sidebar. */
function Breadcrumb({ loc, onReveal }: { loc: RequestLocation; onReveal: (t: { folderId?: string; request?: boolean }) => void }) {
  const seg = 'max-w-[14rem] truncate rounded px-1 hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange';
  const sep = (
    <span aria-hidden="true" className="text-pm-border">
      /
    </span>
  );
  return (
    <nav aria-label="Request location" data-testid="breadcrumb" className="flex min-w-0 flex-wrap items-center gap-0.5 px-2 pt-2 text-[12px] text-pm-mute">
      <button className={seg} onClick={() => onReveal({})} title="Show collection in sidebar" data-testid="crumb-collection">
        {loc.collectionName}
      </button>
      {loc.folders.map((f) => (
        <span key={f.id} className="contents">
          {sep}
          <button className={seg} onClick={() => onReveal({ folderId: f.id })} title="Show folder in sidebar" data-testid={`crumb-folder-${f.name}`}>
            {f.name}
          </button>
        </span>
      ))}
      {sep}
      <button className={`${seg} text-pm-text`} aria-current="location" onClick={() => onReveal({ request: true })} title="Show request in sidebar" data-testid="crumb-request">
        {loc.name}
      </button>
    </nav>
  );
}

function SaveIndicator({ status }: { status: SaveStatus }) {
  const map: Record<SaveStatus['state'], { text: string; cls: string }> = {
    idle: { text: 'Auto-save on', cls: 'text-pm-mute' },
    saving: { text: 'Saving…', cls: 'text-pm-mute' },
    saved: { text: `All changes saved · ${hhmmss(status.savedAt)}`, cls: 'text-[#3ddc84]' },
    error: { text: 'Save failed (retrying)', cls: 'text-[#ff6b6b]' },
    'too-large': { text: 'Save failed: workspace too large', cls: 'text-[#ff6b6b]' },
  };
  const m = map[status.state];
  return (
    <span role="status" aria-live="polite" data-testid="autosave-status" data-state={status.state} title={status.message} className={`flex shrink-0 items-center whitespace-nowrap px-3 text-[11.5px] ${m.cls}`}>
      {m.text}
    </span>
  );
}

export default function TestApi() {
  const origin = window.location.origin;

  // ---------- boot: restore synchronously from the localStorage mirror ----------
  const [boot] = useState(() => {
    const storage = getStorage();
    const local = readLocal(storage);
    const fresh = newDraft(origin);
    const restored: RestoredSession = local.snapshot
      ? restoreSession(local.snapshot, origin)
      : { tabs: [fresh], activeUid: fresh.uid, environmentId: null, collapsed: [], autoSaveToCollection: false, curl: { ...DEFAULT_CURL_PREFS }, logsSeenAt: 0 };
    const init: PageState = { tabs: restored.tabs, activeUid: restored.activeUid, envId: restored.environmentId, collapsed: restored.collapsed, autoSaveToCollection: restored.autoSaveToCollection, curl: restored.curl, logsSeenAt: restored.logsSeenAt };
    return { storage, local, init, initJson: JSON.stringify(toData(init)) };
  });

  const [tabs, setTabs] = useState<Draft[]>(boot.init.tabs);
  const [activeUid, setActiveUid] = useState<string>(boot.init.activeUid);
  const [envId, setEnvId] = useState<string | null>(boot.init.envId);
  const [collapsed, setCollapsed] = useState<string[]>(boot.init.collapsed);
  const [autoSaveToCollection, setAutoSaveToCollection] = useState(boot.init.autoSaveToCollection);
  const [curlPrefs, setCurlPrefs] = useState<CurlPrefs>(boot.init.curl);
  const [logsSeenAt, setLogsSeenAt] = useState(boot.init.logsSeenAt);
  const [ready, setReady] = useState(false);
  const [settings, setSettings] = useState<Doc | null>(null);
  const [settingsReady, setSettingsReady] = useState(false);
  const [revealTarget, setRevealTarget] = useState<RevealTarget | null>(null);
  const [logsOpen, setLogsOpen] = useState(false);
  const [logsTick, setLogsTick] = useState(0);
  const [newLogs, setNewLogs] = useState(0);
  const [dataTick, setDataTick] = useState(0);

  const [collections, setCollections] = useState<Doc[]>([]);
  const [warnings, setWarnings] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [environments, setEnvironments] = useState<Doc[]>([]);
  const [globals, setGlobals] = useState<Doc>(EMPTY_GLOBALS);
  const [envsLoaded, setEnvsLoaded] = useState(false);

  const [modal, setModal] = useState<ModalState | null>(null);
  const [toast, setToast] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);
  const [banners, setBanners] = useState<string[]>(() => (boot.local.notice ? [boot.local.notice] : []));
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ state: 'idle' });
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [focusUid, setFocusUid] = useState<string | null>(null);
  const aborts = useRef<Record<string, AbortController>>({});

  const state = useRef({ tabs, collections, envId, activeUid, collapsed, autoSaveToCollection, curl: curlPrefs, logsSeenAt });
  state.current = { tabs, collections, envId, activeUid, collapsed, autoSaveToCollection, curl: curlPrefs, logsSeenAt };
  const pageState = (): PageState => ({ ...state.current });

  const active = tabs.find((t) => t.uid === activeUid) ?? tabs[0];

  const addBanner = useCallback((text: string) => setBanners((b) => (b.includes(text) ? b : [...b, text])), []);
  const notify = useCallback((kind: 'error' | 'ok', text: string) => {
    setToast({ kind, text });
    window.setTimeout(() => setToast((n) => (n && n.text === text ? null : n)), kind === 'ok' ? 3500 : 8000);
  }, []);

  // ---------- auto-saver ----------
  const saverRef = useRef<AutoSaver | null>(null);
  if (!saverRef.current) {
    saverRef.current = new AutoSaver({ save: httpTransport, storage: boot.storage, onStatus: setSaveStatus, onConflict: () => addBanner(CONFLICT_NOTICE) });
    saverRef.current.lastSavedAt = boot.local.snapshot?.savedAt ?? 0;
    saverRef.current.baseRevision = boot.local.snapshot?.revision ?? 0;
  }
  const saver = saverRef.current;
  const lastJson = useRef<string>(boot.initJson);

  useEffect(() => {
    document.title = 'TEST API · molebila';
  }, []);

  // Restore from the server copy when it is newer than the local mirror (other browser / cleared storage).
  useEffect(() => {
    let cancelled = false;
    workspaceApi
      .get()
      .then((r) => {
        if (cancelled) return;
        if (r.notice) addBanner(r.notice);
        const local = boot.local.snapshot;
        saver.baseRevision = r.snapshot?.revision ?? 0;
        saver.lastSavedAt = Math.max(saver.lastSavedAt, r.snapshot?.savedAt ?? 0);
        const best = pickNewest(local, r.snapshot);
        const untouched = JSON.stringify(toData(pageState())) === boot.initJson;
        if (best && best === r.snapshot && best !== local && untouched) {
          const s = restoreSession(best, origin);
          setTabs(s.tabs);
          setActiveUid(s.activeUid);
          setEnvId(s.environmentId);
          setCollapsed(s.collapsed);
          setAutoSaveToCollection(s.autoSaveToCollection);
          setCurlPrefs(s.curl);
          setLogsSeenAt(s.logsSeenAt);
          lastJson.current = JSON.stringify(toData({ tabs: s.tabs, activeUid: s.activeUid, envId: s.environmentId, collapsed: s.collapsed, autoSaveToCollection: s.autoSaveToCollection, curl: s.curl, logsSeenAt: s.logsSeenAt }));
        } else if (local && best === local) {
          lastJson.current = ''; // local mirror is newer: push it to the server
        }
      })
      .catch(() => {
        if (!cancelled) addBanner('Could not load the server copy of the workspace. Using the copy saved in this browser.');
      })
      .finally(() => {
        if (!cancelled) setReady(true);
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every change: mirror to localStorage now, debounced write to /api/workspace.
  useEffect(() => {
    if (!ready) return;
    const data = toData({ tabs, activeUid, envId, collapsed, autoSaveToCollection, curl: curlPrefs, logsSeenAt });
    const text = JSON.stringify(data);
    if (text === lastJson.current) return;
    lastJson.current = text;
    saver.schedule(data);
  }, [ready, tabs, activeUid, envId, collapsed, autoSaveToCollection, curlPrefs, logsSeenAt, saver]);

  // Settings live in data/settings.json. The auto-save toggle used to live only in the workspace
  // session: migrate it once, afterwards settings.json is the source of truth.
  const loadSettings = useCallback(async () => {
    try {
      let s = await settingsApi.get();
      if (s.warning) addBanner(s.warning);
      if (typeof s.general?.autoSaveToCollection !== 'boolean') s = await settingsApi.update({ general: { autoSaveToCollection: state.current.autoSaveToCollection } });
      else setAutoSaveToCollection(s.general.autoSaveToCollection);
      setSettings(s);
    } catch (e) {
      notify('error', `Could not load settings: ${(e as Error).message}`);
    } finally {
      setSettingsReady(true);
    }
  }, [addBanner, notify]);
  useEffect(() => {
    if (ready) void loadSettings();
  }, [ready, loadSettings]);

  const updateSettings = useCallback(
    async (patch: Doc) => {
      // optimistic: controls reflect the change immediately, the server answer then wins
      setSettings((s) => (s ? { ...s, ...Object.fromEntries(Object.entries(patch).map(([k, v]) => [k, v && typeof v === 'object' && !Array.isArray(v) ? { ...(s[k] ?? {}), ...v } : v])) } : s));
      try {
        setSettings(await settingsApi.update(patch));
      } catch (e) {
        notify('error', `Could not save settings: ${(e as Error).message}`);
      }
    },
    [notify],
  );
  const changeAutoSaveToCollection = (v: boolean) => {
    setAutoSaveToCollection(v);
    void updateSettings({ general: { autoSaveToCollection: v } });
  };

  // "New log entries" badge.
  const refreshBadge = useCallback(async () => {
    try {
      const r = await logsApi.list({ since: state.current.logsSeenAt || undefined, limit: 0 });
      setNewLogs(r.total);
    } catch {
      /* badge is best effort */
    }
  }, []);
  useEffect(() => {
    if (!ready) return;
    if (logsOpen) setNewLogs(0);
    else void refreshBadge();
  }, [ready, logsOpen, logsTick, logsSeenAt, refreshBadge]);
  const afterRequest = () => setLogsTick((t) => t + 1);
  const openLogs = () => {
    setLogsOpen(true);
    setLogsSeenAt(Date.now());
  };
  const closeLogs = useCallback(() => {
    setLogsOpen(false);
    setLogsSeenAt(Date.now());
  }, []);

  // Flush on route change / unmount, pagehide, visibilitychange; beforeunload warns only if unsaved.
  useEffect(() => installLifecycleFlush(saver, window, document), [saver]);

  // Another tab of this browser wrote a newer snapshot.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== LS_KEY || !e.newValue) return;
      try {
        const s = JSON.parse(e.newValue);
        if (typeof s.savedAt === 'number' && s.savedAt > saver.lastSavedAt) addBanner(OTHER_TAB_NOTICE);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [saver, addBanner]);

  // ---------- data loading ----------
  const reload = useCallback(async () => {
    try {
      const r = await api.list();
      setCollections(r.collections);
      setWarnings(r.warnings);
    } catch (e) {
      notify('error', `Could not load collections: ${(e as Error).message}`);
    } finally {
      setLoading(false);
    }
  }, [notify]);

  const reloadEnvs = useCallback(async () => {
    try {
      const [list, g] = await Promise.all([envApi.list(), envApi.getGlobals()]);
      setEnvironments(list.environments);
      setGlobals(g);
      const w = [...list.warnings, ...(g.warning ? [g.warning] : [])];
      if (w.length) addBanner(w.join(' '));
    } catch (e) {
      notify('error', `Could not load environments: ${(e as Error).message}`);
    } finally {
      setEnvsLoaded(true);
    }
  }, [notify, addBanner]);

  useEffect(() => {
    void reload();
    void reloadEnvs();
  }, [reload, reloadEnvs]);

  // Selected environment was deleted elsewhere.
  useEffect(() => {
    if (envsLoaded && envId && !environments.some((e) => e.id === envId)) setEnvId(null);
  }, [envsLoaded, envId, environments]);

  // Drop references to items/collections that no longer exist.
  useEffect(() => {
    if (loading) return;
    setTabs((ts) => {
      let changed = false;
      const next = ts.map((t) => {
        if (!t.ref) return t;
        const doc = collections.find((c) => cid(c) === t.ref!.collectionId);
        if (doc && findItem(doc.item, t.ref.itemId)) return t;
        changed = true;
        return { ...t, ref: undefined, dirty: true };
      });
      return changed ? next : ts;
    });
  }, [collections, loading]);

  // ---------- active request location + sidebar auto-reveal ----------
  const locationIndex = useMemo(() => buildLocationIndex(collections), [collections]);
  /** Single source of truth for "where is the active request" (sidebar highlight, breadcrumb, reveal). */
  const activeLocation = useMemo(() => locate(locationIndex, active.ref), [locationIndex, active.ref]);
  const autoReveal = settings?.general?.autoRevealActiveRequest !== false;
  const revealSeq = useRef(0);
  /** Expand the collection + folders (only these; nothing is collapsed) and scroll the row into view. Never moves focus. */
  const revealNode = useCallback((collectionId: string, expand: string[], rowId?: string) => {
    setCollapsed((c) => expandFor(c, [collectionId, ...expand]));
    setRevealTarget({ key: nodeKey(collectionId, rowId), seq: ++revealSeq.current });
  }, []);
  const revealLocation = useCallback((loc: RequestLocation) => revealNode(loc.collectionId, ancestorIds(loc), loc.itemId), [revealNode]);
  const activeLocRef = useRef(activeLocation);
  activeLocRef.current = activeLocation;
  // Runs only when the active tab or its location changes (not on manual collapse, scroll or edits).
  // The short delay coalesces rapid tab switching into one expand + scroll.
  const revealKey = revealKeyOf(active.uid, activeLocation);
  useEffect(() => {
    if (!revealKey || !settingsReady || !autoReveal) return;
    const t = window.setTimeout(() => activeLocRef.current && revealLocation(activeLocRef.current), 60);
    return () => window.clearTimeout(t);
  }, [revealKey, settingsReady, autoReveal, revealLocation]);
  const changeAutoReveal = (v: boolean) => void updateSettings({ general: { autoRevealActiveRequest: v } });
  const revealCrumb = (target: { folderId?: string; request?: boolean }) => {
    const loc = activeLocRef.current;
    if (!loc) return;
    setSidebarOpen(true); // small screens: the sidebar is a drawer
    if (target.request) return revealLocation(loc);
    if (!target.folderId) return revealNode(loc.collectionId, [], undefined);
    const f = locateFolder(locationIndex, loc.collectionId, target.folderId);
    if (f) revealNode(loc.collectionId, [...f.folders.map((x) => x.id), f.folderId], f.folderId);
  };

  const patchTab = useCallback((uid: string, patch: Partial<Draft>) => setTabs((ts) => ts.map((t) => (t.uid === uid ? { ...t, ...patch } : t))), []);
  const editTab = (uid: string, patch: Partial<Draft>) => patchTab(uid, { ...patch, dirty: true });

  // ---------- variables ----------
  const activeEnv = useMemo(() => environments.find((e) => e.id === envId) ?? null, [environments, envId]);
  const collectionOf = (d: Draft) => (d.ref ? collections.find((c) => cid(c) === d.ref!.collectionId) ?? null : null);
  const mapFor = (d: Draft): VarMap => buildVarMap({ environment: activeEnv?.values, collection: collectionOf(d)?.variable, globals: globals.values });
  const activeCollection = collectionOf(active);
  const activeVars = useMemo(
    () => buildVarMap({ environment: activeEnv?.values, collection: activeCollection?.variable, globals: globals.values }),
    [activeEnv, activeCollection, globals],
  );
  const ctxFor = (d: Draft): SendContext => ({ environmentId: state.current.envId, collectionId: d.ref?.collectionId });

  // ---------- collections persistence ----------
  const commit = useCallback(
    async (doc: Doc) => {
      setCollections((cs) => cs.map((c) => (cid(c) === cid(doc) ? doc : c)));
      state.current.collections = state.current.collections.map((c) => (cid(c) === cid(doc) ? doc : c));
      try {
        await api.save(cid(doc), doc);
      } catch (e) {
        notify('error', `Could not save collection: ${(e as Error).message}`);
        void reload();
      }
    },
    [notify, reload],
  );

  // Optional: write edits of linked requests into their collection file (debounced, atomic on the server).
  useEffect(() => {
    if (!autoSaveToCollection || loading) return;
    if (!tabs.some((t) => t.ref && t.dirty)) return;
    const timer = window.setTimeout(async () => {
      const byCol = new Map<string, Doc>();
      const saved = new Map<string, Draft>();
      for (const t of state.current.tabs) {
        if (!t.ref || !t.dirty) continue;
        const doc = byCol.get(t.ref.collectionId) ?? state.current.collections.find((c) => cid(c) === t.ref!.collectionId);
        const found = doc ? findItem(doc.item, t.ref.itemId) : null;
        if (!doc || !found) continue;
        byCol.set(t.ref.collectionId, replaceItem(doc, found.item.id, draftToItem(t, found.item)));
        saved.set(t.uid, t);
      }
      for (const doc of byCol.values()) await commit(doc);
      // Only clear the dot if the tab was not edited again meanwhile.
      const fp = (d: Draft) => JSON.stringify({ n: d.name, r: draftToItem(d).request });
      setTabs((ts) => ts.map((t) => (saved.has(t.uid) && fp(saved.get(t.uid)!) === fp(t) ? { ...t, dirty: false } : t)));
    }, COLLECTION_SYNC_MS);
    return () => window.clearTimeout(timer);
  }, [tabs, autoSaveToCollection, loading, commit]);

  // ---------- tabs ----------
  const newTab = () => {
    const d = newDraft(origin);
    setTabs((ts) => [...ts, d]);
    setActiveUid(d.uid);
  };
  const closeTab = (uid: string) => {
    aborts.current[uid]?.abort();
    const ts = state.current.tabs;
    if (ts.length === 1) {
      const d = newDraft(origin);
      setTabs([d]);
      setActiveUid(d.uid);
      return;
    }
    const idx = ts.findIndex((t) => t.uid === uid);
    const rest = ts.filter((t) => t.uid !== uid);
    setTabs(rest);
    if (uid === state.current.activeUid) setActiveUid(rest[Math.max(0, idx - 1)].uid);
  };
  // ---------- cURL import (URL bar paste + Import dialog) ----------
  /** Adds the parsed command as a new, focused tab. Throws CurlParseError (nothing is created). */
  const importCurl = (text: string) => {
    const { draft, warnings } = draftFromCurl(text, origin);
    setTabs((ts) => [...ts, draft]);
    setActiveUid(draft.uid);
    setFocusUid(draft.uid);
    setSidebarOpen(false);
    notify('ok', warnings.length ? `Imported from cURL. ${warnings.join(' ')}` : 'Imported from cURL');
  };
  /** URL bar paste: true = handled as cURL; false = let the browser paste normally. */
  const pasteIntoUrl = (text: string): boolean => {
    if (!isCurlCommand(text)) return false;
    try {
      importCurl(text);
      return true;
    } catch (e) {
      notify('error', `Couldn't parse cURL command: ${(e as Error).message}`);
      return false;
    }
  };
  useEffect(() => {
    // autoFocus is applied when the new tab's builder mounts; consume it once
    if (focusUid && focusUid === activeUid) setFocusUid(null);
  }, [focusUid, activeUid]);

  const openItem = (collection: Doc, item: Doc) => {
    const existing = state.current.tabs.find((t) => t.ref?.itemId === item.id && t.ref?.collectionId === cid(collection));
    if (existing) {
      setActiveUid(existing.uid);
    } else {
      const d = itemToDraft(item, { collectionId: cid(collection), itemId: item.id }, origin);
      setTabs((ts) => [...ts, d]);
      setActiveUid(d.uid);
    }
    setSidebarOpen(false);
  };

  // ---------- send / cors ----------
  const problems = (r?: Resolution) => (r ? [...new Set([...r.unresolved, ...r.cycles, ...r.tooDeep])].sort() : undefined);

  const send = async (uid: string) => {
    const d = state.current.tabs.find((t) => t.uid === uid);
    if (!d || d.sending) return;
    if (!d.url.trim()) {
      patchTab(uid, { response: { ok: false, error: { code: 'INVALID_URL', message: 'Please enter a URL.' } }, sendWarning: undefined });
      return;
    }
    // Non-blocking: warn about unresolved variables, but send anyway.
    const warn = unresolvedIn(d, mapFor(d));
    const ctrl = new AbortController();
    aborts.current[uid] = ctrl;
    patchTab(uid, { sending: true, sendWarning: warn });
    try {
      const response = await sendRequest(d, ctxFor(d), ctrl.signal);
      patchTab(uid, { response, sending: false, sendWarning: problems(response.resolution) ?? warn });
      afterRequest();
    } catch (e) {
      const cancelled = (e as Error).name === 'AbortError';
      patchTab(uid, {
        sending: false,
        response: { ok: false, error: { code: cancelled ? 'CANCELLED' : 'NETWORK_ERROR', message: cancelled ? 'Request cancelled.' : `Could not reach the molebila server: ${(e as Error).message}` } },
      });
    }
  };
  const cancel = (uid: string) => aborts.current[uid]?.abort();

  const cors = async (uid: string) => {
    const d = state.current.tabs.find((t) => t.uid === uid);
    if (!d || d.corsSending) return;
    if (!d.url.trim()) {
      patchTab(uid, { cors: { ok: false, error: { code: 'INVALID_URL', message: 'Please enter a URL.' } } });
      return;
    }
    patchTab(uid, { corsSending: true });
    try {
      const result = await runCorsCheck(d, ctxFor(d), d.corsOrigin.trim() || origin);
      patchTab(uid, { cors: result, corsSending: false });
      afterRequest();
    } catch (e) {
      patchTab(uid, { corsSending: false, cors: { ok: false, error: { code: 'NETWORK_ERROR', message: (e as Error).message } } });
    }
  };

  // ---------- saving requests (explicit) ----------
  const save = async (uid: string) => {
    const d = state.current.tabs.find((t) => t.uid === uid);
    if (!d) return;
    const doc = d.ref ? state.current.collections.find((c) => cid(c) === d.ref!.collectionId) : undefined;
    const found = doc && d.ref ? findItem(doc.item, d.ref.itemId) : null;
    if (doc && found) {
      await commit(replaceItem(doc, found.item.id, draftToItem(d, found.item)));
      patchTab(uid, { dirty: false });
      notify('ok', `Saved "${d.name}"`);
    } else {
      setModal({ type: 'save', uid });
    }
  };
  const saveNew = async (uid: string, r: SaveResult) => {
    const d = state.current.tabs.find((t) => t.uid === uid);
    if (!d) return;
    setModal(null);
    try {
      let doc: Doc | undefined;
      if (r.collectionId) doc = state.current.collections.find((c) => cid(c) === r.collectionId);
      else {
        doc = await api.create(r.newCollectionName);
        const created = doc;
        setCollections((cs) => [...cs, created]);
      }
      if (!doc) throw new Error('Collection not found.');
      const item = draftToItem({ ...d, name: r.name });
      await commit(addItem(doc, r.folderId, item));
      patchTab(uid, { ref: { collectionId: cid(doc), itemId: item.id }, name: r.name, dirty: false });
      notify('ok', `Saved "${r.name}" to ${doc.info.name}`);
    } catch (e) {
      notify('error', `Could not save request: ${(e as Error).message}`);
    }
  };

  // ---------- request log actions ----------
  const resendUid = useRef<string | null>(null);
  const openFromLog = (entry: Doc, andSend: boolean) => {
    const d = draftFromLog(entry, origin);
    setTabs((ts) => [...ts, d]);
    setActiveUid(d.uid);
    if (andSend) resendUid.current = d.uid;
  };
  useEffect(() => {
    const uid = resendUid.current;
    if (uid && tabs.some((t) => t.uid === uid)) {
      resendUid.current = null;
      void send(uid);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tabs]);

  // ---------- data import ----------
  const onImported = async (r: Doc) => {
    const affected = new Set<string>(r.affectedCollectionIds ?? []);
    if (affected.size) {
      // replaced/removed collection items: keep the draft, drop the link
      setTabs((ts) => ts.map((t) => (t.ref && affected.has(t.ref.collectionId) ? { ...t, ref: undefined, dirty: true, detached: true } : t)));
    }
    await Promise.all([reload(), reloadEnvs(), loadSettings()]);
    if (r.workspaceReplaced) {
      try {
        const w = await workspaceApi.get();
        if (w.snapshot) {
          const s = restoreSession(w.snapshot, origin);
          saver.baseRevision = w.snapshot.revision;
          lastJson.current = '';
          setTabs(s.tabs);
          setActiveUid(s.activeUid);
          setEnvId(s.environmentId);
          setCollapsed(s.collapsed);
        }
      } catch {
        /* keep the current tabs */
      }
    }
    setDataTick((t) => t + 1);
    afterRequest();
  };

  // ---------- workspace ----------
  const clearWorkspace = async () => {
    setModal(null);
    await saver.flush().catch(() => {});
    try {
      await workspaceApi.clear();
    } catch (e) {
      notify('error', `Could not clear the server copy: ${(e as Error).message}`);
    }
    try {
      boot.storage?.removeItem(LS_KEY);
    } catch {
      /* ignore */
    }
    Object.values(aborts.current).forEach((a) => a.abort());
    saver.baseRevision = 0;
    const d = newDraft(origin);
    lastJson.current = '';
    setTabs([d]);
    setActiveUid(d.uid);
    notify('ok', 'Workspace cleared');
  };

  // ---------- sidebar actions ----------
  const prompt = (p: Omit<Extract<ModalState, { type: 'prompt' }>, 'type'>) => setModal({ type: 'prompt', ...p });
  const latestCol = (c: Doc) => state.current.collections.find((x) => cid(x) === cid(c)) ?? c;

  const actions: SidebarActions = {
    onOpen: openItem,
    onNewCollection: () =>
      prompt({
        title: 'New collection',
        label: 'Name',
        initial: 'New Collection',
        confirm: 'Create',
        onSubmit: async (name) => {
          setModal(null);
          try {
            const doc = await api.create(name);
            setCollections((cs) => [...cs, doc]);
          } catch (e) {
            notify('error', (e as Error).message);
          }
        },
      }),
    onImport: () => setModal({ type: 'import' }),
    onRenameCollection: (c) =>
      prompt({
        title: 'Rename collection',
        label: 'Name',
        initial: c.info.name,
        confirm: 'Rename',
        onSubmit: (name) => {
          setModal(null);
          const l = latestCol(c);
          void commit({ ...l, info: { ...l.info, name } });
        },
      }),
    onDeleteCollection: (c) =>
      setModal({
        type: 'confirm',
        title: 'Delete collection',
        message: `Delete "${c.info.name}" and all its requests? The JSON file will be removed from disk.`,
        confirm: 'Delete',
        onConfirm: async () => {
          setModal(null);
          try {
            await api.remove(cid(c));
            setCollections((cs) => cs.filter((x) => cid(x) !== cid(c)));
          } catch (e) {
            notify('error', (e as Error).message);
          }
        },
      }),
    onDuplicateCollection: async (c) => {
      try {
        const doc = await api.duplicate(cid(c));
        setCollections((cs) => [...cs, doc]);
      } catch (e) {
        notify('error', (e as Error).message);
      }
    },
    onExportCollection: (c) => download(api.exportUrl(cid(c))),
    onVariables: (c) => setModal({ type: 'vars', collectionId: cid(c) }),
    onAddRequest: (c, folderId) =>
      prompt({
        title: 'New request',
        label: 'Request name',
        initial: 'New Request',
        confirm: 'Create',
        onSubmit: async (name) => {
          setModal(null);
          const item = draftToItem(newDraft(origin, { name }));
          const next = addItem(latestCol(c), folderId, item);
          await commit(next);
          openItem(next, item);
        },
      }),
    onAddFolder: (c, parentId) =>
      prompt({
        title: 'New folder',
        label: 'Folder name',
        initial: 'New Folder',
        confirm: 'Create',
        onSubmit: (name) => {
          setModal(null);
          void commit(addFolder(latestCol(c), parentId, name).doc);
        },
      }),
    onRenameItem: (c, item) =>
      prompt({
        title: 'Rename',
        label: 'Name',
        initial: item.name,
        confirm: 'Rename',
        onSubmit: (name) => {
          setModal(null);
          void commit(renameItem(latestCol(c), item.id, name));
          setTabs((ts) => ts.map((t) => (t.ref?.itemId === item.id ? { ...t, name } : t)));
        },
      }),
    onDeleteItem: (c, item) =>
      setModal({
        type: 'confirm',
        title: 'Delete',
        message: `Delete "${item.name}"${Array.isArray(item.item) ? ' and everything inside it' : ''}?`,
        confirm: 'Delete',
        onConfirm: () => {
          setModal(null);
          void commit(removeItem(latestCol(c), item.id));
        },
      }),
    onDuplicateItem: (c, item) => void commit(duplicateItem(latestCol(c), item.id).doc),
  };

  // ---------- keyboard shortcuts ----------
  const latest = useRef({ send, save });
  latest.current = { send, save };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        void latest.current.send(state.current.activeUid);
      } else if (e.key.toLowerCase() === 's') {
        e.preventDefault();
        void latest.current.save(state.current.activeUid);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const tabLabel = (t: Draft) => {
    if (t.name !== 'Untitled Request' || !t.url) return t.name;
    return t.url.replace(/^https?:\/\//, '').slice(0, 28);
  };

  const varsDoc = modal?.type === 'vars' ? collections.find((c) => cid(c) === modal.collectionId) : undefined;
  const saveTab = modal?.type === 'save' ? tabs.find((t) => t.uid === modal.uid) : undefined;
  const openManager = (initialId?: string | null) => setModal({ type: 'envs', initialId: initialId ?? envId });

  return (
    <div className="flex h-screen flex-col bg-pm-bg font-sans text-pm-text" data-testid="test-api-page">
      <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-pm-border bg-pm-panel px-3 py-1.5">
        <button className="rounded px-2 py-1 text-lg leading-none hover:bg-white/10 md:hidden" aria-label="Toggle collections sidebar" aria-expanded={sidebarOpen} onClick={() => setSidebarOpen((o) => !o)}>
          ☰
        </button>
        <Link to="/" data-testid="back-home" aria-label="Back to molebila home" className="font-display text-sm font-bold lowercase tracking-widest text-neon-cyan hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-pm-orange">
          ← molebila
        </Link>
        <span className="text-pm-border" aria-hidden="true">|</span>
        <h1 className="text-[13px] font-semibold tracking-wide">TEST API</h1>
        <span className="ml-auto hidden text-[11px] text-pm-mute xl:inline">Ctrl/Cmd + Enter to send · Ctrl/Cmd + S to save</span>
        <div className="ml-auto flex items-center gap-2 xl:ml-0">
          <button
            data-testid="logs-btn"
            aria-label={`Request log${newLogs ? ` (${newLogs} new)` : ''}`}
            aria-pressed={logsOpen}
            onClick={() => (logsOpen ? closeLogs() : openLogs())}
            className={`relative flex h-7 items-center gap-1.5 rounded border border-pm-border px-2 text-[12px] hover:bg-white/10 hover:text-white ${logsOpen ? 'bg-white/10 text-white' : 'text-pm-mute'}`}
          >
            <svg viewBox="0 0 24 24" className="h-3.5 w-3.5" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <path d="M4 6h16M4 12h16M4 18h10" />
            </svg>
            Logs
            {newLogs > 0 && !logsOpen && (
              <span data-testid="logs-badge" className="absolute -right-2 -top-2 min-w-[1.1rem] rounded-full bg-pm-orange px-1 text-center text-[10px] font-bold leading-[1.1rem] text-white">
                {newLogs > 99 ? '99+' : newLogs}
              </span>
            )}
          </button>
          <EnvSelector environments={environments} value={envId} onChange={setEnvId} onManage={() => openManager()} />
          <QuickLook env={activeEnv} globals={globals} collection={activeCollection} onManage={() => openManager()} />
          <button aria-label="Workspace settings" data-testid="settings-btn" onClick={() => setModal({ type: 'settings' })} className="flex h-7 w-8 items-center justify-center rounded border border-pm-border text-pm-mute hover:bg-white/10 hover:text-white">
            <svg viewBox="0 0 24 24" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
              <circle cx="12" cy="12" r="3" />
              <path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z" />
            </svg>
          </button>
        </div>
      </header>

      {banners.length > 0 && (
        <div className="shrink-0 space-y-1 border-b border-pm-border bg-[#2a2416] px-3 py-1.5">
          {banners.map((b) => (
            <div key={b} role="status" data-testid="workspace-notice" className="flex items-start gap-2 text-xs text-[#ffc933]">
              <span className="flex-1">{b}</span>
              <button aria-label="Dismiss notice" className="text-pm-mute hover:text-white" onClick={() => setBanners((x) => x.filter((y) => y !== b))}>
                ×
              </button>
            </div>
          ))}
        </div>
      )}

      {toast && (
        <div role="status" data-testid="notice" className={`fixed right-4 top-14 z-50 max-w-sm rounded px-4 py-2 text-sm shadow-xl ${toast.kind === 'error' ? 'bg-[#F93E3E] text-white' : 'bg-[#0CBB52] text-black'}`}>
          {toast.text}
        </div>
      )}

      <div className="relative flex min-h-0 flex-1">
        <aside aria-label="Collections" className={`${sidebarOpen ? 'absolute inset-y-0 left-0 z-30 flex' : 'hidden'} w-72 shrink-0 flex-col border-r border-pm-border bg-pm-panel md:static md:flex`}>
          <Sidebar
            collections={collections}
            warnings={warnings}
            loading={loading}
            activeLocation={activeLocation}
            revealTarget={revealTarget}
            onLocate={() => activeLocation && revealLocation(activeLocation)}
            actions={actions}
            collapsedIds={collapsed}
            onToggle={(id) => setCollapsed((c) => (c.includes(id) ? c.filter((x) => x !== id) : [...c, id]))}
          />
        </aside>

        <main className="flex min-w-0 flex-1 flex-col md:overflow-hidden">
          <div className="flex shrink-0 items-stretch border-b border-pm-border bg-pm-panel">
            <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto" role="tablist" aria-label="Open requests">
              {tabs.map((t) => (
                <div key={t.uid} className={`group flex max-w-[14rem] shrink-0 items-center gap-1 border-r border-pm-border pl-3 pr-1 text-[13px] ${t.uid === active.uid ? 'border-t-2 border-t-pm-orange bg-pm-bg text-white' : 'border-t-2 border-t-transparent text-pm-mute hover:bg-white/5'}`}>
                  <button role="tab" aria-selected={t.uid === active.uid} onClick={() => setActiveUid(t.uid)} className="flex min-w-0 items-center gap-2 py-2" data-testid="request-tab">
                    <MethodBadge method={t.method} />
                    <span className="truncate">{tabLabel(t)}</span>
                    {t.detached && (
                      <span data-testid="detached-badge" title="The saved request was replaced or removed by a data import. This draft is no longer linked; Save creates a new request." className="rounded bg-white/10 px-1 text-[10px] uppercase text-pm-mute">
                        detached
                      </span>
                    )}
                    {t.dirty && <span aria-label="unsaved changes" data-testid="dirty-dot" title="Unsaved changes (auto-saved as a draft)" className="text-pm-orange">●</span>}
                  </button>
                  <button aria-label={`Close tab ${tabLabel(t)}`} onClick={() => closeTab(t.uid)} className="rounded px-1.5 text-pm-mute hover:bg-white/10 hover:text-white">
                    ×
                  </button>
                </div>
              ))}
              <button aria-label="New request tab" onClick={newTab} className="px-3 text-lg text-pm-mute hover:text-white" data-testid="new-tab">
                +
              </button>
            </div>
            <SaveIndicator status={saveStatus} />
          </div>

          <VarContext.Provider value={activeVars}>
            <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pm-scroll">
              <div className="shrink-0 md:max-h-[55%] md:overflow-y-auto pm-scroll">
                {activeLocation && <Breadcrumb loc={activeLocation} onReveal={revealCrumb} />}
                <RequestBuilder
                  key={active.uid}
                  draft={active}
                  onChange={(patch) => editTab(active.uid, patch)}
                  onSend={() => void send(active.uid)}
                  onSave={() => void save(active.uid)}
                  onCors={() => void cors(active.uid)}
                  curlPrefs={curlPrefs}
                  onCurlPrefs={setCurlPrefs}
                  onUrlPaste={pasteIntoUrl}
                  focusUrl={focusUid === active.uid}
                />
              </div>
              <ResponsePanel key={`r-${active.uid}`} draft={active} onCancel={() => cancel(active.uid)} />
            </div>
          </VarContext.Provider>
        </main>
      </div>

      {modal?.type === 'prompt' && <PromptModal title={modal.title} label={modal.label} initial={modal.initial} confirm={modal.confirm} onSubmit={modal.onSubmit} onClose={() => setModal(null)} />}
      {modal?.type === 'confirm' && <ConfirmModal title={modal.title} message={modal.message} confirm={modal.confirm} onConfirm={modal.onConfirm} onClose={() => setModal(null)} />}
      {modal?.type === 'import' && (
        <ImportModal
          onClose={() => setModal(null)}
          onImportCurl={(text) => {
            importCurl(text);
            setModal(null);
          }}
          onImport={async (text) => {
            const doc = await api.importData(text);
            setCollections((cs) => [...cs, doc]);
            setModal(null);
            notify('ok', `Imported "${doc.info.name}"`);
          }}
        />
      )}
      {modal?.type === 'save' && saveTab && (
        <SaveModal initialName={saveTab.name === 'Untitled Request' && saveTab.url ? `${saveTab.method} ${saveTab.url.replace(/^https?:\/\//, '').slice(0, 40)}` : saveTab.name} collections={collections} onSave={(r) => void saveNew(saveTab.uid, r)} onClose={() => setModal(null)} />
      )}
      {modal?.type === 'vars' && varsDoc && (
        <VariablesModal
          collection={varsDoc}
          onClose={() => setModal(null)}
          onSave={(variable) => {
            setModal(null);
            void commit({ ...varsDoc, variable });
          }}
        />
      )}
      {modal?.type === 'envs' && (
        <EnvironmentManager
          environments={environments}
          globals={globals}
          initialId={modal.initialId}
          onClose={() => setModal(null)}
          onChanged={reloadEnvs}
          onDeleted={(id) => setEnvId((cur) => (cur === id ? null : cur))}
        />
      )}
      {modal?.type === 'settings' && (
        <SettingsModal
          initialSection={modal.section}
          autoSaveToCollection={autoSaveToCollection}
          onAutoSaveToCollection={changeAutoSaveToCollection}
          autoReveal={autoReveal}
          onAutoReveal={changeAutoReveal}
          onClearWorkspace={() =>
            setModal({
              type: 'confirm',
              title: 'Clear workspace',
              message: 'Close all tabs and discard every unsaved draft? Saved collections and environments are kept.',
              confirm: 'Clear workspace',
              onConfirm: () => void clearWorkspace(),
            })
          }
          settings={settings}
          onSettings={updateSettings}
          onImport={() => setModal({ type: 'data-import' })}
          onRestore={(backupId) => setModal({ type: 'data-import', backupId })}
          onLogCleared={afterRequest}
          refreshKey={dataTick}
          onClose={() => setModal(null)}
        />
      )}
      {modal?.type === 'data-import' && (
        <DataImport backupId={modal.backupId} onClose={() => setModal({ type: 'settings', section: 'data' })} onImported={(r) => void onImported(r)} />
      )}
      {logsOpen && (
        <LogsPanel
          refreshKey={logsTick}
          environments={environments}
          curlPrefs={curlPrefs}
          onClose={closeLogs}
          onOpenInTab={(e) => openFromLog(e, false)}
          onResend={(e) => openFromLog(e, true)}
        />
      )}
    </div>
  );
}
