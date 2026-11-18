import { LocalFileStorageProvider } from './localProvider.js';
import type { StorageProvider } from './types.js';

export interface StorageConfig {
  provider: string;
  dataDir: string;
  maxDocBytes: number;
}

/** Registry of backends. Add `s3: (c) => new S3StorageProvider(c)` here to support another one. */
const PROVIDERS: Record<string, (c: StorageConfig) => StorageProvider> = {
  local: (c) => new LocalFileStorageProvider({ dataDir: c.dataDir, maxDocBytes: c.maxDocBytes }),
};

export const SUPPORTED_PROVIDERS = Object.keys(PROVIDERS);

export function createStorageProvider(c: StorageConfig): StorageProvider {
  const make = PROVIDERS[c.provider];
  if (!make) throw new Error(`Unknown STORAGE_PROVIDER "${c.provider}". Supported: ${SUPPORTED_PROVIDERS.join(', ')}.`);
  return make(c);
}

export * from './types.js';
export { LocalFileStorageProvider } from './localProvider.js';
