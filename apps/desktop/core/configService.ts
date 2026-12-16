import { randomUUID } from 'node:crypto';
import fs from 'fs/promises';
import path from 'path';
import { setTimeout as delay } from 'node:timers/promises';

export type DesktopRuntimeConfig = {
  dbMode: 'sqlite';
  databaseUrl: string;
  embyServerUrl?: string;
  embyApiKey?: string;
  themeMode?: DesktopThemeMode;
  inactiveStorage?: Record<string, Pick<DesktopRuntimeConfig, 'tierStoragePaths' | 'storageRootPath'>>;
  tierStoragePaths?: Record<string, string>;
  /** Legacy global default path kept so old desktop-config.json files continue to load. */
  storageRootPath?: string;
};

export type DesktopThemeMode = 'dark' | 'light';

export function getDesktopConfigPath(userDataPath: string) {
  return path.join(userDataPath, 'desktop-config.json');
}

export function getDesktopPreviousConfigPath(userDataPath: string) {
  return path.join(userDataPath, 'desktop-config.previous.json');
}

async function loadConfigFile(configPath: string): Promise<DesktopRuntimeConfig | null> {
  try {
    const raw = await fs.readFile(configPath, 'utf8');
    const parsed = JSON.parse(raw) as DesktopRuntimeConfig;
    if (!parsed?.databaseUrl || parsed.dbMode !== 'sqlite') {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

// Overlapping replacements can exhaust Windows rename retries or restore an older save.
const pendingChanges = new Map<string, Promise<void>>();

async function changeConfigFile(file: string, operation: () => Promise<void>) {
  const previous = pendingChanges.get(file) ?? Promise.resolve();
  const current = previous.then(operation, operation);
  pendingChanges.set(file, current);
  try {
    await current;
  } finally {
    if (pendingChanges.get(file) === current) pendingChanges.delete(file);
  }
}

async function writeConfigFile(configPath: string, config: DesktopRuntimeConfig) {
  const content = JSON.stringify(config, null, 2);
  await changeConfigFile(configPath, () => replaceConfigFile(configPath, content));
}

async function replaceConfigFile(configPath: string, content: string) {
  const tempPath = `${configPath}.${randomUUID()}.tmp`;
  await fs.mkdir(path.dirname(configPath), { recursive: true });
  try {
    await fs.writeFile(tempPath, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    for (let attempt = 0; ; attempt++) {
      try {
        await fs.rename(tempPath, configPath);
        break;
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code;
        if (process.platform !== 'win32' || attempt >= 3 || (code !== 'EPERM' && code !== 'EBUSY')) throw error;
        await delay(25 * 2 ** attempt);
      }
    }
  } catch (error) {
    await fs.rm(tempPath, { force: true }).catch(() => {});
    throw error;
  }
}

export async function loadDesktopRuntimeConfig(userDataPath: string): Promise<DesktopRuntimeConfig | null> {
  return loadConfigFile(getDesktopConfigPath(userDataPath));
}

export async function saveDesktopRuntimeConfig(userDataPath: string, config: DesktopRuntimeConfig) {
  const configPath = getDesktopConfigPath(userDataPath);
  await writeConfigFile(configPath, config);
  return configPath;
}

export async function loadDesktopPreviousRuntimeConfig(userDataPath: string) {
  return loadConfigFile(getDesktopPreviousConfigPath(userDataPath));
}

export async function saveDesktopPreviousRuntimeConfig(userDataPath: string, config: DesktopRuntimeConfig) {
  await writeConfigFile(getDesktopPreviousConfigPath(userDataPath), config);
}

export async function clearDesktopPreviousRuntimeConfig(userDataPath: string) {
  const file = getDesktopPreviousConfigPath(userDataPath);
  await changeConfigFile(file, () => fs.rm(file, { force: true }));
}

export async function clearDesktopRuntimeConfig(userDataPath: string) {
  const file = getDesktopConfigPath(userDataPath);
  await changeConfigFile(file, () => fs.rm(file, { force: true }));
}

export function applyDesktopRuntimeEnv(config: DesktopRuntimeConfig) {
  process.env.DATABASE_URL = config.databaseUrl;
  if (config.embyServerUrl) {
    process.env.EMBY_SERVER_URL = config.embyServerUrl;
  } else {
    delete process.env.EMBY_SERVER_URL;
  }
  if (config.embyApiKey) {
    process.env.EMBY_API_KEY = config.embyApiKey;
  } else {
    delete process.env.EMBY_API_KEY;
  }
}
