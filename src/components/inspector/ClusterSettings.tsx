import { useState } from 'react';
import { DEFAULT_CLUSTER, MAX_CLUSTERS, type ClusterInput, type PublicCluster } from '../../../shared/inspector';
import { inspectorApi } from '../../lib/inspectorApi';
import { Modal, btnGhost, btnPrimary } from '../ui';

interface Row {
  id: string;
  name: string;
  url: string;
  username: string;
  /** '' keeps the stored password. */
  password: string;
  clearPassword: boolean;
  hasPassword: boolean;
  index: string;
  timeField: string;
  levelField: string;
  levelWithin: string;
  errorValues: string;
  serviceField: string;
  services: string;
  messageField: string;
  groupField: string;
}

const csv = (s: string) => s.split(',').map((x) => x.trim()).filter(Boolean);

const toRow = (c: PublicCluster): Row => ({
  ...c,
  levelWithin: String(c.levelWithin),
  password: '',
  clearPassword: false,
  errorValues: c.errorValues.join(', '),
  services: c.services.join(', '),
});

const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24) || 'cluster';
const newId = (name: string, taken: Set<string>) => {
  let id = slug(name);
  for (let i = 2; taken.has(id); i++) id = `${slug(name).slice(0, 20)}-${i}`;
  return id;
};

const blank = (id: string): Row => ({
  id,
  name: '',
  url: '',
  password: '',
  clearPassword: false,
  hasPassword: false,
  ...DEFAULT_CLUSTER,
  levelWithin: String(DEFAULT_CLUSTER.levelWithin),
  errorValues: DEFAULT_CLUSTER.errorValues.join(', '),
  services: '',
});

const input = 'w-full rounded border border-pm-border bg-pm-bg px-2 py-1 text-xs text-pm-text focus:border-pm-orange focus:outline-none';

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block text-[11px] text-pm-mute">
      {label}
      <div className="mt-0.5">{children}</div>
      {hint && <span className="text-[11px] text-pm-mute/70">{hint}</span>}
    </label>
  );
}

export default function ClusterSettings({ clusters, onClose, onSaved }: { clusters: PublicCluster[]; onClose: () => void; onSaved: (c: PublicCluster[]) => void }) {
  const [rows, setRows] = useState<Row[]>(() => clusters.map(toRow));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');

  const patch = (i: number, p: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...p } : r)));

  const save = async () => {
    setSaving(true);
    setError('');
    try {
      const body: ClusterInput[] = rows.map((r) => ({
        id: r.id,
        name: r.name,
        url: r.url,
        username: r.username,
        index: r.index,
        timeField: r.timeField,
        levelField: r.levelField,
        levelWithin: Number(r.levelWithin),
        errorValues: csv(r.errorValues),
        serviceField: r.serviceField,
        services: csv(r.services),
        messageField: r.messageField,
        groupField: r.groupField,
        password: r.clearPassword ? null : r.password === '' ? undefined : r.password,
      }));
      onSaved(await inspectorApi.saveClusters(body));
      onClose();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal title="OpenSearch clusters" onClose={onClose} wide>
      <div className="space-y-4">
        {rows.length === 0 && <p className="text-xs text-pm-mute">No cluster yet. Add one to start.</p>}
        {rows.map((r, i) => (
          <fieldset key={r.id} className="space-y-2 rounded border border-pm-border p-3" data-testid={`cluster-form-${r.id}`}>
            <legend className="px-1 font-mono text-[11px] text-pm-mute">{r.id}</legend>
            <div className="grid grid-cols-2 gap-2">
              <Field label="Name">
                <input className={input} value={r.name} onChange={(e) => patch(i, { name: e.target.value })} aria-label="Cluster name" />
              </Field>
              <Field label="URL">
                <input className={input} value={r.url} placeholder="https://opensearch.example.com:9200" onChange={(e) => patch(i, { url: e.target.value })} aria-label="Cluster URL" />
              </Field>
              <Field label="Username (optional)">
                <input className={input} value={r.username} autoComplete="off" onChange={(e) => patch(i, { username: e.target.value })} />
              </Field>
              <Field label="Password" hint={r.hasPassword && !r.clearPassword ? 'Stored. Leave blank to keep it.' : undefined}>
                <div className="flex gap-1">
                  <input
                    className={input}
                    type="password"
                    autoComplete="new-password"
                    value={r.password}
                    placeholder={r.hasPassword && !r.clearPassword ? '••••••••' : ''}
                    onChange={(e) => patch(i, { password: e.target.value, clearPassword: false })}
                  />
                  {r.hasPassword && (
                    <button type="button" className={`${btnGhost} !px-2 !py-0.5 text-[11px]`} onClick={() => patch(i, { clearPassword: !r.clearPassword, password: '' })}>
                      {r.clearPassword ? 'Undo' : 'Remove'}
                    </button>
                  )}
                </div>
              </Field>
              <Field label="Index pattern">
                <input className={input} value={r.index} onChange={(e) => patch(i, { index: e.target.value })} />
              </Field>
              <Field label="Time field">
                <input className={input} value={r.timeField} onChange={(e) => patch(i, { timeField: e.target.value })} />
              </Field>
              <Field label="Level field" hint="Optional. Empty = look for the error values inside the message.">
                <input className={input} value={r.levelField} onChange={(e) => patch(i, { levelField: e.target.value })} />
              </Field>
              {r.levelField.trim() === '' && (
                <Field label="Level position (words)" hint="The level word (ERROR, ...) must be within the first N words of the message.">
                  <input className={input} type="number" min={1} max={200} value={r.levelWithin} onChange={(e) => patch(i, { levelWithin: e.target.value })} />
                </Field>
              )}
              <Field label="Error values" hint="Comma separated. Case matters on keyword fields.">
                <input className={input} value={r.errorValues} onChange={(e) => patch(i, { errorValues: e.target.value })} />
              </Field>
              <Field label="Service field" hint="Optional, e.g. container_name.">
                <input className={input} value={r.serviceField} onChange={(e) => patch(i, { serviceField: e.target.value })} />
              </Field>
              <Field label="Services" hint="Comma separated. Empty = all services.">
                <input className={input} value={r.services} onChange={(e) => patch(i, { services: e.target.value })} />
              </Field>
              <Field label="Message field (default column)">
                <input className={input} value={r.messageField} onChange={(e) => patch(i, { messageField: e.target.value })} />
              </Field>
              <Field label="Group-by field" hint="Keyword field. Empty = group by the message text (ids and numbers ignored).">
                <input className={input} value={r.groupField} onChange={(e) => patch(i, { groupField: e.target.value })} />
              </Field>
            </div>
            <button type="button" className="text-[11px] text-error hover:underline" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
              Remove cluster
            </button>
          </fieldset>
        ))}
        <button
          type="button"
          className={btnGhost}
          disabled={rows.length >= MAX_CLUSTERS}
          onClick={() => setRows((rs) => [...rs, blank(newId(`cluster-${rs.length + 1}`, new Set(rs.map((r) => r.id))))])}
        >
          + Add cluster
        </button>
        {error && (
          <p role="alert" className="text-xs text-error">
            {error}
          </p>
        )}
        <div className="flex justify-end gap-2">
          <button type="button" className={btnGhost} onClick={onClose}>
            Cancel
          </button>
          <button type="button" className={btnPrimary} onClick={save} disabled={saving}>
            {saving ? 'Saving…' : 'Save'}
          </button>
        </div>
      </div>
    </Modal>
  );
}
