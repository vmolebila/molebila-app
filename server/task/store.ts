import { randomBytes } from 'node:crypto';
import { HttpError } from '../fsutil.js';
import { toJsonText } from '../storage/atomic.js';
import { asTextStore, type TextStore } from '../storage/textStore.js';
import { KeyedMutex } from '../storage/lock.js';
import {
  DEFAULT_LIST_ID,
  DEFAULT_PROJECT_ID,
  JIRA_LOCKED_FIELDS,
  LIMITS,
  STATUS_TODO,
  cleanCommentBody,
  cleanName,
  defaultBitbucketConfig,
  defaultJiraConfig,
  defaultStatuses,
  defaultTaskSettings,
  isDateString,
  isId,
  validateLocalStatuses,
  validateSettings,
  validateTaskPatch,
  validateToken,
  type BitbucketConfig,
  type BitbucketInfo,
  type JiraConfig,
  type JiraInfo,
  type NotificationItem,
  type NotificationKind,
  type Status,
  type Structure,
  type StructureKind,
  type Task,
  type TaskBootstrap,
  type TaskComment,
  type PublicSettings,
  type TaskSettings,
} from '../../shared/task.js';
import { KeyProvider, decryptString, encryptString, isEncrypted, type EncryptedPayload } from './crypto.js';
import { computeReminders } from './reminders.js';

const SCHEMA_VERSION = 1;

const newId = (prefix: string) => `${prefix}_${randomBytes(8).toString('hex')}`;
const nowIso = () => new Date().toISOString();
const clone = <T>(v: T): T => structuredClone(v);
/** A change made by the user (not by a sync). */
function touch(t: Task): void {
  const n = nowIso();
  t.updatedAt = n;
  t.editedAt = n;
}

interface TasksDoc {
  schemaVersion: number;
  tasks: Task[];
}
interface StructureDoc extends Structure {
  schemaVersion: number;
}
interface SettingsDoc {
  schemaVersion: number;
  settings: TaskSettings;
  /** Local statuses. Jira statuses are kept elsewhere (phase 2). */
  statuses: Status[];
}
type TokenKind = 'jira' | 'bitbucket';
interface CredentialsDoc {
  schemaVersion: number;
  jira?: EncryptedPayload;
  bitbucket?: EncryptedPayload;
}
interface JiraStateDoc {
  schemaVersion: number;
  lastSyncAt?: string;
  lastError?: string;
  counts?: JiraInfo['counts'];
  /** Statuses read from Jira (source "jira"), kept apart from the local statuses. */
  projectStatuses: Status[];
}
interface BitbucketStateDoc {
  schemaVersion: number;
  lastSyncAt?: string;
  /** Time of the last run that read everything (not only recent changes). */
  lastFullAt?: string;
  /** Tasks (`id|key`) and repository choice that the last full run covered. A new one needs a full run. */
  fullScope?: string[];
  fullSig?: string;
  lastError?: string;
  counts?: BitbucketInfo['counts'];
}
interface NotificationsDoc {
  schemaVersion: number;
  items: NotificationItem[];
}

/** One JSON file: cached in memory, written atomically, schema version checked, corrupt copy kept. */
class JsonDoc<T extends { schemaVersion: number }> {
  private cache: T | null = null;
  constructor(
    private store: TextStore,
    private file: string,
    private make: () => T,
    private valid: (d: unknown) => boolean,
    private migrate?: (d: T) => T,
  ) {}
  async read(): Promise<T> {
    if (this.cache) return this.cache;
    const text = await this.store.get(this.file);
    if (text === undefined) {
      this.cache = this.make();
      return this.cache;
    }
    const name = this.file;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    const version = (parsed as { schemaVersion?: unknown } | null)?.schemaVersion;
    if (typeof version === 'number' && version > SCHEMA_VERSION) {
      throw new HttpError(500, `${name} was written by a newer version of the app (schema ${version}). It was not changed.`);
    }
    if (!parsed || version !== SCHEMA_VERSION || !this.valid(parsed)) {
      await this.store.put(`${this.file}.corrupt.bak`, text).catch(() => {});
      throw new HttpError(500, `${name} is not valid. A copy was saved as ${name}.corrupt.bak and the file was not changed.`);
    }
    this.cache = this.migrate ? this.migrate(parsed as T) : (parsed as T);
    return this.cache;
  }
  async write(next: T): Promise<void> {
    await this.store.put(this.file, toJsonText(next));
    this.cache = next;
  }
}

export type { StructureKind };

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null;

export class TaskStore {
  private mutex = new KeyedMutex();
  private tasksDoc: JsonDoc<TasksDoc>;
  private structureDoc: JsonDoc<StructureDoc>;
  private settingsDoc: JsonDoc<SettingsDoc>;
  private notifDoc: JsonDoc<NotificationsDoc>;
  private jiraDoc: JsonDoc<JiraStateDoc>;
  private bbDoc: JsonDoc<BitbucketStateDoc>;
  private credDoc: JsonDoc<CredentialsDoc>;
  private keys: KeyProvider;

  constructor(dir: string | TextStore) {
    const store = asTextStore(dir);
    const f = (n: string) => n;
    this.keys = new KeyProvider(store);
    this.tasksDoc = new JsonDoc<TasksDoc>(store, f('tasks.json'), () => ({ schemaVersion: SCHEMA_VERSION, tasks: [] }), (d) => isObj(d) && Array.isArray(d.tasks));
    this.structureDoc = new JsonDoc<StructureDoc>(
      store,
      f('structure.json'),
      () => ({
        schemaVersion: SCHEMA_VERSION,
        projects: [{ id: DEFAULT_PROJECT_ID, name: 'Pribadi', order: 0 }],
        folders: [],
        lists: [{ id: DEFAULT_LIST_ID, projectId: DEFAULT_PROJECT_ID, name: 'Inbox', order: 0 }],
      }),
      (d) => isObj(d) && Array.isArray(d.projects) && Array.isArray(d.folders) && Array.isArray(d.lists),
    );
    this.settingsDoc = new JsonDoc<SettingsDoc>(
      store,
      f('settings.json'),
      () => ({ schemaVersion: SCHEMA_VERSION, settings: defaultTaskSettings(), statuses: defaultStatuses() }),
      (d) => isObj(d) && isObj(d.settings) && Array.isArray(d.statuses),
      // Files written before a setting existed get its default.
      (d) => {
        const def = defaultTaskSettings();
        const cur = d.settings as Partial<TaskSettings>;
        // Tokens used to be Secret Manager references. They are not used any more: drop them (the token is typed again in Settings).
        const noToken = <T extends object>(c: T | undefined): Omit<T, 'token'> => {
          const { token: _legacy, ...rest } = (c ?? {}) as T & { token?: unknown };
          return rest;
        };
        d.settings = {
          general: { ...def.general, ...cur.general },
          jira: { ...defaultJiraConfig(), ...noToken(cur.jira) },
          bitbucket: { ...defaultBitbucketConfig(), ...noToken(cur.bitbucket) },
          notifications: { ...def.notifications, ...cur.notifications, kinds: { ...def.notifications.kinds, ...cur.notifications?.kinds } },
        };
        return d;
      },
    );
    this.jiraDoc = new JsonDoc<JiraStateDoc>(store, f('jira-state.json'), () => ({ schemaVersion: SCHEMA_VERSION, projectStatuses: [] }), (d) => isObj(d) && Array.isArray(d.projectStatuses));
    this.credDoc = new JsonDoc<CredentialsDoc>(store, f('credentials.json'), () => ({ schemaVersion: SCHEMA_VERSION }), (d) => isObj(d) && (d.jira === undefined || isEncrypted(d.jira)) && (d.bitbucket === undefined || isEncrypted(d.bitbucket)));
    this.bbDoc = new JsonDoc<BitbucketStateDoc>(store, f('bitbucket-state.json'), () => ({ schemaVersion: SCHEMA_VERSION }), (d) => isObj(d));
    this.notifDoc = new JsonDoc<NotificationsDoc>(store, f('notifications.json'), () => ({ schemaVersion: SCHEMA_VERSION, items: [] }), (d) => isObj(d) && Array.isArray(d.items));
  }

  /** All writes go through one lock so cross-file changes (e.g. delete list) stay ordered. */
  private lock<T>(fn: () => Promise<T>): Promise<T> {
    return this.mutex.run('task', fn);
  }

  /* ---------- reads ---------- */

  async bootstrap(): Promise<TaskBootstrap> {
    const [t, s, set, n, j, bb] = await Promise.all([this.tasksDoc.read(), this.structureDoc.read(), this.settingsDoc.read(), this.notifDoc.read(), this.jiraDoc.read(), this.bbDoc.read()]);
    const has = await this.tokenFlags();
    return {
      tasks: t.tasks,
      structure: { projects: s.projects, folders: s.folders, lists: s.lists },
      statuses: [...set.statuses, ...j.projectStatuses],
      settings: publicSettings(set.settings, has),
      jira: jiraInfo(set.settings.jira, j, has.jira),
      bitbucket: bitbucketInfo(set.settings.bitbucket, bb, has.bitbucket),
      unread: n.items.filter((i) => !i.read).length,
    };
  }

  /** Local statuses plus the ones read from Jira. */
  private async allStatuses(): Promise<Status[]> {
    const [set, j] = await Promise.all([this.settingsDoc.read(), this.jiraDoc.read()]);
    return [...set.statuses, ...j.projectStatuses];
  }

  async getTask(id: string): Promise<Task> {
    const t = (await this.tasksDoc.read()).tasks.find((x) => x.id === id);
    if (!t) throw new HttpError(404, 'Task not found.');
    return t;
  }

  /* ---------- tasks ---------- */

  async createTask(raw: unknown): Promise<Task> {
    const v = validateTaskPatch(raw, 'create', () => newId('ck'));
    if (!v.ok) throw new HttpError(400, v.error);
    const p = v.value;
    return this.lock(async () => {
      const [td, sd, set] = await Promise.all([this.tasksDoc.read(), this.structureDoc.read(), this.settingsDoc.read()]);
      const tasks = clone(td.tasks);
      const parent = p.parentId ? tasks.find((t) => t.id === p.parentId) : undefined;
      if (p.parentId && !parent) throw new HttpError(400, 'Parent task not found.');
      if (parent?.parentId) throw new HttpError(400, 'A subtask cannot have subtasks.');
      const defaultList = sd.lists.some((l) => l.id === set.settings.general.defaultListId) ? set.settings.general.defaultListId : DEFAULT_LIST_ID;
      const listId = p.listId ?? parent?.listId ?? defaultList;
      if (!sd.lists.some((l) => l.id === listId)) throw new HttpError(400, 'List not found.');
      const statusId = p.statusId ?? set.statuses.find((s) => s.id === STATUS_TODO)?.id ?? set.statuses.find((s) => s.category === 'todo')?.id;
      if (!statusId || !set.statuses.some((s) => s.id === statusId)) throw new HttpError(400, 'Status not found.');
      const ts = nowIso();
      const task: Task = {
        id: newId('t'),
        title: p.title!,
        description: p.description ?? '',
        statusId,
        priority: p.priority ?? 'medium',
        ...(p.dueDate ? { dueDate: p.dueDate } : {}),
        labels: p.labels ?? [],
        ...(p.parentId ? { parentId: p.parentId } : {}),
        checklist: p.checklist ?? [],
        comments: [],
        listId,
        rank: nextRank(tasks, listId),
        archived: false,
        createdAt: ts,
        updatedAt: ts,
        editedAt: ts,
      };
      tasks.push(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return task;
    });
  }

  async updateTask(id: string, raw: unknown): Promise<Task> {
    const v = validateTaskPatch(raw, 'patch', () => newId('ck'));
    if (!v.ok) throw new HttpError(400, v.error);
    const p = v.value;
    return this.lock(async () => {
      const [td, sd, set] = await Promise.all([this.tasksDoc.read(), this.structureDoc.read(), this.settingsDoc.read()]);
      const tasks = clone(td.tasks);
      const task = tasks.find((t) => t.id === id);
      if (!task) throw new HttpError(404, 'Task not found.');
      if (task.jira) {
        const locked = JIRA_LOCKED_FIELDS.filter((f) => p[f] !== undefined);
        if (locked.length) throw new HttpError(409, `Field ${locked.join(', ')} is managed by Jira and cannot be changed here.`);
      }
      if (p.statusId !== undefined && !set.statuses.some((s) => s.id === p.statusId) && !(task.jira && p.statusId === task.statusId)) {
        throw new HttpError(400, 'Status not found.');
      }
      if (p.title !== undefined) task.title = p.title;
      if (p.description !== undefined) task.description = p.description;
      if (p.statusId !== undefined) task.statusId = p.statusId;
      if (p.priority !== undefined) task.priority = p.priority;
      if (p.dueDate !== undefined) {
        if (p.dueDate === null) delete task.dueDate;
        else task.dueDate = p.dueDate;
      }
      if (p.labels !== undefined) task.labels = p.labels;
      if (p.note !== undefined) task.note = p.note;
      if (p.checklist !== undefined) task.checklist = p.checklist;
      if (p.archived !== undefined) {
        task.archived = p.archived;
        if (p.archived) task.archivedBy = 'user';
        else delete task.archivedBy;
      }
      if (p.parentId !== undefined) {
        if (p.parentId === null) delete task.parentId;
        else {
          const parent = tasks.find((t) => t.id === p.parentId);
          if (!parent || parent.id === task.id) throw new HttpError(400, 'Parent task not found.');
          if (parent.parentId) throw new HttpError(400, 'A subtask cannot have subtasks.');
          if (tasks.some((t) => t.parentId === task.id)) throw new HttpError(400, 'A task with subtasks cannot become a subtask.');
          task.parentId = parent.id;
          task.listId = parent.listId;
        }
      }
      if (p.listId !== undefined && p.listId !== task.listId) {
        if (!sd.lists.some((l) => l.id === p.listId)) throw new HttpError(400, 'List not found.');
        moveWithChildren(tasks, task, p.listId);
      }
      touch(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return task;
    });
  }

  async moveTask(id: string, body: unknown): Promise<Task> {
    const b = isObj(body) ? body : {};
    if (b.listId !== undefined && !isId(b.listId)) throw new HttpError(400, 'Invalid list.');
    if (b.rank !== undefined && (typeof b.rank !== 'number' || !Number.isFinite(b.rank))) throw new HttpError(400, 'Invalid rank.');
    return this.lock(async () => {
      const [td, sd] = await Promise.all([this.tasksDoc.read(), this.structureDoc.read()]);
      const tasks = clone(td.tasks);
      const task = tasks.find((t) => t.id === id);
      if (!task) throw new HttpError(404, 'Task not found.');
      const listId = (b.listId as string | undefined) ?? task.listId;
      if (!sd.lists.some((l) => l.id === listId)) throw new HttpError(400, 'List not found.');
      if (task.parentId && listId !== task.listId) throw new HttpError(400, 'A subtask moves together with its parent.');
      if (listId !== task.listId) moveWithChildren(tasks, task, listId);
      task.rank = typeof b.rank === 'number' ? b.rank : nextRank(tasks.filter((t) => t.id !== task.id), listId);
      touch(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return task;
    });
  }

  async deleteTask(id: string): Promise<{ deleted: string[] }> {
    return this.lock(async () => {
      const td = await this.tasksDoc.read();
      if (!td.tasks.some((t) => t.id === id)) throw new HttpError(404, 'Task not found.');
      const gone = new Set([id, ...td.tasks.filter((t) => t.parentId === id).map((t) => t.id)]);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks: td.tasks.filter((t) => !gone.has(t.id)) });
      return { deleted: [...gone] };
    });
  }

  /* ---------- comments ---------- */

  async addComment(taskId: string, bodyRaw: unknown, author?: string): Promise<TaskComment> {
    const b = cleanCommentBody(bodyRaw);
    if (!b.ok) throw new HttpError(400, b.error);
    return this.lock(async () => {
      const tasks = clone((await this.tasksDoc.read()).tasks);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new HttpError(404, 'Task not found.');
      const c: TaskComment = { id: newId('c'), body: b.value, createdAt: nowIso(), source: 'local', ...(author ? { author } : {}) };
      task.comments.push(c);
      touch(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return c;
    });
  }

  async updateComment(taskId: string, commentId: string, bodyRaw: unknown): Promise<TaskComment> {
    const b = cleanCommentBody(bodyRaw);
    if (!b.ok) throw new HttpError(400, b.error);
    return this.lock(async () => {
      const tasks = clone((await this.tasksDoc.read()).tasks);
      const task = tasks.find((t) => t.id === taskId);
      const c = task?.comments.find((x) => x.id === commentId);
      if (!task || !c) throw new HttpError(404, 'Comment not found.');
      if (c.source !== 'local') throw new HttpError(409, 'Jira comments are read-only.');
      c.body = b.value;
      touch(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return c;
    });
  }

  async deleteComment(taskId: string, commentId: string): Promise<void> {
    await this.lock(async () => {
      const tasks = clone((await this.tasksDoc.read()).tasks);
      const task = tasks.find((t) => t.id === taskId);
      const c = task?.comments.find((x) => x.id === commentId);
      if (!task || !c) throw new HttpError(404, 'Comment not found.');
      if (c.source !== 'local') throw new HttpError(409, 'Jira comments are read-only.');
      task.comments = task.comments.filter((x) => x.id !== commentId);
      touch(task);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
    });
  }

  /* ---------- structure ---------- */

  async createStructure(kind: StructureKind, body: unknown): Promise<Structure> {
    const b = isObj(body) ? body : {};
    const name = cleanName(b.name);
    if (!name.ok) throw new HttpError(400, name.error);
    return this.lock(async () => {
      const sd = clone(await this.structureDoc.read());
      const order = (arr: { order: number }[]) => arr.reduce((m, x) => Math.max(m, x.order), -1) + 1;
      if (kind === 'projects') {
        sd.projects.push({ id: newId('p'), name: name.value, order: order(sd.projects) });
      } else {
        if (!isId(b.projectId) || !sd.projects.some((p) => p.id === b.projectId)) throw new HttpError(400, 'Project not found.');
        if (kind === 'folders') {
          sd.folders.push({ id: newId('f'), projectId: b.projectId, name: name.value, order: order(sd.folders.filter((f) => f.projectId === b.projectId)) });
        } else {
          let folderId: string | undefined;
          if (b.folderId !== undefined && b.folderId !== null && b.folderId !== '') {
            const folder = isId(b.folderId) ? sd.folders.find((f) => f.id === b.folderId) : undefined;
            if (!folder || folder.projectId !== b.projectId) throw new HttpError(400, 'Folder not found.');
            folderId = folder.id;
          }
          sd.lists.push({ id: newId('l'), projectId: b.projectId, ...(folderId ? { folderId } : {}), name: name.value, order: order(sd.lists.filter((l) => l.projectId === b.projectId && l.folderId === folderId)) });
        }
      }
      await this.structureDoc.write(sd);
      return pickStructure(sd);
    });
  }

  async updateStructure(kind: StructureKind, id: string, body: unknown): Promise<Structure> {
    const b = isObj(body) ? body : {};
    return this.lock(async () => {
      const sd = clone(await this.structureDoc.read());
      const item = (sd[kind] as { id: string; name: string; order: number }[]).find((x) => x.id === id);
      if (!item) throw new HttpError(404, 'Not found.');
      if (b.name !== undefined) {
        const n = cleanName(b.name);
        if (!n.ok) throw new HttpError(400, n.error);
        item.name = n.value;
      }
      if (b.order !== undefined) {
        if (typeof b.order !== 'number' || !Number.isFinite(b.order)) throw new HttpError(400, 'Invalid order.');
        item.order = b.order;
      }
      await this.structureDoc.write(sd);
      return pickStructure(sd);
    });
  }

  /** Deleting a group moves its tasks to Inbox. Tasks are never deleted (R4.2). */
  async deleteStructure(kind: StructureKind, id: string): Promise<{ structure: Structure; moved: number }> {
    return this.lock(async () => {
      const sd = clone(await this.structureDoc.read());
      if (kind === 'projects' && id === DEFAULT_PROJECT_ID) throw new HttpError(400, 'The default project cannot be deleted.');
      if (kind === 'lists' && id === DEFAULT_LIST_ID) throw new HttpError(400, 'The Inbox list cannot be deleted.');
      if (!(sd[kind] as { id: string }[]).some((x) => x.id === id)) throw new HttpError(404, 'Not found.');
      let removedLists: Set<string>;
      if (kind === 'lists') {
        removedLists = new Set([id]);
      } else if (kind === 'folders') {
        removedLists = new Set(sd.lists.filter((l) => l.folderId === id).map((l) => l.id));
        sd.folders = sd.folders.filter((f) => f.id !== id);
      } else {
        removedLists = new Set(sd.lists.filter((l) => l.projectId === id).map((l) => l.id));
        sd.folders = sd.folders.filter((f) => f.projectId !== id);
        sd.projects = sd.projects.filter((p) => p.id !== id);
      }
      sd.lists = sd.lists.filter((l) => !removedLists.has(l.id));
      const td = await this.tasksDoc.read();
      const tasks = clone(td.tasks);
      let moved = 0;
      let rank = nextRank(tasks, DEFAULT_LIST_ID);
      for (const t of tasks) {
        if (removedLists.has(t.listId)) {
          t.listId = DEFAULT_LIST_ID;
          t.rank = rank;
          rank += LIMITS.rankStep;
          t.updatedAt = nowIso();
          moved++;
        }
      }
      // Tasks first: a crash between the two writes leaves an empty group, never lost tasks.
      if (moved) await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      await this.structureDoc.write(sd);
      const set = await this.settingsDoc.read();
      if (removedLists.has(set.settings.general.defaultListId)) {
        const s2 = clone(set);
        s2.settings.general.defaultListId = DEFAULT_LIST_ID;
        await this.settingsDoc.write(s2);
      }
      return { structure: pickStructure(sd), moved };
    });
  }

  /* ---------- statuses and settings ---------- */

  /**
   * Replaces the local status list. A removed status that tasks still use needs an entry in
   * `replacements` pointing at a status of the new list (R5.3).
   */
  async putStatuses(statusesRaw: unknown, replacementsRaw: unknown): Promise<Status[]> {
    const v = validateLocalStatuses(statusesRaw, () => newId('st'));
    if (!v.ok) throw new HttpError(400, v.error);
    const next = v.value;
    const repl = isObj(replacementsRaw) ? replacementsRaw : {};
    return this.lock(async () => {
      const [td, set] = await Promise.all([this.tasksDoc.read(), this.settingsDoc.read()]);
      const keep = new Set(next.map((s) => s.id));
      const removed = set.statuses.filter((s) => !keep.has(s.id));
      const tasks = clone(td.tasks);
      const missing: string[] = [];
      for (const r of removed) {
        const used = tasks.filter((t) => t.statusId === r.id);
        if (!used.length) continue;
        const target = repl[r.id];
        if (typeof target !== 'string' || !keep.has(target)) missing.push(`${r.name} (${used.length} task)`);
        else for (const t of used) {
          t.statusId = target;
          t.updatedAt = nowIso();
        }
      }
      if (missing.length) throw new HttpError(409, `Pilih status pengganti untuk: ${missing.join(', ')}.`);
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      await this.settingsDoc.write({ ...clone(set), statuses: next });
      return next;
    });
  }

  async putSettings(raw: unknown): Promise<PublicSettings> {
    // Tokens travel in the same body but are kept apart from the settings file.
    const tok: Partial<Record<TokenKind, string | null | undefined>> = {};
    if (isObj(raw)) {
      for (const kind of ['jira', 'bitbucket'] as const) {
        const part = raw[kind];
        if (isObj(part) && 'token' in part) {
          const t = validateToken(part.token);
          if (!t.ok) throw new HttpError(400, t.error);
          tok[kind] = t.value;
        }
      }
    }
    return this.lock(async () => {
      const [set, sd] = await Promise.all([this.settingsDoc.read(), this.structureDoc.read()]);
      const cred = await this.credDoc.read();
      const after = (kind: TokenKind) => (tok[kind] === null ? false : typeof tok[kind] === 'string' ? true : Boolean(cred[kind]));
      const has = { jira: after('jira'), bitbucket: after('bitbucket') };
      const v = validateSettings(raw, set.settings, has);
      if (!v.ok) throw new HttpError(400, v.error);
      if (!sd.lists.some((l) => l.id === v.value.general.defaultListId)) throw new HttpError(400, 'Default list not found.');
      if (tok.jira !== undefined || tok.bitbucket !== undefined) {
        const key = await this.keys.get();
        const next = clone(cred);
        for (const kind of ['jira', 'bitbucket'] as const) {
          if (tok[kind] === null) delete next[kind];
          else if (typeof tok[kind] === 'string') next[kind] = encryptString(tok[kind] as string, key);
        }
        await this.credDoc.write(next);
      }
      await this.settingsDoc.write({ ...clone(set), settings: v.value });
      return publicSettings(v.value, has);
    });
  }

  /** The stored token, or `null` when none is set. Only the integrations call this, and the value is never sent to a browser. */
  async getToken(kind: TokenKind): Promise<string | null> {
    const cred = await this.credDoc.read();
    const enc = cred[kind];
    if (!enc) return null;
    try {
      return decryptString(enc, await this.keys.get());
    } catch {
      throw new HttpError(500, `Token ${kind === 'jira' ? 'Jira' : 'Bitbucket'} tidak dapat dibaca (kunci enkripsi berubah). Isi token lagi di Pengaturan.`);
    }
  }

  private async tokenFlags(): Promise<{ jira: boolean; bitbucket: boolean }> {
    try {
      const c = await this.credDoc.read();
      return { jira: Boolean(c.jira), bitbucket: Boolean(c.bitbucket) };
    } catch {
      return { jira: false, bitbucket: false };
    }
  }

  /* ---------- notifications ---------- */

  async listNotifications(): Promise<{ items: NotificationItem[]; unread: number }> {
    const n = await this.notifDoc.read();
    const items = [...n.items].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id));
    return { items: items.slice(0, 100), unread: n.items.filter((i) => !i.read).length };
  }

  /** Adds notifications whose `key` is new. Returns how many were added. */
  async addNotifications(list: { key: string; kind: NotificationKind; taskId?: string; title: string; message: string }[]): Promise<number> {
    if (!list.length) return 0;
    return this.lock(async () => {
      const n = clone(await this.notifDoc.read());
      const seen = new Set(n.items.map((i) => i.key));
      let added = 0;
      for (const c of list) {
        if (seen.has(c.key)) continue;
        seen.add(c.key);
        n.items.push({ id: newId('n'), key: c.key, kind: c.kind, ...(c.taskId ? { taskId: c.taskId } : {}), title: c.title, message: c.message, createdAt: nowIso(), read: false });
        added++;
      }
      if (!added) return 0;
      if (n.items.length > LIMITS.notifications) {
        // Oldest read first, then oldest unread.
        const byAge = [...n.items].sort((a, b) => Number(b.read) - Number(a.read) || a.createdAt.localeCompare(b.createdAt));
        const drop = new Set(byAge.slice(0, n.items.length - LIMITS.notifications).map((i) => i.id));
        n.items = n.items.filter((i) => !drop.has(i.id));
      }
      await this.notifDoc.write(n);
      return added;
    });
  }

  async markRead(ids: string[] | 'all'): Promise<number> {
    return this.lock(async () => {
      const n = clone(await this.notifDoc.read());
      for (const i of n.items) if (ids === 'all' || ids.includes(i.id)) i.read = true;
      await this.notifDoc.write(n);
      return n.items.filter((i) => !i.read).length;
    });
  }

  async clearNotifications(): Promise<void> {
    await this.lock(async () => {
      await this.notifDoc.write({ schemaVersion: SCHEMA_VERSION, items: [] });
    });
  }

  /** Generates due-soon / overdue notifications for `today` (`YYYY-MM-DD`, the user's local date). */
  async checkReminders(today: unknown): Promise<{ added: number; unread: number }> {
    if (!isDateString(today)) throw new HttpError(400, 'today must be YYYY-MM-DD.');
    const [td, set, statuses] = await Promise.all([this.tasksDoc.read(), this.settingsDoc.read(), this.allStatuses()]);
    const added = await this.addNotifications(computeReminders(td.tasks, statuses, today, set.settings));
    const n = await this.notifDoc.read();
    return { added, unread: n.items.filter((i) => !i.read).length };
  }

  /* ---------- Jira (phase 2) ---------- */

  async getJiraConfig(): Promise<JiraConfig> {
    return (await this.settingsDoc.read()).settings.jira;
  }

  async getBitbucketConfig(): Promise<BitbucketConfig> {
    return (await this.settingsDoc.read()).settings.bitbucket;
  }

  async getBitbucketState(): Promise<{ lastSyncAt?: string; lastFullAt?: string; fullScope: string[]; fullSig?: string }> {
    const b = await this.bbDoc.read();
    return { lastSyncAt: b.lastSyncAt, lastFullAt: b.lastFullAt, fullScope: b.fullScope ?? [], fullSig: b.fullSig };
  }

  async getTasksSnapshot(): Promise<Task[]> {
    return clone((await this.tasksDoc.read()).tasks);
  }

  async setBitbucketError(message: string): Promise<void> {
    await this.lock(async () => {
      const b = clone(await this.bbDoc.read());
      b.lastError = message;
      await this.bbDoc.write(b);
    });
  }

  /** Same contract as `applyJiraSync`: tasks first, then the sync state. Only the `bitbucket` field of tasks is changed by `compute`. */
  async applyBitbucketSync(compute: (current: Task[]) => { tasks: Task[]; counts: NonNullable<BitbucketInfo['counts']> }, at: string, full: { scope: string[]; sig: string } | null): Promise<NonNullable<BitbucketInfo['counts']>> {
    return this.lock(async () => {
      const td = await this.tasksDoc.read();
      const result = compute(clone(td.tasks));
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks: result.tasks });
      const b = clone(await this.bbDoc.read());
      b.lastSyncAt = at;
      if (full) {
        b.lastFullAt = at;
        b.fullScope = full.scope;
        b.fullSig = full.sig;
      }
      delete b.lastError;
      b.counts = result.counts;
      await this.bbDoc.write(b);
      return result.counts;
    });
  }

  async getJiraStatuses(): Promise<Status[]> {
    return (await this.jiraDoc.read()).projectStatuses;
  }

  async getDefaultListId(): Promise<string> {
    const [set, sd] = await Promise.all([this.settingsDoc.read(), this.structureDoc.read()]);
    const id = set.settings.general.defaultListId;
    return sd.lists.some((l) => l.id === id) ? id : DEFAULT_LIST_ID;
  }

  async notificationKinds(): Promise<TaskSettings['notifications']['kinds']> {
    return (await this.settingsDoc.read()).settings.notifications.kinds;
  }

  /** Remembers a failed sync. Task data is not touched. */
  async setJiraError(message: string): Promise<void> {
    await this.lock(async () => {
      const j = clone(await this.jiraDoc.read());
      j.lastError = message;
      await this.jiraDoc.write(j);
    });
  }

  /**
   * Applies a sync result in one go: `compute` receives the current tasks and returns the new ones.
   * Tasks are written first, then the sync state, so a crash in between never loses a task.
   */
  async applyJiraSync(
    compute: (current: Task[]) => { tasks: Task[]; counts: NonNullable<JiraInfo['counts']> },
    projectStatuses: Status[],
    at: string,
  ): Promise<NonNullable<JiraInfo['counts']>> {
    return this.lock(async () => {
      const td = await this.tasksDoc.read();
      const result = compute(clone(td.tasks));
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks: result.tasks });
      const j = clone(await this.jiraDoc.read());
      j.projectStatuses = projectStatuses;
      j.lastSyncAt = at;
      delete j.lastError;
      j.counts = result.counts;
      await this.jiraDoc.write(j);
      return result.counts;
    });
  }

  /** Replaces the Jira comments of a task (local comments stay). */
  async setJiraComments(taskId: string, comments: TaskComment[], at: string): Promise<Task> {
    return this.lock(async () => {
      const tasks = clone((await this.tasksDoc.read()).tasks);
      const task = tasks.find((t) => t.id === taskId);
      if (!task) throw new HttpError(404, 'Task not found.');
      if (!task.jira) throw new HttpError(400, 'Task is not linked to Jira.');
      task.comments = [...comments, ...task.comments.filter((c) => c.source === 'local')];
      task.jira.commentsFetchedAt = at;
      await this.tasksDoc.write({ schemaVersion: SCHEMA_VERSION, tasks });
      return task;
    });
  }

  async addNotificationsFiltered(list: { key: string; kind: NotificationKind; taskId?: string; title: string; message: string }[]): Promise<number> {
    const kinds = await this.notificationKinds();
    return this.addNotifications(list.filter((n) => kinds[n.kind]));
  }
}

/* ---------- helpers ---------- */

function publicSettings(s: TaskSettings, has: { jira: boolean; bitbucket: boolean }): PublicSettings {
  return { ...s, jira: { ...s.jira, hasToken: has.jira }, bitbucket: { ...s.bitbucket, hasToken: has.bitbucket } };
}

function jiraInfo(cfg: JiraConfig, j: JiraStateDoc, hasToken: boolean): JiraInfo {
  return {
    configured: Boolean(cfg.enabled && cfg.baseUrl && cfg.email && hasToken),
    ...(j.lastSyncAt ? { lastSyncAt: j.lastSyncAt } : {}),
    ...(j.lastError ? { lastError: j.lastError } : {}),
    ...(j.counts ? { counts: j.counts } : {}),
  };
}

function bitbucketInfo(cfg: BitbucketConfig, b: BitbucketStateDoc, hasToken: boolean): BitbucketInfo {
  return {
    configured: Boolean(cfg.enabled && cfg.workspace && cfg.repos.length && cfg.email && hasToken),
    ...(b.lastSyncAt ? { lastSyncAt: b.lastSyncAt } : {}),
    ...(b.lastError ? { lastError: b.lastError } : {}),
    ...(b.counts ? { counts: b.counts } : {}),
  };
}

function pickStructure(sd: StructureDoc): Structure {
  return { projects: sd.projects, folders: sd.folders, lists: sd.lists };
}

function nextRank(tasks: Task[], listId: string): number {
  let max = 0;
  for (const t of tasks) if (t.listId === listId && t.rank > max) max = t.rank;
  return max + LIMITS.rankStep;
}

/** Moves a task and its subtasks to another list, at the end of that list. */
function moveWithChildren(tasks: Task[], task: Task, listId: string): void {
  const family = tasks.filter((t) => t.id === task.id || t.parentId === task.id);
  let rank = nextRank(tasks.filter((t) => !family.includes(t)), listId);
  for (const t of family) {
    t.listId = listId;
    t.rank = rank;
    rank += LIMITS.rankStep;
    touch(t);
  }
}
