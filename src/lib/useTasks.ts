import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { BitbucketInfo, JiraInfo, PublicSettings, Status, Structure, StructureKind, Task, TaskPatch } from '../../shared/task';
import { taskApi } from './taskApi';

export interface TasksState {
  loading: boolean;
  error: string;
  tasks: Task[];
  structure: Structure;
  statuses: Status[];
  settings: PublicSettings | null;
  jira: JiraInfo;
  bitbucket: BitbucketInfo;
  /** Bumps on every task change; the bell uses it to re-check reminders. */
  version: number;
}

const EMPTY_STRUCTURE: Structure = { projects: [], folders: [], lists: [] };

/** Loads the Task data and exposes mutations. Edits that come from dragging are applied optimistically. */
export function useTasks() {
  const [state, setState] = useState<TasksState>({ loading: true, error: '', tasks: [], structure: EMPTY_STRUCTURE, statuses: [], settings: null, jira: { configured: false }, bitbucket: { configured: false }, version: 0 });
  const tasksRef = useRef<Task[]>([]);
  tasksRef.current = state.tasks;

  const load = useCallback(async () => {
    try {
      const b = await taskApi.bootstrap();
      setState((s) => ({ loading: false, error: '', tasks: b.tasks, structure: b.structure, statuses: b.statuses, settings: b.settings, jira: b.jira, bitbucket: b.bitbucket, version: s.version + 1 }));
    } catch (e) {
      setState((s) => ({ ...s, loading: false, error: (e as Error).message }));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const setTasks = useCallback((fn: (t: Task[]) => Task[]) => {
    setState((s) => ({ ...s, tasks: fn(s.tasks), version: s.version + 1 }));
  }, []);
  const replaceTask = useCallback((t: Task) => setTasks((all) => all.map((x) => (x.id === t.id ? t : x))), [setTasks]);

  const api = useMemo(
    () => ({
      reload: load,
      async createTask(input: TaskPatch & { title: string }) {
        const t = await taskApi.createTask(input);
        setTasks((all) => [...all, t]);
        return t;
      },
      /** Applies `patch` at once, undoes it if the server refuses, then rethrows. */
      async updateTask(id: string, patch: TaskPatch) {
        const before = tasksRef.current.find((t) => t.id === id);
        if (before) {
          const { dueDate, parentId, ...rest } = patch;
          const optimistic: Task = { ...before, ...(rest as Partial<Task>) };
          if (dueDate === null) delete optimistic.dueDate;
          else if (dueDate !== undefined) optimistic.dueDate = dueDate;
          if (parentId === null) delete optimistic.parentId;
          else if (parentId !== undefined) optimistic.parentId = parentId;
          replaceTask(optimistic);
        }
        try {
          const t = await taskApi.updateTask(id, patch);
          replaceTask(t);
          return t;
        } catch (e) {
          if (before) replaceTask(before);
          throw e;
        }
      },
      async moveTask(id: string, body: { listId?: string; rank?: number }) {
        const before = tasksRef.current.find((t) => t.id === id);
        if (before && body.rank !== undefined && body.listId === undefined) replaceTask({ ...before, rank: body.rank });
        try {
          const t = await taskApi.moveTask(id, body);
          // A list change also moves subtasks, so reload them from the server.
          if (body.listId && body.listId !== before?.listId) await load();
          else replaceTask(t);
          return t;
        } catch (e) {
          if (before) replaceTask(before);
          throw e;
        }
      },
      async deleteTask(id: string) {
        const r = await taskApi.deleteTask(id);
        const gone = new Set(r.deleted);
        setTasks((all) => all.filter((t) => !gone.has(t.id)));
      },
      async addComment(id: string, body: string) {
        const c = await taskApi.addComment(id, body);
        setTasks((all) => all.map((t) => (t.id === id ? { ...t, comments: [...t.comments, c] } : t)));
      },
      async updateComment(id: string, cid: string, body: string) {
        const c = await taskApi.updateComment(id, cid, body);
        setTasks((all) => all.map((t) => (t.id === id ? { ...t, comments: t.comments.map((x) => (x.id === cid ? c : x)) } : t)));
      },
      async deleteComment(id: string, cid: string) {
        await taskApi.deleteComment(id, cid);
        setTasks((all) => all.map((t) => (t.id === id ? { ...t, comments: t.comments.filter((x) => x.id !== cid) } : t)));
      },
      async createStructure(kind: StructureKind, body: { name: string; projectId?: string; folderId?: string }) {
        const structure = await taskApi.createStructure(kind, body);
        setState((s) => ({ ...s, structure }));
      },
      async renameStructure(kind: StructureKind, id: string, name: string) {
        const structure = await taskApi.renameStructure(kind, id, name);
        setState((s) => ({ ...s, structure }));
      },
      async deleteStructure(kind: StructureKind, id: string) {
        const r = await taskApi.deleteStructure(kind, id);
        setState((s) => ({ ...s, structure: r.structure }));
        if (r.moved) await load();
        return r.moved;
      },
      async saveStatuses(statuses: Partial<Status>[], replacements: Record<string, string>) {
        await taskApi.putStatuses(statuses, replacements);
        await load();
      },
      /** Fetches the Jira comments of a task and stores them in it. */
      async loadJiraComments(id: string) {
        const t = await taskApi.jiraComments(id);
        replaceTask(t);
      },
      async saveSettings(patch: unknown) {
        const settings = await taskApi.putSettings(patch);
        setState((s) => ({ ...s, settings }));
        await load();
      },
    }),
    [load, replaceTask, setTasks],
  );

  return { ...state, ...api };
}

export type TasksApi = ReturnType<typeof useTasks>;
