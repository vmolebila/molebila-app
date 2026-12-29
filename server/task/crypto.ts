import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { asTextStore, type TextStore } from '../storage/textStore.js';

export interface EncryptedPayload {
  __enc: 1;
  iv: string;
  tag: string;
  data: string;
}

export const isEncrypted = (v: unknown): v is EncryptedPayload =>
  Boolean(v && typeof v === 'object' && (v as EncryptedPayload).__enc === 1 && typeof (v as EncryptedPayload).data === 'string');

/** AES-256-GCM. A new random IV for every value. */
export function encryptString(plain: string, key: Buffer): EncryptedPayload {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  return { __enc: 1, iv: iv.toString('base64'), tag: cipher.getAuthTag().toString('base64'), data: data.toString('base64') };
}

export function decryptString(p: EncryptedPayload, key: Buffer): string {
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(p.iv, 'base64'));
  d.setAuthTag(Buffer.from(p.tag, 'base64'));
  return Buffer.concat([d.update(Buffer.from(p.data, 'base64')), d.final()]).toString('utf8');
}

/**
 * The key for Task tokens: `TASK_MASTER_KEY` (any text, hashed) when set, otherwise a random key
 * kept next to the data (`.master.key` in the Task store: a file with mode 0600, or a database row), created on first use.
 * The key file sits next to the data, so it protects against casual reading (a copied data file,
 * a screen share), not against someone who can read the whole folder. Use `TASK_MASTER_KEY` to keep the key apart.
 */
export class KeyProvider {
  private key: Promise<Buffer> | null = null;
  private store: TextStore;
  constructor(dir: string | TextStore) {
    this.store = asTextStore(dir);
  }
  get(): Promise<Buffer> {
    if (this.key) return this.key;
    this.key = (async () => {
      const env = process.env.TASK_MASTER_KEY;
      if (env && env.trim()) return createHash('sha256').update(env.trim()).digest();
      try {
        const hex = ((await this.store.get('.master.key')) ?? '').trim();
        if (/^[0-9a-f]{64}$/i.test(hex)) return Buffer.from(hex, 'hex');
      } catch {
        /* create below */
      }
      const k = randomBytes(32);
      await this.store.put('.master.key', k.toString('hex'));
      return k;
    })();
    this.key.catch(() => {
      this.key = null;
    });
    return this.key;
  }
}
