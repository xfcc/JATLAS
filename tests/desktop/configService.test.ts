import { scopeDatabaseStorage } from '../../apps/desktop/shared/databaseStorage';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import type { DesktopRuntimeConfig } from '../../apps/desktop/core/configService';
import {
  clearDesktopPreviousRuntimeConfig,
  loadDesktopPreviousRuntimeConfig,
  loadDesktopRuntimeConfig,
  saveDesktopPreviousRuntimeConfig,
  saveDesktopRuntimeConfig,
} from '../../apps/desktop/core/configService';

describe('desktop runtime config', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-desktop-config-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('persists storage paths per category id', async () => {
    const config: DesktopRuntimeConfig = {
      dbMode: 'sqlite',
      databaseUrl: 'file:/tmp/jatlas.db',
      tierStoragePaths: {
        '1': '/Volumes/JAV_output/S',
        '2': '/Volumes/JAV_output/A',
      },
    };

    await saveDesktopRuntimeConfig(tempDir, config);

    await expect(loadDesktopRuntimeConfig(tempDir)).resolves.toEqual(config);
  });

  it('persists the selected terminal theme mode', async () => {
    const config: DesktopRuntimeConfig = {
      dbMode: 'sqlite',
      databaseUrl: 'file:/tmp/jatlas.db',
      themeMode: 'light',
    };

    await saveDesktopRuntimeConfig(tempDir, config);

    await expect(loadDesktopRuntimeConfig(tempDir)).resolves.toEqual(config);
    if (process.platform !== 'win32') {
      const mode = (await fs.stat(path.join(tempDir, 'desktop-config.json'))).mode & 0o777;
      expect(mode).toBe(0o600);
    }
  });

  it('keeps and clears the previous config during a pending database switch', async () => {
    const config: DesktopRuntimeConfig = {
      dbMode: 'sqlite',
      databaseUrl: 'file:/tmp/original.db',
    };

    await saveDesktopPreviousRuntimeConfig(tempDir, config);
    await expect(loadDesktopPreviousRuntimeConfig(tempDir)).resolves.toEqual(config);

    await clearDesktopPreviousRuntimeConfig(tempDir);
    await expect(loadDesktopPreviousRuntimeConfig(tempDir)).resolves.toBeNull();
  });

  it('keeps concurrent writes atomic without sharing a temporary file', async () => {
    const configs: DesktopRuntimeConfig[] = Array.from({ length: 12 }, (_, index) => ({
      dbMode: 'sqlite',
      databaseUrl: 'file:/tmp/jatlas.db',
      embyApiKey: String(index).repeat(1000),
    }));

    await Promise.all(configs.map((config) => saveDesktopRuntimeConfig(tempDir, config)));

    await expect(loadDesktopRuntimeConfig(tempDir)).resolves.toEqual(configs[configs.length - 1]);
    await expect(fs.readdir(tempDir)).resolves.toEqual(['desktop-config.json']);
  });

  it('continues queued saves after a failed replacement', async () => {
    const rename = jest.spyOn(fs, 'rename').mockRejectedValueOnce(new Error('Cannot replace'));
    const config = { dbMode: 'sqlite' as const, databaseUrl: 'file:/tmp/recovered.db' };
    try {
      const failed = saveDesktopRuntimeConfig(tempDir, { ...config, themeMode: 'dark' });
      const next = saveDesktopRuntimeConfig(tempDir, config);
      await expect(failed).rejects.toThrow('Cannot replace');
      await next;
      await expect(loadDesktopRuntimeConfig(tempDir)).resolves.toEqual(config);
      await expect(fs.readdir(tempDir)).resolves.toEqual(['desktop-config.json']);
    } finally {
      rename.mockRestore();
    }
  });

  it('retries an atomic config replacement temporarily blocked on Windows', async () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
    const rename = jest.spyOn(fs, 'rename').mockRejectedValueOnce(Object.assign(new Error('File in use'), { code: 'EPERM' }));
    Object.defineProperty(process, 'platform', { value: 'win32' });
    const config: DesktopRuntimeConfig = { dbMode: 'sqlite', databaseUrl: 'file:/tmp/jatlas.db' };

    try {
      await saveDesktopRuntimeConfig(tempDir, config);
      expect(rename).toHaveBeenCalledTimes(2);
      await expect(loadDesktopRuntimeConfig(tempDir)).resolves.toEqual(config);
      await expect(fs.readdir(tempDir)).resolves.toEqual(['desktop-config.json']);
    } finally {
      Object.defineProperty(process, 'platform', platform);
      rename.mockRestore();
    }
  });
});

it('isolates legacy and tier paths across database switches and same-database saves', () => {
  const a = { dbMode: 'sqlite' as const, databaseUrl: 'file:a', storageRootPath: '/old', tierStoragePaths: { 1: '/a' } };
  const b = scopeDatabaseStorage(a, { ...a, databaseUrl: 'file:b' });
  expect(b.storageRootPath).toBeUndefined();
  expect(b.tierStoragePaths).toBeUndefined();
  const saved = scopeDatabaseStorage(b, { dbMode: 'sqlite', databaseUrl: 'file:b', tierStoragePaths: { 1: '/b' } });
  const back = scopeDatabaseStorage(JSON.parse(JSON.stringify(saved)), { ...saved, databaseUrl: 'file:a' });
  expect(back).toMatchObject(a);
  expect(scopeDatabaseStorage(back, b).tierStoragePaths).toEqual({ 1: '/b' });
});
