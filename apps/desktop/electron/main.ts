import { scopeDatabaseStorage } from '../shared/databaseStorage';
import { app, BrowserWindow, dialog, ipcMain, net } from 'electron';
import fs from 'fs';
import path from 'path';
import { IPC_CHANNELS, type IpcInvokeMap } from '../shared/ipc';
import {
  applyDesktopRuntimeEnv,
  clearDesktopPreviousRuntimeConfig,
  clearDesktopRuntimeConfig,
  getDesktopConfigPath,
  loadDesktopPreviousRuntimeConfig,
  loadDesktopRuntimeConfig,
  saveDesktopPreviousRuntimeConfig,
  saveDesktopRuntimeConfig,
  type DesktopRuntimeConfig,
} from '../core/configService';
import { initializeDatabaseForDesktop, type DesktopBootstrapState } from '../core/bootstrapService';
import { copyAvatarToUserData, downloadAvatarToUserData } from '../core/avatarService';
import {
  backupDatabaseBeforeMigration,
  getDatabaseMigrationStatus,
  type DatabaseMigrationStatus,
} from '../core/migrationService';
import {
  createDesktopActress,
  createDesktopTier,
  deleteDesktopActress,
  deleteDesktopTier,
  getDesktopActressPage,
  getDesktopActressIds,
  getDesktopAssetLogChart,
  getDesktopDashboardStats,
  getDesktopTiers,
  scanDesktopTierStorage,
  updateDesktopActress,
  updateDesktopTier,
} from '../core/desktopDataService';
import { startDesktopStorageImportTask } from '../core/desktopTaskImportService';
import {
  desktopTasks,
  getDesktopTaskState,
  isDesktopTaskTerminal,
  requestCancelDesktopTask,
} from '../core/desktopTaskStore';
import { resetDesktopPrismaClient } from '../core/prismaClient';
import { fetchMinnanoActressProfile } from '../core/minnanoProfileService';
import {
  startDesktopSyncEmbyIdsTask,
  startDesktopSyncMovieCountsTask,
  startDesktopTierVideoCountSyncTask,
} from '../core/desktopTaskSyncService';

let isDesktopReady = false;
let changingDatabase = false;
let activeDatabaseOperations = 0;
let savingRuntimeConfig = false;
let savingEmbyConnection = false;

function hasActiveTasks() {
  for (const task of desktopTasks.values()) {
    if (!isDesktopTaskTerminal(task)) return true;
  }
  return false;
}

async function withDatabaseTransition<T>(operation: () => Promise<T>) {
  if (changingDatabase) throw new Error('数据库切换或初始化正在进行。');
  if (hasActiveTasks()) throw new Error('请等待后台任务结束后再切换数据库。');
  if (activeDatabaseOperations > 0) throw new Error('请等待当前数据库操作结束后重试。');
  changingDatabase = true;
  try {
    return await operation();
  } finally {
    changingDatabase = false;
  }
}

function ensureEmbyConnectionStable() {
  if (savingEmbyConnection) throw new Error('Emby 连接正在保存，请稍后重试。');
}

function handleDatabaseOperation<K extends keyof IpcInvokeMap>(
  channel: K,
  operation: (...args: IpcInvokeMap[K]['args']) => Promise<IpcInvokeMap[K]['result']>,
) {
  ipcMain.handle(channel, async (_event, ...args: IpcInvokeMap[K]['args']) => {
    ensureDesktopReady();
    activeDatabaseOperations++;
    try {
      return await operation(...args);
    } finally {
      activeDatabaseOperations--;
    }
  });
}

function databaseUrlFromFilePath(filePath: string) {
  const databasePath = process.platform === 'win32' ? filePath.replace(/\\/g, '/') : filePath;
  return `file:${databasePath}`;
}

function getDefaultDatabaseFile(userDataPath: string) {
  const filePath = path.join(userDataPath, 'jatlas-desktop.db');
  return {
    filePath,
    databaseUrl: databaseUrlFromFilePath(filePath),
  };
}

function ensureDesktopReady() {
  if (changingDatabase) throw new Error('数据库切换或初始化正在进行。');
  if (!isDesktopReady) {
    throw new Error('请先完成数据库选择与初始化。');
  }
}

function migrationRequiredState(
  configPath: string,
  migration: DatabaseMigrationStatus & { backupPath?: string },
  message = '检测到旧版本数据库，需要先升级数据库。',
): DesktopBootstrapState {
  return {
    configured: true,
    initialized: false,
    configPath,
    message,
    migration,
  };
}

async function prepareConfiguredDatabase(config: DesktopRuntimeConfig, configPath: string, message: string, allowCreate = false) {
  const migration = await getDatabaseMigrationStatus(config, allowCreate);
  if (migration.required) {
    return migrationRequiredState(configPath, migration);
  }

  await initializeDatabaseForDesktop(config);
  return {
    configured: true,
    initialized: true,
    configPath,
    message,
  } satisfies DesktopBootstrapState;
}

function usePreparedDatabase(config: DesktopRuntimeConfig, initialized: boolean) {
  if (initialized) applyDesktopRuntimeEnv(config);
  isDesktopReady = initialized;
}

async function discardPreviousConfig(userDataPath: string) {
  try {
    await clearDesktopPreviousRuntimeConfig(userDataPath);
  } catch {
    console.warn('无法清理上一次数据库切换的临时配置。');
  }
}

function createMainWindow() {
  const preloadPath = path.join(__dirname, 'preload.js');
  const appIconPath = path.resolve(__dirname, '../../../icon.png');
  const mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    minWidth: 960,
    minHeight: 640,
    icon: appIconPath,
    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  const devUrl = process.env.DESKTOP_RENDERER_URL;
  if (!app.isPackaged && devUrl) {
    void mainWindow.loadURL(devUrl);
  } else {
    const indexPath = path.resolve(__dirname, '../../dist/renderer/index.html');
    void mainWindow.loadFile(indexPath);
  }

  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event) => event.preventDefault());
}

function registerIpcHandlers() {
  let bootstrapRequest: Promise<DesktopBootstrapState> | undefined;
  ipcMain.handle(IPC_CHANNELS.GET_BOOTSTRAP_STATE, async (): Promise<DesktopBootstrapState> => {
    const userDataPath = app.getPath('userData');
    const configPath = getDesktopConfigPath(userDataPath);
    if (changingDatabase && !bootstrapRequest) throw new Error('数据库切换或初始化正在进行。');
    if (isDesktopReady) {
      return { configured: true, initialized: true, configPath, message: 'Desktop config loaded.' };
    }
    bootstrapRequest ??= withDatabaseTransition(() => loadBootstrapState(userDataPath, configPath))
      .finally(() => { bootstrapRequest = undefined; });
    return bootstrapRequest;
  });

  async function loadBootstrapState(userDataPath: string, configPath: string): Promise<DesktopBootstrapState> {
    const config = await loadDesktopRuntimeConfig(userDataPath);
    if (!config) {
      return {
        configured: false,
        initialized: false,
        configPath,
        message: 'Desktop config not found. Please complete initial setup.',
      };
    }

    try {
      const state = await prepareConfiguredDatabase(config, configPath, 'Desktop config loaded.');
      usePreparedDatabase(config, state.initialized);
      return state;
    } catch (e) {
      isDesktopReady = false;
      return {
        configured: true,
        initialized: false,
        configPath,
        message: e instanceof Error ? e.message : '数据库初始化失败。',
      };
    }
  }

  ipcMain.handle(IPC_CHANNELS.GET_DEFAULT_DATABASE_FILE, async () => getDefaultDatabaseFile(app.getPath('userData')));

  ipcMain.handle(
    IPC_CHANNELS.SAVE_CONFIG_AND_INIT,
    async (_event, incoming: DesktopRuntimeConfig) => withDatabaseTransition(async (): Promise<DesktopBootstrapState> => {
      const userDataPath = app.getPath('userData');
      const configPath = getDesktopConfigPath(userDataPath);
      const previousConfig = await loadDesktopRuntimeConfig(userDataPath);
      const config = scopeDatabaseStorage(previousConfig, incoming);
      const isDatabaseSwitch = Boolean(previousConfig && previousConfig.databaseUrl !== config.databaseUrl);
      try {
        const createDefault = config.databaseUrl === getDefaultDatabaseFile(userDataPath).databaseUrl && !isDesktopReady;
        const state = await prepareConfiguredDatabase(config, configPath, '配置已保存，数据库已初始化。', createDefault);
        await resetDesktopPrismaClient();
        if (state.migration?.required && isDatabaseSwitch && previousConfig) {
          await saveDesktopPreviousRuntimeConfig(userDataPath, previousConfig);
        }
        await saveDesktopRuntimeConfig(userDataPath, config);
        usePreparedDatabase(config, state.initialized);
        if (!state.migration?.required) {
          await discardPreviousConfig(userDataPath);
        }
        return state;
      } catch (e) {
        if (isDesktopReady) {
          throw new Error(`数据库配置保存失败，仍使用原数据库：${e instanceof Error ? e.message : '初始化失败'}`);
        }
        return {
          configured: Boolean(previousConfig),
          initialized: false,
          configPath,
          message: e instanceof Error ? e.message : '数据库初始化失败。',
        };
      }
    }),
  );

  ipcMain.handle(IPC_CHANNELS.CONFIRM_DATABASE_MIGRATION, () => withDatabaseTransition(async (): Promise<DesktopBootstrapState> => {
    const userDataPath = app.getPath('userData');
    const configPath = getDesktopConfigPath(userDataPath);
    const config = await loadDesktopRuntimeConfig(userDataPath);
    if (!config) {
      return {
        configured: false,
        initialized: false,
        configPath,
        message: 'Desktop config not found. Please complete initial setup.',
      };
    }

    let backupPath = '';
    let migration: DatabaseMigrationStatus | null = null;
    try {
      migration = await getDatabaseMigrationStatus(config);
      if (migration.required) {
        backupPath = await backupDatabaseBeforeMigration(config);
      }
      await initializeDatabaseForDesktop(config);
      await resetDesktopPrismaClient();
      usePreparedDatabase(config, true);
      await discardPreviousConfig(userDataPath);
      return {
        configured: true,
        initialized: true,
        configPath,
        message: backupPath ? `数据库已升级，备份已保存到：${backupPath}` : '数据库已是当前版本。',
        migration: migration ? { ...migration, required: false, currentVersion: migration.targetVersion, backupPath } : undefined,
      };
    } catch (e) {
      isDesktopReady = false;
      return {
        configured: true,
        initialized: false,
        configPath,
        message: e instanceof Error ? e.message : '数据库升级失败。',
        migration: migration ? { ...migration, backupPath } : undefined,
      };
    }
  }));

  ipcMain.handle(IPC_CHANNELS.CANCEL_DATABASE_MIGRATION, () => withDatabaseTransition(async (): Promise<DesktopBootstrapState> => {
    const userDataPath = app.getPath('userData');
    const configPath = getDesktopConfigPath(userDataPath);
    if (isDesktopReady) throw new Error('当前没有待取消的数据库升级。');
    const previousConfig = await loadDesktopPreviousRuntimeConfig(userDataPath);
    if (!previousConfig) {
      await clearDesktopRuntimeConfig(userDataPath);
      await resetDesktopPrismaClient();
      isDesktopReady = false;
      return {
        configured: false,
        initialized: false,
        configPath,
        message: '已取消数据库升级，请重新选择数据库文件。',
      };
    }

    const state = await prepareConfiguredDatabase(previousConfig, configPath, '已取消切换并恢复原数据库。');
    await resetDesktopPrismaClient();
    await saveDesktopRuntimeConfig(userDataPath, previousConfig);
    usePreparedDatabase(previousConfig, state.initialized);
    await discardPreviousConfig(userDataPath);
    return state;
  }));

  handleDatabaseOperation(IPC_CHANNELS.GET_RUNTIME_CONFIG, async () => {
    return loadDesktopRuntimeConfig(app.getPath('userData'));
  });

  handleDatabaseOperation(IPC_CHANNELS.SAVE_RUNTIME_CONFIG, async (config) => {
    if (savingRuntimeConfig) throw new Error('系统配置正在保存，请稍后重试。');
    savingRuntimeConfig = true;
    try {
      const userDataPath = app.getPath('userData');
      const currentConfig = await loadDesktopRuntimeConfig(userDataPath);
      if (!currentConfig || currentConfig.databaseUrl !== config.databaseUrl) {
        throw new Error('数据库文件切换必须经过初始化与版本检查。');
      }
      const changesEmbyConnection = config.embyServerUrl !== currentConfig.embyServerUrl ||
        config.embyApiKey !== currentConfig.embyApiKey;
      if (changesEmbyConnection && hasActiveTasks()) {
        throw new Error('请等待后台任务结束后再修改 Emby 连接。');
      }
      config = scopeDatabaseStorage(currentConfig, config);
      savingEmbyConnection = changesEmbyConnection;
      await saveDesktopRuntimeConfig(userDataPath, config);
      applyDesktopRuntimeEnv(config);
      return config;
    } finally {
      savingEmbyConnection = false;
      savingRuntimeConfig = false;
    }
  });

  handleDatabaseOperation(IPC_CHANNELS.LIST_TIERS, async () => {
    return getDesktopTiers();
  });

  handleDatabaseOperation(IPC_CHANNELS.LIST_ACTRESS_PAGE, getDesktopActressPage);

  handleDatabaseOperation(IPC_CHANNELS.CREATE_ACTRESS, async (input) => {
    return createDesktopActress(input);
  });

  handleDatabaseOperation(IPC_CHANNELS.UPDATE_ACTRESS, async (id, input, baseline) => {
    return updateDesktopActress(id, input, baseline);
  });

  handleDatabaseOperation(IPC_CHANNELS.DELETE_ACTRESS, async (id: number) => {
    await deleteDesktopActress(id);
    return { success: true as const };
  });

  ipcMain.handle(IPC_CHANNELS.FETCH_MINNANO_PROFILE, async (_event, name: string, sourceUrl?: string) => {
    ensureDesktopReady();
    const profile = await fetchMinnanoActressProfile(name, sourceUrl, net.fetch);
    if (!profile.avatarUrl) {
      return profile;
    }
    try {
      const avatarPath = await downloadAvatarToUserData(app.getPath('userData'), profile.avatarUrl, profile.matchedName || name, net.fetch);
      return { ...profile, avatarPath };
    } catch {
      return profile;
    }
  });

  ipcMain.handle(IPC_CHANNELS.SELECT_AVATAR_FILE, async (_event, actressName: string) => {
    ensureDesktopReady();
    const result = await dialog.showOpenDialog({
      title: '选择演员头像图片',
      properties: ['openFile'],
      filters: [
        { name: 'Image files', extensions: ['jpg', 'jpeg', 'png', 'webp'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return { canceled: true as const };
    }
    const avatarPath = await copyAvatarToUserData(app.getPath('userData'), filePath, actressName || 'actress');
    return { canceled: false as const, avatarPath };
  });

  handleDatabaseOperation(IPC_CHANNELS.CREATE_TIER, async (input) => {
    return createDesktopTier(input);
  });

  handleDatabaseOperation(IPC_CHANNELS.UPDATE_TIER, async (id: number, input) => {
    return updateDesktopTier(id, input);
  });

  handleDatabaseOperation(IPC_CHANNELS.DELETE_TIER, async (id: number) => {
    await deleteDesktopTier(id);
    return { success: true as const };
  });

  handleDatabaseOperation(IPC_CHANNELS.GET_DASHBOARD, async () => {
    return getDesktopDashboardStats();
  });

  handleDatabaseOperation(IPC_CHANNELS.GET_ASSET_LOG_CHART, async () => {
    return getDesktopAssetLogChart();
  });

  handleDatabaseOperation(IPC_CHANNELS.START_SYNC_EMBY_IDS, async (source) => {
    const ids = Array.isArray(source) ? source : await getDesktopActressIds(source);
    if (!ids.length) return null;
    ensureEmbyConnectionStable();
    return startDesktopSyncEmbyIdsTask(ids);
  });

  handleDatabaseOperation(IPC_CHANNELS.START_SYNC_MOVIE_COUNTS, async (source) => {
    const ids = Array.isArray(source) ? source : await getDesktopActressIds(source);
    if (!ids.length) return null;
    ensureEmbyConnectionStable();
    return startDesktopSyncMovieCountsTask(ids);
  });

  handleDatabaseOperation(IPC_CHANNELS.START_TIER_VIDEO_SYNC, async (tierId: number) => {
    ensureEmbyConnectionStable();
    return startDesktopTierVideoCountSyncTask(tierId);
  });

  handleDatabaseOperation(IPC_CHANNELS.START_STORAGE_IMPORT, async (tierId: number, folderNames: string[]) => {
    return startDesktopStorageImportTask(tierId, folderNames);
  });

  ipcMain.handle(IPC_CHANNELS.GET_SYNC_TASK, async (_event, taskId: string, afterEventCount?: number) => {
    ensureDesktopReady();
    return getDesktopTaskState(taskId, afterEventCount);
  });

  ipcMain.handle(IPC_CHANNELS.CANCEL_SYNC_TASK, async (_event, taskId: string) => {
    ensureDesktopReady();
    requestCancelDesktopTask(taskId);
    return { ok: true as const };
  });

  handleDatabaseOperation(IPC_CHANNELS.SCAN_STORAGE, async (tierId: number, rawPath: string) => {
    return scanDesktopTierStorage(tierId, rawPath);
  });

  ipcMain.handle(IPC_CHANNELS.SELECT_DATABASE_FILE, async () => {
    const result = await dialog.showOpenDialog({
      title: '选择 JATLAS 数据库文件',
      properties: ['openFile'],
      filters: [
        { name: 'SQLite database', extensions: ['db', 'sqlite', 'sqlite3'] },
        { name: 'All files', extensions: ['*'] },
      ],
    });
    const filePath = result.filePaths[0];
    if (result.canceled || !filePath) {
      return { canceled: true as const };
    }
    return {
      canceled: false as const,
      filePath,
      databaseUrl: databaseUrlFromFilePath(filePath),
    };
  });

  ipcMain.handle(IPC_CHANNELS.SELECT_STORAGE_FOLDER, async () => {
    ensureDesktopReady();
    const result = await dialog.showOpenDialog({
      title: '选择 NAS 或本机存储目录',
      properties: ['openDirectory', 'createDirectory'],
    });
    const folderPath = result.filePaths[0];
    if (result.canceled || !folderPath) {
      return { canceled: true as const };
    }
    return { canceled: false as const, folderPath };
  });
}

function setupMainProcessDiagnostics() {
  const logPath = path.join(app.getPath('userData'), 'jatlas-main.log');
  const append = (line: string) => {
    try {
      fs.appendFileSync(logPath, `[${new Date().toISOString()}] ${line}\n`);
    } catch {
      /* ignore */
    }
  };
  process.on('uncaughtException', (err) => {
    append(`uncaughtException: ${err.stack ?? err.message}`);
  });
  process.on('unhandledRejection', (reason) => {
    append(`unhandledRejection: ${String(reason)}`);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) {
      createMainWindow();
      return;
    }
    if (window.isMinimized()) window.restore();
    window.focus();
  });

  app.whenReady().then(() => {
    setupMainProcessDiagnostics();
    registerIpcHandlers();
    createMainWindow();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
