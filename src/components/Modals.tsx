import { useState } from 'react';
import { folderOptions } from '../lib/tree';
import { mkKV } from '../lib/kv';
import type { Doc, KV } from '../lib/types';
import KvTable from './KvTable';
import { Modal, btnGhost, btnPrimary } from './ui';

/** Sidebar Import: a Postman collection (JSON) or a raw cURL command (opens as a new request). */
export function ImportModal({ onImport, onImportCurl, onClose }: { onImport: (text: string) => Promise<void>; onImportCurl: (text: string) => void; onClose: () => void }) {
  const [mode, setMode] = useState<'collection' | 'curl'>('collection');
  const [text, setText] = useState('');
  const [curl, setCurl] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const onFile = async (f: File | undefined) => {
    if (!f) return;
    setErr('');
    setText(await f.text());
  };
  const submit = async () => {
    setErr('');
    if (mode === 'curl') {
      if (!curl.trim()) {
        setErr('Paste a cURL command first.');
        return;
      }
      try {
        onImportCurl(curl);
      } catch (e) {
        setErr(`Couldn't parse cURL command: ${(e as Error).message}`);
      }
      return;
    }
    if (!text.trim()) {
      setErr('Choose a file or paste the collection JSON first.');
      return;
    }
    setBusy(true);
    try {
      await onImport(text);
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const modes = [
    { id: 'collection', label: 'Postman collection' },
    { id: 'curl', label: 'Raw text / cURL' },
  ] as const;
  return (
    <Modal title="Import" onClose={onClose} wide>
      <div className="mb-3 flex gap-1 border-b border-pm-border" role="tablist" aria-label="Import type">
        {modes.map((m) => (
          <button
            key={m.id}
            role="tab"
            aria-selected={mode === m.id}
            data-testid={`import-mode-${m.id}`}
            onClick={() => {
              setMode(m.id);
              setErr('');
            }}
            className={`border-b-2 px-2.5 py-1.5 text-[13px] ${mode === m.id ? 'border-pm-orange text-white' : 'border-transparent text-pm-mute hover:text-white'}`}
          >
            {m.label}
          </button>
        ))}
      </div>
      {mode === 'collection' ? (
        <>
          <p className="mb-3 text-xs text-pm-mute">Supports Postman Collection v2.0 and v2.1 (.json).</p>
          <label htmlFor="import-file" className="mb-1 block text-xs text-pm-mute">Upload file</label>
          <input id="import-file" data-testid="import-file" type="file" accept=".json,application/json" onChange={(e) => onFile(e.target.files?.[0])} className="mb-3 block w-full text-xs file:mr-3 file:rounded file:border file:border-pm-border file:bg-pm-bg file:px-3 file:py-1 file:text-pm-text" />
          <label htmlFor="import-text" className="mb-1 block text-xs text-pm-mute">…or paste JSON</label>
          <textarea id="import-text" data-testid="import-text" className="pm-input h-48 w-full font-mono text-xs" value={text} onChange={(e) => setText(e.target.value)} spellCheck={false} />
        </>
      ) : (
        <>
          <p className="mb-3 text-xs text-pm-mute">Paste a cURL command (bash, Windows cmd or PowerShell, e.g. from DevTools “Copy as cURL”). It opens as a new, unsaved request.</p>
          <label htmlFor="import-curl" className="mb-1 block text-xs text-pm-mute">cURL command</label>
          <textarea id="import-curl" data-testid="import-curl-text" autoFocus className="pm-input h-48 w-full font-mono text-xs" value={curl} onChange={(e) => setCurl(e.target.value)} spellCheck={false} placeholder="curl https://api.example.com/users -H 'Accept: application/json'" />
        </>
      )}
      {err && (
        <p role="alert" data-testid="import-error" className="mt-2 rounded border border-[#F93E3E]/50 bg-[#F93E3E]/10 p-2 text-xs text-[#ff9b9b]">
          {err}
        </p>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        <button className={btnPrimary} onClick={submit} disabled={busy} data-testid="import-submit">
          {busy ? 'Importing…' : 'Import'}
        </button>
      </div>
    </Modal>
  );
}

export interface SaveResult {
  name: string;
  collectionId: string | null;
  newCollectionName: string;
  folderId: string | null;
}

export function SaveModal({ initialName, collections, onSave, onClose }: { initialName: string; collections: Doc[]; onSave: (r: SaveResult) => void; onClose: () => void }) {
  const [name, setName] = useState(initialName);
  const first = collections[0]?.info._postman_id ?? '__new__';
  const [col, setCol] = useState<string>(first);
  const [newName, setNewName] = useState('My Collection');
  const [folder, setFolder] = useState<string>('');
  const doc = collections.find((c) => c.info._postman_id === col);
  const folders = doc ? folderOptions(doc) : [];
  const valid = name.trim() && (col !== '__new__' || newName.trim());
  return (
    <Modal title="Save request" onClose={onClose}>
      <form
        className="space-y-3 text-[13px]"
        onSubmit={(e) => {
          e.preventDefault();
          if (valid) onSave({ name: name.trim(), collectionId: col === '__new__' ? null : col, newCollectionName: newName.trim(), folderId: folder || null });
        }}
      >
        <div>
          <label htmlFor="save-name" className="mb-1 block text-xs text-pm-mute">Request name</label>
          <input id="save-name" autoFocus className="pm-input w-full" value={name} onChange={(e) => setName(e.target.value)} onFocus={(e) => e.target.select()} />
        </div>
        <div>
          <label htmlFor="save-col" className="mb-1 block text-xs text-pm-mute">Save to collection</label>
          <select id="save-col" className="pm-input w-full" value={col} onChange={(e) => { setCol(e.target.value); setFolder(''); }}>
            {collections.map((c) => (
              <option key={c.info._postman_id} value={c.info._postman_id}>{c.info.name}</option>
            ))}
            <option value="__new__">＋ New collection…</option>
          </select>
        </div>
        {col === '__new__' ? (
          <div>
            <label htmlFor="save-newcol" className="mb-1 block text-xs text-pm-mute">New collection name</label>
            <input id="save-newcol" className="pm-input w-full" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </div>
        ) : (
          <div>
            <label htmlFor="save-folder" className="mb-1 block text-xs text-pm-mute">Folder</label>
            <select id="save-folder" className="pm-input w-full" value={folder} onChange={(e) => setFolder(e.target.value)}>
              {folders.map((f) => (
                <option key={f.id ?? 'root'} value={f.id ?? ''}>{f.id === null ? '(collection root)' : f.label}</option>
              ))}
            </select>
          </div>
        )}
        <div className="flex justify-end gap-2 pt-2">
          <button type="button" className={btnGhost} onClick={onClose}>Cancel</button>
          <button type="submit" className={btnPrimary} disabled={!valid} data-testid="save-confirm">Save</button>
        </div>
      </form>
    </Modal>
  );
}

export function VariablesModal({ collection, onSave, onClose }: { collection: Doc; onSave: (vars: Doc[]) => void; onClose: () => void }) {
  const [rows, setRows] = useState<KV[]>(() => [
    ...((collection.variable ?? []) as Doc[]).map((v) => mkKV(String(v.key ?? ''), v.value == null ? '' : String(v.value), !v.disabled)),
    mkKV('', ''),
  ]);
  return (
    <Modal title={`Variables: ${collection.info.name}`} onClose={onClose} wide>
      <p className="mb-3 text-xs text-pm-mute">
        Use <code className="font-mono">{'{{name}}'}</code> in the URL, headers, auth and body of any request in this collection.
      </p>
      <KvTable label="Variable" rows={rows} onChange={setRows} keyPlaceholder="Variable" valuePlaceholder="Current value" />
      <div className="mt-4 flex justify-end gap-2">
        <button className={btnGhost} onClick={onClose}>Cancel</button>
        <button
          className={btnPrimary}
          data-testid="vars-save"
          onClick={() => {
            const orig = (collection.variable ?? []) as Doc[];
            onSave(
              rows
                .filter((r) => r.key.trim() !== '')
                .map((r) => {
                  const o = orig.find((v) => v.key === r.key) ?? {};
                  const { disabled: _d, ...rest } = o;
                  return { ...rest, key: r.key.trim(), value: r.value, ...(r.enabled ? {} : { disabled: true }) };
                }),
            );
          }}
        >
          Save
        </button>
      </div>
    </Modal>
  );
}
