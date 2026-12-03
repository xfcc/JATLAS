import { PrismaClient } from '@prisma/client';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { DeepMockProxy } from 'jest-mock-extended';

jest.mock('../../apps/desktop/core/prismaClient', () => {
  const { mockDeep } = jest.requireActual('jest-mock-extended') as typeof import('jest-mock-extended');
  return { prisma: mockDeep<PrismaClient>() };
});

jest.mock('../../apps/desktop/core/embyApi', () => ({
  fetchActressCountFromEmby: jest.fn(),
  fetchEmbyIdsByName: jest.fn(),
}));

import { fetchActressCountFromEmby } from '../../apps/desktop/core/embyApi';
import { initializeDatabaseForDesktop } from '../../apps/desktop/core/bootstrapService';
import { prisma } from '../../apps/desktop/core/prismaClient';
import { desktopTasks, getDesktopTaskState } from '../../apps/desktop/core/desktopTaskStore';
import { startDesktopSyncMovieCountsTask, startDesktopTierVideoCountSyncTask } from '../../apps/desktop/core/desktopTaskSyncService';

const prismaMock = prisma as unknown as DeepMockProxy<PrismaClient>;
const fetchCountMock = fetchActressCountFromEmby as jest.MockedFunction<typeof fetchActressCountFromEmby>;

async function waitForTerminalTask(taskId: string) {
  for (let i = 0; i < 40; i++) {
    const state = getDesktopTaskState(taskId);
    if (state?.phase === 'completed' || state?.phase === 'cancelled' || state?.phase === 'failed') return state;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`Task ${taskId} did not finish`);
}

describe('desktop movie count sync task', () => {
  beforeEach(() => {
    desktopTasks.clear();
    jest.resetAllMocks();
    (prismaMock.$transaction as jest.Mock).mockImplementation(async (run: (client: PrismaClient) => unknown) =>
      run(prismaMock as unknown as PrismaClient),
    );
  });

  it('uses the full batch log contract for selected actresses and only advances expansion time on increases', async () => {
    prismaMock.actress.findUnique
      .mockResolvedValueOnce({ id: 1, name: 'Increase', video_count: 10, emby_id: '["a"]' } as never)
      .mockResolvedValueOnce({ id: 2, name: 'Decrease', video_count: 10, emby_id: '["b"]' } as never);
    fetchCountMock.mockResolvedValueOnce(12).mockResolvedValueOnce(8);
    prismaMock.actress.update.mockResolvedValue({} as never);
    prismaMock.assetLog.create.mockResolvedValue({} as never);

    const { taskId } = startDesktopSyncMovieCountsTask([1, 2]);
    const state = await waitForTerminalTask(taskId);

    expect(state).toMatchObject({
      kind: 'video-count-sync',
      title: '批量刷新影片数量',
      progress: 2,
      total: 2,
      status: 'completed',
      summary: {
        changedCount: 2,
        increasedTotal: 2,
        decreasedAbsTotal: 2,
        netDelta: 0,
      },
    });
    expect(state.events).toEqual([
      expect.objectContaining({ subjectName: 'Increase', before: 10, after: 12, delta: 2, action: '刷新影片数量' }),
      expect.objectContaining({ subjectName: 'Decrease', before: 10, after: 8, delta: -2, action: '刷新影片数量' }),
    ]);
    expect(prismaMock.actress.update).toHaveBeenNthCalledWith(1, {
      where: { id: 1, name: 'Increase', video_count: 10, emby_id: '["a"]' },
      data: { video_count: 12, asset_updated_at: expect.any(Date) },
    });
    expect(prismaMock.actress.update).toHaveBeenNthCalledWith(2, {
      where: { id: 2, name: 'Decrease', video_count: 10, emby_id: '["b"]' },
      data: { video_count: 8 },
    });
  });

  it('finishes as failed if reading the actors for a tier fails', async () => {
    prismaMock.tier.findUnique.mockResolvedValue({ id: 1, name: 'A' } as never);
    prismaMock.actress.findMany.mockRejectedValue(new Error('数据库读取失败'));

    const { taskId } = startDesktopTierVideoCountSyncTask(1);
    await expect(waitForTerminalTask(taskId)).resolves.toMatchObject({
      phase: 'failed',
      status: 'error:数据库读取失败',
      finishedAt: expect.any(String),
    });
  });

  it.each([
    ['selected actor', () => startDesktopSyncMovieCountsTask([1])],
    ['tier', () => startDesktopTierVideoCountSyncTask(1)],
  ])('rolls back the count update if its asset log fails for a %s sync', async (_kind, start) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-count-sync-'));
    const databaseUrl = `file:${path.join(tempDir, 'jatlas.db')}`;
    const client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
    try {
      await initializeDatabaseForDesktop({ dbMode: 'sqlite', databaseUrl });
      await client.tier.create({ data: { id: 1, name: 'A' } });
      const initialTime = new Date('2026-01-01T00:00:00Z');
      const actress = await client.actress.create({
        data: { id: 1, name: 'Actor', tierId: 1, video_count: 10, emby_id: '["a"]', asset_updated_at: initialTime },
      });
      await client.$executeRaw`CREATE TRIGGER block_sync_log BEFORE INSERT ON "AssetLog"
        BEGIN SELECT RAISE(ABORT, 'cannot write log'); END`;

      prismaMock.tier.findUnique.mockResolvedValue({ id: 1, name: 'A' } as never);
      prismaMock.actress.findUnique.mockResolvedValue(actress);
      prismaMock.actress.findMany.mockResolvedValue([actress]);
      (prismaMock.actress.update as jest.Mock).mockImplementation(client.actress.update);
      (prismaMock.assetLog.create as jest.Mock).mockImplementation(client.assetLog.create);
      (prismaMock.$transaction as jest.Mock).mockImplementation(client.$transaction.bind(client));
      fetchCountMock.mockResolvedValue(12);

      const { taskId } = start();
      const state = await waitForTerminalTask(taskId);

      expect(state.summary).toMatchObject({ success: 0, error: 1, netDelta: 0 });
      expect(await client.actress.findUnique({ where: { id: 1 } })).toMatchObject({
        video_count: 10,
        asset_updated_at: initialTime,
      });
      expect(await client.assetLog.count()).toBe(0);
    } finally {
      await client.$disconnect();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('uses the same event and summary fields for a single-actress refresh', async () => {
    prismaMock.actress.findUnique.mockResolvedValue({ id: 1, name: 'Single', video_count: 10, emby_id: '["a"]' } as never);
    fetchCountMock.mockResolvedValue(10);

    const { taskId } = startDesktopSyncMovieCountsTask([1]);
    const state = await waitForTerminalTask(taskId);

    expect(state).toMatchObject({
      kind: 'video-count-sync',
      title: '刷新影片数量',
      scope: 'Single',
      summary: { total: 1, changedCount: 0, unchangedCount: 1 },
    });
    expect(state.events).toEqual([
      expect.objectContaining({ subjectName: 'Single', before: 10, after: 10, delta: 0, result: 'success' }),
    ]);
  });
});
