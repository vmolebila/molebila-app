import { useState } from 'react';
import { CATEGORIES, CATEGORY_LABEL, DEFAULT_JQL, type Category, type NotificationKind, type PublicSettings, type Status, type TaskView } from '../../../shared/task';
import { taskApi } from '../../lib/taskApi';
import type { TasksApi } from '../../lib/useTasks';
import { listOptions } from './TaskDrawer';
import { Dialog, btn, btnDanger, btnPrimary, field } from './ui';

type Tab = 'umum' | 'status' | 'notifikasi' | 'jira' | 'bitbucket';
const TABS: [Tab, string][] = [
  ['umum', 'Umum'],
  ['status', 'Status'],
  ['notifikasi', 'Notifikasi'],
  ['jira', 'Jira'],
  ['bitbucket', 'Bitbucket'],
];

interface Row {
  id?: string;
  name: string;
  category: Category;
  color: string;
}

const KIND_LABELS: Partial<Record<NotificationKind, string>> = {
  'due-soon': 'Segera jatuh tempo',
  overdue: 'Terlambat',
  'jira-assigned': 'Task Jira baru ditugaskan ke saya',
  'jira-status': 'Status task Jira berubah',
  'pr-new': 'Pull request baru untuk task saya',
  'pr-merged': 'Pull request di-merge',
};

export default function SettingsDialog({ api, onClose, notify }: { api: TasksApi; onClose: () => void; notify: (k: 'ok' | 'error', t: string) => void }) {
  const [tab, setTab] = useState<Tab>('umum');
  const settings = api.settings as PublicSettings;
  return (
    <Dialog title="Pengaturan Task" onClose={onClose} wide testId="settings-dialog">
      <div role="tablist" aria-label="Bagian pengaturan" className="mb-4 flex gap-1 border-b border-outline-variant">
        {TABS.map(([id, label]) => (
          <button
            key={id}
            role="tab"
            type="button"
            aria-selected={tab === id}
            data-testid={`settings-tab-${id}`}
            onClick={() => setTab(id)}
            className={`-mb-px border-b-2 px-3 py-1.5 text-xs transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${tab === id ? 'border-accent text-accent' : 'border-transparent text-on-surface-variant hover:text-on-surface'}`}
          >
            {label}
          </button>
        ))}
      </div>
      {tab === 'umum' && <General api={api} settings={settings} notify={notify} />}
      {tab === 'status' && <Statuses api={api} notify={notify} />}
      {tab === 'notifikasi' && <Notifications api={api} settings={settings} notify={notify} />}
      {tab === 'jira' && <Jira api={api} settings={settings} notify={notify} />}
      {tab === 'bitbucket' && <Bitbucket api={api} settings={settings} notify={notify} />}
      <div className="mt-5 flex justify-end">
        <button className={btn} onClick={onClose}>
          Tutup
        </button>
      </div>
    </Dialog>
  );
}

function General({ api, settings, notify }: { api: TasksApi; settings: PublicSettings; notify: (k: 'ok' | 'error', t: string) => void }) {
  const [view, setView] = useState<TaskView>(settings.general.defaultView);
  const [weekStart, setWeekStart] = useState<0 | 1>(settings.general.weekStart);
  const [listId, setListId] = useState(settings.general.defaultListId);
  const [startDay, setStartDay] = useState(settings.general.periodStartDay);
  const save = async () => {
    try {
      await api.saveSettings({ general: { defaultView: view, weekStart, defaultListId: listId, periodStartDay: startDay } });
      notify('ok', 'Pengaturan umum disimpan.');
    } catch (e) {
      notify('error', (e as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      <div>
        <label htmlFor="s-view" className="mb-1 block text-xs text-on-surface-variant">
          Tampilan awal
        </label>
        <select id="s-view" data-testid="s-view" className={`${field} w-full`} value={view} onChange={(e) => setView(e.target.value as TaskView)}>
          <option value="list">List</option>
          <option value="board">Board</option>
          <option value="calendar">Kalender</option>
        </select>
      </div>
      <div>
        <label htmlFor="s-week" className="mb-1 block text-xs text-on-surface-variant">
          Awal pekan
        </label>
        <select id="s-week" className={`${field} w-full`} value={weekStart} onChange={(e) => setWeekStart(Number(e.target.value) as 0 | 1)}>
          <option value={1}>Senin</option>
          <option value={0}>Minggu</option>
        </select>
      </div>
      <div>
        <label htmlFor="s-list" className="mb-1 block text-xs text-on-surface-variant">
          List default untuk task baru
        </label>
        <select id="s-list" className={`${field} w-full`} value={listId} onChange={(e) => setListId(e.target.value)}>
          {listOptions(api.structure).map((o) => (
            <option key={o.id} value={o.id}>
              {o.label}
            </option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="s-start" className="mb-1 block text-xs text-on-surface-variant">
          Periode dimulai tanggal (1 sampai 28)
        </label>
        <input id="s-start" data-testid="s-start-day" type="number" min={1} max={28} className={`${field} w-24`} value={startDay} onChange={(e) => setStartDay(Number(e.target.value))} />
        <p className="mt-1 text-[11px] text-on-surface-variant">
          Dipakai oleh filter “Periode ini / lalu / depan”. Tanggal 14 berarti periode berjalan dari tanggal 14 bulan ini sampai tanggal 13 bulan berikutnya. Tanggal 1 sama dengan satu bulan kalender.
        </p>
      </div>
      <button className={btnPrimary} data-testid="s-save-general" onClick={() => void save()}>
        Simpan
      </button>
    </div>
  );
}

function Statuses({ api, notify }: { api: TasksApi; notify: (k: 'ok' | 'error', t: string) => void }) {
  const initial: Row[] = api.statuses
    .filter((s) => s.source === 'local')
    .sort((a, b) => a.order - b.order)
    .map((s) => ({ id: s.id, name: s.name, category: s.category, color: s.color ?? '#94a3b8' }));
  const [rows, setRows] = useState<Row[]>(initial);
  const [repl, setRepl] = useState<Record<string, string>>({});
  const [error, setError] = useState('');

  const keptIds = new Set(rows.map((r) => r.id).filter(Boolean) as string[]);
  const removed: Status[] = api.statuses.filter((s) => s.source === 'local' && !keptIds.has(s.id));
  const removedInUse = removed.map((s) => ({ s, n: api.tasks.filter((t) => t.statusId === s.id).length })).filter((x) => x.n > 0);

  const update = (i: number, patch: Partial<Row>) => setRows((r) => r.map((x, j) => (j === i ? { ...x, ...patch } : x)));
  const move = (i: number, d: -1 | 1) =>
    setRows((r) => {
      const j = i + d;
      if (j < 0 || j >= r.length) return r;
      const c = [...r];
      [c[i], c[j]] = [c[j], c[i]];
      return c;
    });

  const save = async () => {
    setError('');
    const missing = removedInUse.filter(({ s }) => !repl[s.id] || !keptIds.has(repl[s.id]));
    if (missing.length) {
      setError(`Pilih status pengganti untuk: ${missing.map((m) => m.s.name).join(', ')}.`);
      return;
    }
    try {
      await api.saveStatuses(
        rows.map((r) => ({ ...(r.id ? { id: r.id } : {}), name: r.name, category: r.category, color: r.color })),
        repl,
      );
      notify('ok', 'Status disimpan.');
      setRepl({});
    } catch (e) {
      setError((e as Error).message);
    }
  };

  return (
    <div>
      <p className="mb-2 text-xs text-on-surface-variant">Setiap status wajib punya kategori. Kategori menentukan apakah task dianggap selesai. Status dari Jira dipakai apa adanya dan tidak diatur di sini.</p>
      <ul className="space-y-1.5" data-testid="status-rows">
        {rows.map((r, i) => (
          <li key={r.id ?? `new${i}`} className="flex items-center gap-2" data-testid="status-row">
            <input aria-label="Warna status" type="color" className="h-7 w-8 cursor-pointer rounded border border-control bg-transparent" value={r.color} onChange={(e) => update(i, { color: e.target.value })} />
            <input aria-label="Nama status" className={`${field} min-w-0 flex-1`} value={r.name} maxLength={80} onChange={(e) => update(i, { name: e.target.value })} />
            <select aria-label="Kategori status" className={field} value={r.category} onChange={(e) => update(i, { category: e.target.value as Category })}>
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {CATEGORY_LABEL[c]}
                </option>
              ))}
            </select>
            <button type="button" aria-label="Naikkan" className={btn} disabled={i === 0} onClick={() => move(i, -1)}>
              ↑
            </button>
            <button type="button" aria-label="Turunkan" className={btn} disabled={i === rows.length - 1} onClick={() => move(i, 1)}>
              ↓
            </button>
            <button type="button" aria-label={`Hapus status ${r.name}`} className={btn} disabled={rows.length <= 1} onClick={() => setRows((x) => x.filter((_, j) => j !== i))}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      <button type="button" data-testid="status-add" className={`${btn} mt-2`} onClick={() => setRows((r) => [...r, { name: '', category: 'doing', color: '#a78bfa' }])}>
        + Status
      </button>
      {removedInUse.length > 0 && (
        <div className="mt-3 rounded border border-warning/30 bg-warning/10 p-2 text-xs text-warning">
          {removedInUse.map(({ s, n }) => (
            <label key={s.id} className="mb-1 flex items-center gap-2">
              <span className="flex-1">
                “{s.name}” dipakai {n} task. Pindahkan ke:
              </span>
              <select aria-label={`Pengganti untuk ${s.name}`} className={field} value={repl[s.id] ?? ''} onChange={(e) => setRepl((x) => ({ ...x, [s.id]: e.target.value }))}>
                <option value="">Pilih status…</option>
                {rows
                  .filter((r) => r.id)
                  .map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
              </select>
            </label>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="mt-2 text-xs text-error" data-testid="status-error">
          {error}
        </p>
      )}
      <button type="button" className={`${btnPrimary} mt-3`} data-testid="s-save-status" onClick={() => void save()}>
        Simpan status
      </button>
    </div>
  );
}

function Notifications({ api, settings, notify }: { api: TasksApi; settings: PublicSettings; notify: (k: 'ok' | 'error', t: string) => void }) {
  const [days, setDays] = useState(settings.notifications.dueSoonDays);
  const [kinds, setKinds] = useState(settings.notifications.kinds);
  const save = async () => {
    try {
      await api.saveSettings({ notifications: { dueSoonDays: days, kinds } });
      notify('ok', 'Pengaturan notifikasi disimpan.');
    } catch (e) {
      notify('error', (e as Error).message);
    }
  };
  return (
    <div className="space-y-3">
      {(Object.keys(KIND_LABELS) as NotificationKind[]).map((k) => (
        <label key={k} className="flex items-center gap-2 text-sm text-on-surface">
          <input type="checkbox" className="accent-cyan-400" data-testid={`kind-${k}`} checked={kinds[k]} onChange={(e) => setKinds((x) => ({ ...x, [k]: e.target.checked }))} />
          {KIND_LABELS[k]}
        </label>
      ))}
      <div>
        <label htmlFor="s-days" className="mb-1 block text-xs text-on-surface-variant">
          Jendela “segera jatuh tempo” (hari, 0 sampai 14)
        </label>
        <input id="s-days" data-testid="s-days" type="number" min={0} max={14} className={`${field} w-24`} value={days} onChange={(e) => setDays(Number(e.target.value))} />
      </div>
      <p className="text-xs text-on-surface-variant">Pengingat hanya muncul di dalam aplikasi (ikon lonceng) saat halaman Task atau halaman utama terbuka.</p>
      <button className={btnPrimary} data-testid="s-save-notif" onClick={() => void save()}>
        Simpan
      </button>
    </div>
  );
}


/** Token input. The stored token is never shown: the field is empty, and typing a value replaces it. */
function TokenField({ id, testId, value, hasToken, onChange }: { id: string; testId: string; value: string; hasToken: boolean; onChange: (v: string) => void }) {
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs text-on-surface-variant">
        Token API
      </label>
      <input
        id={id}
        data-testid={testId}
        type="password"
        autoComplete="new-password"
        spellCheck={false}
        className={`${field} w-full`}
        placeholder={hasToken ? 'Token tersimpan. Kosongkan untuk tetap memakainya.' : 'Tempel token di sini'}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
      <p className="mt-1 text-[11px] text-on-surface-variant">
        {hasToken ? '✓ Token tersimpan (terenkripsi di folder data Task). ' : ''}Token tidak pernah ditampilkan lagi dan tidak dikirim ke tempat lain selain server Jira atau Bitbucket.
      </p>
    </div>
  );
}

function Jira({ api, settings, notify }: { api: TasksApi; settings: PublicSettings; notify: (k: 'ok' | 'error', t: string) => void }) {
  const j = settings.jira;
  const [enabled, setEnabled] = useState(j.enabled);
  const [baseUrl, setBaseUrl] = useState(j.baseUrl);
  const [email, setEmail] = useState(j.email);
  const [token, setToken] = useState('');
  const [jql, setJql] = useState(j.jql);
  const [autoSync, setAutoSync] = useState(j.autoSync);
  const [interval, setIntervalMin] = useState(j.intervalMin);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const payload = () => ({ jira: { enabled, baseUrl, email, jql, autoSync, intervalMin: interval, ...(token ? { token } : {}) } });
  const save = async (): Promise<boolean> => {
    setMsg(null);
    try {
      await api.saveSettings(payload());
      setToken('');
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    }
  };

  return (
    <div className="space-y-3" data-testid="jira-settings">
      <p className="text-xs text-on-surface-variant">Sync satu arah (Jira → Task). Aplikasi hanya membaca dari Jira, tidak pernah menulis.</p>
      <label className="flex items-center gap-2 text-sm text-on-surface">
        <input type="checkbox" className="accent-cyan-400" data-testid="jira-enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Aktifkan sync Jira
      </label>
      <div>
        <label htmlFor="j-url" className="mb-1 block text-xs text-on-surface-variant">
          URL Jira Cloud
        </label>
        <input id="j-url" data-testid="jira-url" className={`${field} w-full`} placeholder="https://situs-anda.atlassian.net" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </div>
      <div>
        <label htmlFor="j-email" className="mb-1 block text-xs text-on-surface-variant">
          Email akun Atlassian
        </label>
        <input id="j-email" data-testid="jira-email" className={`${field} w-full`} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
      </div>
      <TokenField id="j-token" testId="jira-token" value={token} hasToken={j.hasToken} onChange={setToken} />
      <div>
        <label htmlFor="j-jql" className="mb-1 block text-xs text-on-surface-variant">
          JQL (issue yang ditarik)
        </label>
        <textarea id="j-jql" data-testid="jira-jql" rows={2} maxLength={2000} className={`${field} w-full font-mono text-xs`} value={jql} onChange={(e) => setJql(e.target.value)} />
        <button type="button" className="mt-0.5 text-[11px] text-accent hover:underline" onClick={() => setJql(DEFAULT_JQL)}>
          Pakai JQL default
        </button>
      </div>
      <div className="flex items-center gap-4">
        <label className="flex items-center gap-2 text-sm text-on-surface">
          <input type="checkbox" className="accent-cyan-400" checked={autoSync} onChange={(e) => setAutoSync(e.target.checked)} />
          Sync otomatis
        </label>
        <label className="flex items-center gap-2 text-sm text-on-surface">
          Setiap
          <input data-testid="jira-interval" type="number" min={5} max={120} className={`${field} w-20`} value={interval} onChange={(e) => setIntervalMin(Number(e.target.value))} />
          menit
        </label>
      </div>
      {api.jira.lastSyncAt && <p className="text-xs text-on-surface-variant">Sync terakhir: {new Date(api.jira.lastSyncAt).toLocaleString('id-ID')}</p>}
      {api.jira.lastError && <p className="text-xs text-error">Kesalahan terakhir: {api.jira.lastError}</p>}
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} data-testid="jira-msg" className={`text-xs ${msg.ok ? 'text-success' : 'text-error'}`}>
          {msg.text}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className={btnPrimary}
          data-testid="jira-save"
          disabled={busy}
          onClick={async () => {
            if (await save()) {
              setMsg({ ok: true, text: 'Pengaturan Jira disimpan.' });
              notify('ok', 'Pengaturan Jira disimpan.');
            }
          }}
        >
          Simpan
        </button>
        <button
          className={btn}
          data-testid="jira-test"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            try {
              if (!(await save())) return;
              const r = await taskApi.jiraTest();
              setMsg({ ok: true, text: `Terhubung sebagai ${r.displayName}.` });
            } catch (e) {
              setMsg({ ok: false, text: (e as Error).message });
            } finally {
              setBusy(false);
            }
          }}
        >
          Tes koneksi
        </button>
        {j.hasToken && (
          <button
            className={btnDanger}
            data-testid="jira-token-clear"
            disabled={busy}
            onClick={async () => {
              setMsg(null);
              try {
                // Without a token sync cannot run, so it is switched off together with the token.
                await api.saveSettings({ jira: { enabled: false, token: null } });
                setEnabled(false);
                setToken('');
                setMsg({ ok: true, text: 'Token Jira dihapus dan sync dimatikan.' });
              } catch (e) {
                setMsg({ ok: false, text: (e as Error).message });
              }
            }}
          >
            Hapus token
          </button>
        )}
      </div>
    </div>
  );
}

function Bitbucket({ api, settings, notify }: { api: TasksApi; settings: PublicSettings; notify: (k: 'ok' | 'error', t: string) => void }) {
  const b = settings.bitbucket;
  const [enabled, setEnabled] = useState(b.enabled);
  const [workspace, setWorkspace] = useState(b.workspace);
  const [email, setEmail] = useState(b.email || settings.jira.email);
  const [token, setToken] = useState('');
  const [baseUrl, setBaseUrl] = useState(b.baseUrl);
  const [repos, setRepos] = useState<string[]>(b.repos);
  const [available, setAvailable] = useState<{ slug: string; name: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  /** Connection fields only: enough to test or list repositories without touching "enabled" or the repository choice. */
  const saveConnection = async (): Promise<boolean> => {
    try {
      await api.saveSettings({ bitbucket: { workspace, email, baseUrl, ...(token ? { token } : {}) } });
      setToken('');
      return true;
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message });
      return false;
    }
  };
  const toggleRepo = (slug: string) => setRepos((r) => (r.includes(slug) ? r.filter((x) => x !== slug) : [...r, slug]));
  const shown = [...new Map([...repos.map((slug) => ({ slug, name: slug })), ...available].map((r) => [r.slug, r])).values()].sort((a, c) => a.slug.localeCompare(c.slug));

  return (
    <div className="space-y-3" data-testid="bitbucket-settings">
      <p className="text-xs text-on-surface-variant">
        Hanya membaca. Pull request dan branch yang menyebut key issue Jira (misalnya <code>PRJ-123</code>) ditautkan ke task Jira yang sesuai. Buat API token Bitbucket dengan scope <code>read:user</code>, <code>read:repository</code>, dan <code>read:pullrequest</code>.
      </p>
      <label className="flex items-center gap-2 text-sm text-on-surface">
        <input type="checkbox" className="accent-cyan-400" data-testid="bb-enabled" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
        Aktifkan sync Bitbucket
      </label>
      <div className="grid grid-cols-2 gap-3">
        <div>
          <label htmlFor="b-ws" className="mb-1 block text-xs text-on-surface-variant">
            Workspace (slug)
          </label>
          <input id="b-ws" data-testid="bb-workspace" className={`${field} w-full`} value={workspace} onChange={(e) => setWorkspace(e.target.value)} />
        </div>
        <div>
          <label htmlFor="b-email" className="mb-1 block text-xs text-on-surface-variant">
            Email akun Atlassian
          </label>
          <input id="b-email" data-testid="bb-email" className={`${field} w-full`} type="email" autoComplete="off" value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
      </div>
      <TokenField id="b-token" testId="bb-token" value={token} hasToken={b.hasToken} onChange={setToken} />
      <details className="text-xs text-on-surface-variant">
        <summary className="cursor-pointer">Lanjutan</summary>
        <label htmlFor="b-url" className="mb-1 mt-2 block text-on-surface-variant">
          URL API
        </label>
        <input id="b-url" data-testid="bb-url" className={`${field} w-full`} value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} />
      </details>
      <div>
        <div className="mb-1 flex items-center gap-2">
          <span className="text-xs text-on-surface-variant">Repository yang dipantau ({repos.length})</span>
          <button
            type="button"
            className={btn}
            data-testid="bb-load"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setMsg(null);
              try {
                if (!(await saveConnection())) return;
                setAvailable((await taskApi.bitbucketRepos()).repos);
              } catch (e) {
                setMsg({ ok: false, text: (e as Error).message });
              } finally {
                setBusy(false);
              }
            }}
          >
            Muat repository
          </button>
        </div>
        <ul className="max-h-40 space-y-0.5 overflow-auto rounded border border-outline-variant bg-surface-lowest p-2 pm-scroll" data-testid="bb-repos">
          {shown.length === 0 && <li className="text-xs text-muted">Klik “Muat repository” untuk memilih.</li>}
          {shown.map((r) => (
            <li key={r.slug}>
              <label className="flex items-center gap-2 text-sm text-on-surface">
                <input type="checkbox" className="accent-cyan-400" checked={repos.includes(r.slug)} onChange={() => toggleRepo(r.slug)} />
                {r.slug}
                {r.name !== r.slug && <span className="text-xs text-on-surface-variant">{r.name}</span>}
              </label>
            </li>
          ))}
        </ul>
      </div>
      {api.bitbucket.lastSyncAt && <p className="text-xs text-on-surface-variant">Sync terakhir: {new Date(api.bitbucket.lastSyncAt).toLocaleString('id-ID')}</p>}
      {api.bitbucket.lastError && <p className="text-xs text-error">Kesalahan terakhir: {api.bitbucket.lastError}</p>}
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} data-testid="bb-msg" className={`text-xs ${msg.ok ? 'text-success' : 'text-error'}`}>
          {msg.text}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          className={btnPrimary}
          data-testid="bb-save"
          disabled={busy}
          onClick={async () => {
            setMsg(null);
            try {
              await api.saveSettings({ bitbucket: { enabled, workspace, repos, email, baseUrl, ...(token ? { token } : {}) } });
              setToken('');
              setMsg({ ok: true, text: 'Pengaturan Bitbucket disimpan.' });
              notify('ok', 'Pengaturan Bitbucket disimpan.');
            } catch (e) {
              setMsg({ ok: false, text: (e as Error).message });
            }
          }}
        >
          Simpan
        </button>
        <button
          className={btn}
          data-testid="bb-test"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setMsg(null);
            try {
              if (!(await saveConnection())) return;
              const r = await taskApi.bitbucketTest();
              setMsg({ ok: true, text: `Terhubung sebagai ${r.displayName}.` });
            } catch (e) {
              setMsg({ ok: false, text: (e as Error).message });
            } finally {
              setBusy(false);
            }
          }}
        >
          Tes koneksi
        </button>
        {b.hasToken && (
          <button
            className={btnDanger}
            data-testid="bb-token-clear"
            disabled={busy}
            onClick={async () => {
              setMsg(null);
              try {
                await api.saveSettings({ bitbucket: { enabled: false, token: null } });
                setEnabled(false);
                setToken('');
                setMsg({ ok: true, text: 'Token Bitbucket dihapus dan sync dimatikan.' });
              } catch (e) {
                setMsg({ ok: false, text: (e as Error).message });
              }
            }}
          >
            Hapus token
          </button>
        )}
      </div>
    </div>
  );
}
