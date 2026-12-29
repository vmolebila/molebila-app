import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { asTextStore, type TextStore } from '../../storage/textStore.js';

export interface ConnectionSecrets {
  password?: string;
  sshPassword?: string;
  sshPrivateKey?: string;
  sshPassphrase?: string;
}

interface EncryptedBlob {
  v: 1;
  iv: string;
  tag: string;
  data: string;
}

/**
 * Local encrypted credential vault using AES-256-GCM. The master key is kept next to the data (a 0600 file or a database row).
 * Secrets are never returned to the browser or written to logs.
 */
export class CredentialVault {
  private key: Buffer;
  private readonly store: TextStore;
  constructor(dir: string | TextStore) {
    this.store = asTextStore(dir);
    this.key = this.loadOrCreateMasterKey();
  }
  private loadOrCreateMasterKey(): Buffer {
    const envSecret = process.env.LITEDBA_MASTER_KEY || process.env.MOLEBILA_MASTER_KEY;
    if (envSecret) {
      return createHash('sha256').update(envSecret, 'utf8').digest();
    }
    const saved = this.store.getSync('.master.key');
    if (saved !== undefined) return Buffer.from(saved.trim(), 'hex');
    const generated = randomBytes(32);
    this.store.putSync('.master.key', generated.toString('hex'));
    return generated;
  }
  encrypt(secrets: ConnectionSecrets): string {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', this.key, iv);
    const plain = JSON.stringify(secrets);
    const enc = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
    const blob: EncryptedBlob = {
      v: 1,
      iv: iv.toString('base64'),
      tag: cipher.getAuthTag().toString('base64'),
      data: enc.toString('base64'),
    };
    return JSON.stringify(blob);
  }

  decrypt(payload: string | null | undefined): ConnectionSecrets {
    if (!payload) return {};
    try {
      const parsed = JSON.parse(payload) as EncryptedBlob;
      if (parsed?.v !== 1) return {};
      const decipher = createDecipheriv('aes-256-gcm', this.key, Buffer.from(parsed.iv, 'base64'));
      decipher.setAuthTag(Buffer.from(parsed.tag, 'base64'));
      const plain = Buffer.concat([
        decipher.update(Buffer.from(parsed.data, 'base64')),
        decipher.final(),
      ]).toString('utf8');
      return JSON.parse(plain) as ConnectionSecrets;
    } catch {
      return {};
    }
  }
}

/** Redact known secrets and password-like URL components from error messages. */
export function redactSecrets(message: string, secrets?: ConnectionSecrets): string {
  let out = message || 'Unknown error';
  out = out.replace(/(:\/\/[^:\s/]+:)([^@\s]+)(@)/g, '$1***$3');
  out = out.replace(/(password\s*=\s*)([^\s;]+)/gi, '$1***');
  if (secrets) {
    for (const val of [secrets.password, secrets.sshPassword, secrets.sshPrivateKey, secrets.sshPassphrase]) {
      if (val && val.length >= 2) {
        out = out.split(val).join('***');
      }
    }
  }
  return out;
}
