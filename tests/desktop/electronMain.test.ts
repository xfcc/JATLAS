import type { DesktopRuntimeConfig } from '../../apps/desktop/core/configService';
import { desktopTasks, setDesktopTaskState } from '../../apps/desktop/core/desktopTaskStore';
import { IPC_CHANNELS, type IpcInvokeMap } from '../../apps/desktop/shared/ipc';

type MockHandler = (event: object, ...args: never[]) => Promise<unknown>;
const mockHandlers = new Map<string, MockHandler>();
const mockInitialize = jest.fn().mockResolvedValue(undefined);
const mockResetPrisma = jest.fn().mockResolvedValue(undefined);
const mockListTiers = jest.fn();
const mockOpenDialog = jest.fn();
const mockSingleInstanceLock = jest.fn(() => true);
const mockLoadConfig = jest.fn();
const mockApplyRuntimeEnv = jest.fn();
const mockSaveConfig = jest.fn().mockResolvedValue(undefined);

jest.mock('electron', () => ({
  app: {
    whenReady: () => Promise.resolve(),
    getPath: () => '/tmp/jatlas-main-test',
    on: jest.fn(),
    requestSingleInstanceLock: mockSingleInstanceLock,
  },
  dialog: { showOpenDialog: () => mockOpenDialog() },
  BrowserWindow: jest.fn(() => ({ loadFile: jest.fn(), webContents: { setWindowOpenHandler: jest.fn(), on: jest.fn() } })),
  ipcMain: { handle: (channel: string, handler: MockHandler) => mockHandlers.set(channel, handler) },
}));
jest.mock('../../apps/desktop/core/configService', () => ({
  applyDesktopRuntimeEnv: (config: DesktopRuntimeConfig) => mockApplyRuntimeEnv(config),
  getDesktopConfigPath: () => 'desktop-config.json',
  clearDesktopPreviousRuntimeConfig: jest.fn().mockResolvedValue(undefined),
  loadDesktopRuntimeConfig: () => mockLoadConfig(),
  saveDesktopRuntimeConfig: (...args: unknown[]) => mockSaveConfig(...args),
}));
jest.mock('../../apps/desktop/core/bootstrapService', () => ({
  initializeDatabaseForDesktop: (...args: unknown[]) => mockInitialize(...args),
}));
jest.mock('../../apps/desktop/core/migrationService', () => ({
  getDatabaseMigrationStatus: jest.fn().mockResolvedValue({ required: false }),
}));
jest.mock('../../apps/desktop/core/prismaClient', () => ({
  resetDesktopPrismaClient: () => mockResetPrisma(),
}));
jest.mock('../../apps/desktop/core/desktopDataService', () => ({
  getDesktopTiers: () => mockListTiers(),
}));

function invoke<K extends keyof IpcInvokeMap>(channel: K, ...args: IpcInvokeMap[K]['args']) {
  const handler = mockHandlers.get(channel);
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
  return handler({}, ...args as never[]) as Promise<IpcInvokeMap[K]['result']>;
}

const originalConfig: DesktopRuntimeConfig = { dbMode: 'sqlite', databaseUrl: 'file:/tmp/original.db' };
const newConfig: DesktopRuntimeConfig = { dbMode: 'sqlite', databaseUrl: 'file:/tmp/other.db' };

describe('desktop database lifecycle through IPC', () => {
  beforeAll(async () => {
    mockLoadConfig.mockResolvedValue(originalConfig);
    await import('../../apps/desktop/electron/main');
  });

  beforeEach(() => {
    mockSaveConfig.mockClear();
    mockLoadConfig.mockResolvedValue(originalConfig);
  });

  afterEach(() => {
    desktopTasks.clear();
  });

  it('coalesces concurrent bootstrap and reuses the ready database', async () => {
    const states = await Promise.all([
      invoke(IPC_CHANNELS.GET_BOOTSTRAP_STATE),
      invoke(IPC_CHANNELS.GET_BOOTSTRAP_STATE),
    ]);
    expect(states.every((state) => state.initialized)).toBe(true);
    await expect(invoke(IPC_CHANNELS.GET_BOOTSTRAP_STATE)).resolves.toMatchObject({ initialized: true });
    expect(mockInitialize).toHaveBeenCalledTimes(1);
  });

  it('acquires a single-instance lock before running the desktop app', () => {
    expect(mockSingleInstanceLock).toHaveBeenCalledTimes(1);
  });

  it('preserves a literal backslash in a POSIX filename chosen through the dialog', async () => {
    if (process.platform === 'win32') return;
    const filePath = '/tmp/Archive\\current.db';
    mockOpenDialog.mockResolvedValueOnce({ canceled: false, filePaths: [filePath] });

    await expect(invoke(IPC_CHANNELS.SELECT_DATABASE_FILE)).resolves.toEqual({
      canceled: false,
      filePath,
      databaseUrl: `file:${filePath}`,
    });
  });

  it('rejects switching databases while a task can still write to the current database', async () => {
    setDesktopTaskState('running', { progress: 0, total: 1, status: 'processing' });
    await expect(invoke(IPC_CHANNELS.SAVE_CONFIG_AND_INIT, newConfig)).rejects.toThrow('后台任务');
    expect(mockSaveConfig).not.toHaveBeenCalled();
  });

  it('keeps the active database when persisting the candidate fails', async () => {
    mockSaveConfig.mockRejectedValueOnce(new Error('read-only config directory'));
    mockApplyRuntimeEnv.mockClear();

    await expect(invoke(IPC_CHANNELS.SAVE_CONFIG_AND_INIT, newConfig)).rejects.toThrow('read-only config directory');

    expect(mockApplyRuntimeEnv).not.toHaveBeenCalledWith(newConfig);
    expect(mockSaveConfig).toHaveBeenCalledTimes(1);
    await expect(invoke(IPC_CHANNELS.GET_BOOTSTRAP_STATE)).resolves.toMatchObject({ initialized: true });
  });

  it('permits theme changes during a task while keeping its Emby connection stable', async () => {
    setDesktopTaskState('running', { progress: 0, total: 1, status: 'processing' });
    await expect(invoke(IPC_CHANNELS.SAVE_RUNTIME_CONFIG, { ...originalConfig, themeMode: 'light' }))
      .resolves.toMatchObject({ themeMode: 'light' });
    await expect(invoke(IPC_CHANNELS.SAVE_RUNTIME_CONFIG, { ...originalConfig, embyServerUrl: 'https://emby.test' }))
      .rejects.toThrow('Emby 连接');
  });

  it('rejects switching while a database request is in flight, then allows it after completion', async () => {
    let finish = (_result: unknown[]) => {};
    mockListTiers.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
    const pending = invoke(IPC_CHANNELS.LIST_TIERS);
    try {
      await expect(invoke(IPC_CHANNELS.SAVE_CONFIG_AND_INIT, newConfig)).rejects.toThrow('数据库操作');
    } finally {
      finish([]);
      await pending;
    }
    await expect(invoke(IPC_CHANNELS.SAVE_CONFIG_AND_INIT, newConfig)).resolves.toMatchObject({ initialized: true });
  });

  it('saves ordinary settings without disconnecting the live client', async () => {
    const resetCount = mockResetPrisma.mock.calls.length;
    await expect(invoke(IPC_CHANNELS.SAVE_RUNTIME_CONFIG, { ...originalConfig, themeMode: 'light' }))
      .resolves.toMatchObject({ themeMode: 'light' });
    expect(mockResetPrisma).toHaveBeenCalledTimes(resetCount);
  });
});
