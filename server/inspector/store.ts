import { HttpError } from '../fsutil.js';
import { toJsonText } from '../storage/atomic.js';
import { asTextStore, type TextStore } from '../storage/textStore.js';
import { KeyedMutex } from '../storage/lock.js';
import { KeyProvider, decryptString, encryptString, isEncrypted, type EncryptedPayload } from '../task/crypto.js';
import { DEFAULT_CLUSTER, MAX_CLUSTERS, validateCluster, type ClusterConfig, type ClusterInput, type PublicCluster } from '../../shared/inspector.js';

interface StoredCluster extends ClusterConfig {
  password?: EncryptedPayload;
}
interface Doc {
  schemaVersion: 1;
  clusters: StoredCluster[];
}

/** Cluster connections in the `clusters.json` document of the Inspector store. Passwords are AES-256-GCM encrypted (same key scheme as Task tokens). */
export class InspectorStore {
  private store: TextStore;
  private keys: KeyProvider;
  private lock = new KeyedMutex();
  constructor(dir: string | TextStore) {
    this.store = asTextStore(dir);
    this.keys = new KeyProvider(this.store);
  }

  private async read(): Promise<Doc> {
    try {
      const text = await this.store.get('clusters.json');
      if (text === undefined) return { schemaVersion: 1, clusters: [] };
      const doc = JSON.parse(text) as Doc;
      return { schemaVersion: 1, // Defaults fill fields added after the file was written.
      clusters: Array.isArray(doc.clusters) ? doc.clusters.map((c) => ({ ...DEFAULT_CLUSTER, ...c })) : [] };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, clusters: [] };
      throw new HttpError(500, 'Inspector config is unreadable.');
    }
  }

  async list(): Promise<PublicCluster[]> {
    const { clusters } = await this.read();
    return clusters.map(({ password, ...c }) => ({ ...c, hasPassword: Boolean(password) }));
  }

  /** Cluster plus the decrypted password, for one outgoing request. Never sent to the browser. */
  async connection(id: string): Promise<{ cluster: ClusterConfig; password: string }> {
    const { clusters } = await this.read();
    const found = clusters.find((c) => c.id === id);
    if (!found) throw new HttpError(404, 'Cluster not found.');
    const { password, ...cluster } = found;
    let plain = '';
    if (password && isEncrypted(password)) {
      try {
        plain = decryptString(password, await this.keys.get());
      } catch {
        throw new HttpError(409, 'Stored password cannot be decrypted (key changed). Enter the password again in cluster settings.');
      }
    }
    return { cluster, password: plain };
  }

  /** Replaces the whole cluster list. A missing `password` keeps the one already stored for that id. */
  async save(inputs: unknown): Promise<PublicCluster[]> {
    if (!Array.isArray(inputs) || inputs.length > MAX_CLUSTERS) throw new HttpError(400, `Give a list of at most ${MAX_CLUSTERS} clusters.`);
    return this.lock.run('clusters', async () => {
      const current = await this.read();
      const key = await this.keys.get();
      const seen = new Set<string>();
      const next: StoredCluster[] = [];
      for (const raw of inputs as ClusterInput[]) {
        const v = validateCluster(raw ?? {});
        if (!v.ok) throw new HttpError(400, v.error);
        if (seen.has(v.cluster.id)) throw new HttpError(400, `Duplicate cluster id "${v.cluster.id}".`);
        seen.add(v.cluster.id);
        const old = current.clusters.find((c) => c.id === v.cluster.id);
        let password = old?.password;
        if (raw.password === null) password = undefined;
        else if (typeof raw.password === 'string' && raw.password !== '') {
          if (raw.password.length > 2048 || /[\u0000-\u001f]/.test(raw.password)) throw new HttpError(400, `"${v.cluster.name}": invalid password.`);
          password = encryptString(raw.password, key);
        }
        next.push({ ...v.cluster, ...(password ? { password } : {}) });
      }
      await this.store.put('clusters.json', toJsonText({ schemaVersion: 1, clusters: next } satisfies Doc));
      return next.map(({ password, ...c }) => ({ ...c, hasPassword: Boolean(password) }));
    });
  }
}
