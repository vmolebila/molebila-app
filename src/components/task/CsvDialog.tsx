import { useState } from 'react';
import { buildCsv, csvFileName } from '../../../shared/taskCsv';
import type { Status, Structure, Task } from '../../../shared/task';
import { saveBlob } from '../../lib/download';
import { Dialog, btn, btnPrimary } from './ui';

export default function CsvDialog({ filtered, all, statuses, structure, onClose }: { filtered: Task[]; all: Task[]; statuses: Status[]; structure: Structure; onClose: () => void }) {
  const [scope, setScope] = useState<'filtered' | 'all'>('filtered');
  const rows = scope === 'filtered' ? filtered : all;
  const download = () => {
    const csv = buildCsv(rows, { statuses, structure, allTasks: all });
    saveBlob(csv, csvFileName(), 'text/csv;charset=utf-8');
    onClose();
  };
  return (
    <Dialog title="Ekspor CSV" onClose={onClose} testId="csv-dialog">
      <fieldset className="space-y-2 text-sm text-on-surface">
        <legend className="sr-only">Cakupan ekspor</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="csv-scope" data-testid="csv-filtered" className="accent-cyan-400" checked={scope === 'filtered'} onChange={() => setScope('filtered')} />
          Sesuai filter saat ini ({filtered.length} task)
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="csv-scope" data-testid="csv-all" className="accent-cyan-400" checked={scope === 'all'} onChange={() => setScope('all')} />
          Semua task, termasuk arsip ({all.length} task)
        </label>
      </fieldset>
      <p className="mt-3 text-xs text-on-surface-variant">File dibuat di browser. Komentar dan token tidak ikut diekspor.</p>
      <div className="mt-4 flex justify-end gap-2">
        <button className={btn} onClick={onClose}>
          Batal
        </button>
        <button data-autofocus data-testid="csv-download" className={btnPrimary} disabled={rows.length === 0} onClick={download}>
          Unduh CSV
        </button>
      </div>
    </Dialog>
  );
}
