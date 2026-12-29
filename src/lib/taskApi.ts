import type { BitbucketInfo, JiraInfo, NotificationItem, Status, Structure, StructureKind, Task, TaskBootstrap, PublicSettings, TaskComment, TaskPatch } from '../../shared/task';

export class TaskApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

async function req<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  let data: Record<string, unknown> | null = null;
  try {
    data = (await res.json()) as Record<string, unknown>;
  } catch {
    /* empty body */
  }
  if (!res.ok) throw new TaskApiError(String(data?.error || `Permintaan gagal (${res.status})`), res.status);
  return data as T;
}
const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { 'Content-Type': 'application/json' },
  body: body === undefined ? undefined : JSON.stringify(body),
});
const enc = encodeURIComponent;

export type { StructureKind };

export const taskApi = {
  bootstrap: () => req<TaskBootstrap>('/api/task/bootstrap'),
  createTask: (input: TaskPatch & { title: string }) => req<Task>('/api/task/tasks', json('POST', input)),
  updateTask: (id: string, patch: TaskPatch) => req<Task>(`/api/task/tasks/${enc(id)}`, json('PATCH', patch)),
  moveTask: (id: string, body: { listId?: string; rank?: number }) => req<Task>(`/api/task/tasks/${enc(id)}/move`, json('POST', body)),
  deleteTask: (id: string) => req<{ deleted: string[] }>(`/api/task/tasks/${enc(id)}`, json('DELETE')),
  addComment: (id: string, body: string) => req<TaskComment>(`/api/task/tasks/${enc(id)}/comments`, json('POST', { body })),
  updateComment: (id: string, cid: string, body: string) => req<TaskComment>(`/api/task/tasks/${enc(id)}/comments/${enc(cid)}`, json('PATCH', { body })),
  deleteComment: (id: string, cid: string) => req<{ ok: true }>(`/api/task/tasks/${enc(id)}/comments/${enc(cid)}`, json('DELETE')),
  createStructure: (kind: StructureKind, body: { name: string; projectId?: string; folderId?: string }) => req<Structure>(`/api/task/structure/${kind}`, json('POST', body)),
  renameStructure: (kind: StructureKind, id: string, name: string) => req<Structure>(`/api/task/structure/${kind}/${enc(id)}`, json('PATCH', { name })),
  deleteStructure: (kind: StructureKind, id: string) => req<{ structure: Structure; moved: number }>(`/api/task/structure/${kind}/${enc(id)}`, json('DELETE')),
  putStatuses: (statuses: Partial<Status>[], replacements: Record<string, string>) => req<{ statuses: Status[] }>('/api/task/statuses', json('PUT', { statuses, replacements })),
  putSettings: (patch: unknown) => req<PublicSettings>('/api/task/settings', json('PUT', patch)),
  notifications: () => req<{ items: NotificationItem[]; unread: number }>('/api/task/notifications'),
  markRead: (ids: string[] | 'all') => req<{ unread: number }>('/api/task/notifications/read', json('POST', { ids })),
  clearNotifications: () => req<{ ok: true }>('/api/task/notifications', json('DELETE')),
  jiraTest: () => req<{ displayName: string }>('/api/task/jira/test', json('POST')),
  sync: () =>
    req<{
      jira?: { created: number; updated: number; missing: number; restored: number; at: string; capped: boolean };
      bitbucket?: { prs: number; branches: number; tasks: number; at: string; full: boolean };
      errors: string[];
    }>('/api/task/sync', json('POST')),
  bitbucketTest: () => req<{ displayName: string }>('/api/task/bitbucket/test', json('POST')),
  bitbucketRepos: () => req<{ repos: { slug: string; name: string }[] }>('/api/task/bitbucket/repos'),
  jiraSync: () => req<{ created: number; updated: number; missing: number; restored: number; at: string; capped: boolean }>('/api/task/jira/sync', json('POST')),
  jiraComments: (id: string) => req<Task>(`/api/task/jira/tasks/${enc(id)}/comments`),
  checkReminders: (today: string) => req<{ added: number; unread: number }>('/api/task/reminders/check', json('POST', { today })),
};
