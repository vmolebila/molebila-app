import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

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
 * Local encrypted credential vault using AES-256-GCM and a 0600 master key file.
 * Secrets are never returned to the browser or written to logs.
 */
export class CredentialVault {
  private key: Buffer;

  constructor(private readonly dir: string) {
    mkdirSync(dir, { recursive: true });
    this.key = this.loadOrCreateMasterKey();
  }

  private loadOrCreateMasterKey(): Buffer {
    const keyPath = path.join(this.dir, '.master.key');
    const envSecret = process.env.LITEDBA_MASTER_KEY || process.env.MOLEBILA_MASTER_KEY;
    if (envSecret) {
      return createHash('sha256').update(envSecret, 'utf8').digest();
    }
    if (existsSync(keyPath)) {
      const raw = readFileSync(keyPath, 'utf8').trim();
      return Buffer.from(raw, 'hex');
    }
    const generated = randomBytes(32);
    writeFileSync(keyPath, generated.toString('hex'), { mode: 0o600 });
    try {
      chmodSync(keyPath, 0o600);
    } catch {
      // Ignore chmod errors on platforms that do not support POSIX modes.
    }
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
