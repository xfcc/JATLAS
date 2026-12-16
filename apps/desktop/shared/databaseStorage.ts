import type { DesktopRuntimeConfig } from '../core/configService';

type Storage = Pick<DesktopRuntimeConfig, 'tierStoragePaths' | 'storageRootPath'>;

// Only inactive databases live in the map. The active fields remain compatible with older configs.
export function scopeDatabaseStorage(current: DesktopRuntimeConfig | null, next: DesktopRuntimeConfig): DesktopRuntimeConfig {
  const config = { ...next };
  delete config.inactiveStorage;
  if (!current) return config;
  if (current.databaseUrl === next.databaseUrl) {
    return current.inactiveStorage ? { ...config, inactiveStorage: current.inactiveStorage } : config;
  }
  const inactiveStorage: Record<string, Storage> = { ...current.inactiveStorage };
  const restored = inactiveStorage[next.databaseUrl];
  delete inactiveStorage[next.databaseUrl];
  const { tierStoragePaths, storageRootPath } = current;
  if (storageRootPath || Object.keys(tierStoragePaths ?? {}).length) {
    inactiveStorage[current.databaseUrl] = { tierStoragePaths, storageRootPath };
  }
  return {
    ...config,
    tierStoragePaths: restored?.tierStoragePaths,
    storageRootPath: restored?.storageRootPath,
    inactiveStorage,
  };
}
