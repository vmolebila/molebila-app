import { useState } from 'react';
import { LIMITS, PRIORITIES, PRIORITY_LABEL, type Priority, type Structure, type TaskPatch } from '../../../shared/task';
import { listOptions } from './TaskDrawer';
import { Dialog, btn, btnPrimary, field } from './ui';

export default function QuickAdd({
  structure,
  defaultListId,
  onCreate,
  onClose,
}: {
  structure: Structure;
  defaultListId: string;
  onCreate: (input: TaskPatch & { title: string }) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState('');
  const [priority, setPriority] = useState<Priority>('medium');
  const [due, setDue] = useState('');
  const [listId, setListId] = useState(defaultListId);
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    if (!title.trim() || busy) return;
    setBusy(true);
    try {
      await onCreate({ title: title.trim(), priority, listId, ...(due ? { dueDate: due } : {}) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog title="Task baru" onClose={onClose} testId="quick-add">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
        className="space-y-3"
      >
        <div>
          <label htmlFor="qa-title" className="mb-1 block text-xs text-on-surface-variant">
            Judul
          </label>
          <input id="qa-title" data-autofocus data-testid="qa-title" className={`${field} w-full`} value={title} maxLength={LIMITS.title} onChange={(e) => setTitle(e.target.value)} />
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label htmlFor="qa-priority" className="mb-1 block text-xs text-on-surface-variant">
              Prioritas
            </label>
            <select id="qa-priority" className={`${field} w-full`} value={priority} onChange={(e) => setPriority(e.target.value as Priority)}>
              {PRIORITIES.map((p) => (
                <option key={p} value={p}>
                  {PRIORITY_LABEL[p]}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="qa-due" className="mb-1 block text-xs text-on-surface-variant">
              Jatuh tempo
            </label>
            <input id="qa-due" type="date" className={`${field} w-full`} value={due} onChange={(e) => setDue(e.target.value)} />
          </div>
        </div>
        <div>
          <label htmlFor="qa-list" className="mb-1 block text-xs text-on-surface-variant">
            List
          </label>
          <select id="qa-list" className={`${field} w-full`} value={listId} onChange={(e) => setListId(e.target.value)}>
            {listOptions(structure).map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex justify-end gap-2 pt-1">
          <button type="button" className={btn} onClick={onClose}>
            Batal
          </button>
          <button type="submit" data-testid="qa-submit" className={btnPrimary} disabled={!title.trim() || busy}>
            Buat task
          </button>
        </div>
      </form>
    </Dialog>
  );
}
