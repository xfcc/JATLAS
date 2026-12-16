import { startDesktopStorageImportTask } from '../../apps/desktop/core/desktopTaskImportService';
import { getDesktopTaskState, isDesktopTaskTerminal } from '../../apps/desktop/core/desktopTaskStore';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { initializeDatabaseForDesktop } from '../../apps/desktop/core/bootstrapService';
import {
  getDesktopActressPage,
  getDesktopActressIds,
  createDesktopActress,
  updateDesktopActress,
  deleteDesktopActress,
  getDesktopAssetLogChart,
  getDesktopDashboardStats,
} from '../../apps/desktop/core/desktopDataService';
import { prisma, resetDesktopPrismaClient } from '../../apps/desktop/core/prismaClient';

async function getDesktopActresses(query = '', tierId?: number, metric: import('../../apps/desktop/shared/assetActressMetrics').AssetActressMetric = 'all') {
  const { rows } = await getDesktopActressPage({ source: tierId ?? metric, query, sortKey: 'video_count', direction: 'asc', page: 1 });
  return rows.sort((a, b) => a.id - b.id);
}

describe('desktop data service with SQLite', () => {
  let tempDir: string;
  let previousDatabaseUrl: string | undefined;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-desktop-data-'));
    previousDatabaseUrl = process.env.DATABASE_URL;
    const databaseUrl = `file:${path.join(tempDir, 'jatlas.db')}`;
    await initializeDatabaseForDesktop({ dbMode: 'sqlite', databaseUrl });
    process.env.DATABASE_URL = databaseUrl;
  });

  afterEach(async () => {
    jest.useRealTimers();
    await resetDesktopPrismaClient();
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('isolates a failing import log and preserves IDs and event order across batches', async () => {
    const tier = await prisma.tier.create({ data: { name: 'Batch' } });
    await prisma.$executeRaw`CREATE TRIGGER fail_one BEFORE INSERT ON AssetLog
      WHEN NEW.actress_name = 'Name 8' BEGIN SELECT RAISE(ABORT, 'rejected'); END`;
    const names = Array.from({ length: 53 }, (_, index) => `Name ${index}`);
    const { taskId } = startDesktopStorageImportTask(tier.id, names);
    for (let i = 0; i < 200 && !isDesktopTaskTerminal(getDesktopTaskState(taskId)!); i++) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    const task = getDesktopTaskState(taskId)!;
    expect(task.phase).toBe('completed');
    expect(task.summary).toMatchObject({ created: 52, error: 1 });
    expect(task.events?.map((event) => event.subjectName)).toEqual(names);
    expect(task.events?.[8].result).toBe('error');
    const logs = await prisma.assetLog.findMany({ orderBy: { actress_id: 'asc' } });
    const rows = await prisma.actress.findMany({ orderBy: { id: 'asc' } });
    expect(rows.map((row) => row.name)).toEqual(names.filter((name) => name !== 'Name 8'));
    expect(logs.map((log) => [log.actress_id, log.actress_name])).toEqual(rows.map((row) => [row.id, row.name]));
  });

  it('distinguishes new manual corrections from refreshes and never counts deletion as a refresh', async () => {
    const tier = await prisma.tier.create({ data: { name: 'A' } });
    const input = { name: 'One', tierId: tier.id, video_count: 10 };
    const row = await createDesktopActress(input);
    expect(await getDesktopActressIds(tier.id)).toEqual([row.id]);
    await updateDesktopActress(row.id, { ...input, video_count: 19 }, row);
    await deleteDesktopActress(row.id);
    expect(await prisma.assetLog.findMany({ orderBy: { id: 'asc' }, select: { action_type: true } }))
      .toEqual([{ action_type: 'CREATE' }, { action_type: 'MANUAL_UPDATE' }, { action_type: 'DELETE' }]);
    expect((await getDesktopAssetLogChart())[5]).toMatchObject({ '收录扩张': 1, '资产入库': 0, '资产出库': 0 });
  });

  it.each([{ video_count: 12 }, { emby_id: '["new"]' }])('rejects a stale editor after sync %p', async (change) => {
    const tier = await prisma.tier.create({ data: { name: 'A' } });
    const input = { name: 'One', tierId: tier.id, video_count: 10 };
    const row = await createDesktopActress(input);
    await prisma.actress.update({ where: { id: row.id }, data: change });
    await expect(updateDesktopActress(row.id, { ...input, name: 'Changed' }, row)).rejects.toThrow('重新打开');
    expect(await prisma.actress.findUnique({ where: { id: row.id } })).toMatchObject({ name: 'One', ...change });
    expect(await prisma.assetLog.count()).toBe(1);
  });

  it.each([-1, 1.5, 2147483648])('rejects invalid video count %p before writing', async (video_count) => {
    await expect(createDesktopActress({ name: 'One', tierId: 1, video_count })).rejects.toThrow('非负整数');
  });

  it('includes a tier even when its name is an inherited object property', async () => {
    const tier = await prisma.tier.create({ data: { name: 'constructor' } });
    await prisma.actress.create({ data: { name: 'Sample', tierId: tier.id, video_count: 3 } });

    try {
      const stats = await getDesktopDashboardStats();
      expect(stats.m3).toEqual([
        { name: 'constructor', id: tier.id, count: 1, total_video_count: 3, percentage: 100 },
      ]);
    } finally {
      Reflect.deleteProperty(Object, 'count');
      Reflect.deleteProperty(Object, 'total_video_count');
    }
  });

  it('keeps all six consecutive chart months on the 31st', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    jest.setSystemTime(new Date(2026, 7, 31, 15));
    await prisma.assetLog.create({
      data: {
        actress_id: 1,
        actress_name: 'Sample',
        action_type: 'UPDATE',
        video_delta: 4,
        created_at: new Date(2026, 3, 15),
      },
    });

    await prisma.$executeRaw`
      INSERT INTO "AssetLog" (actress_id, actress_name, action_type, video_delta, created_at, updated_at)
      VALUES (1, 'Legacy sample', 'UPDATE', 3, '2026-04-20 00:00:00', '2026-04-20 00:00:00')
    `;

    const chart = await getDesktopAssetLogChart();

    expect(chart.map(({ name }) => name)).toEqual(['3', '4', '5', '6', '7', '8']);
    expect(chart[1]).toMatchObject({ '资产入库': 7 });
  });

  it('uses local month boundaries across years and excludes future buckets', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    jest.setSystemTime(new Date(2026, 0, 8, 12));
    const first = new Date(2025, 7, 1).getTime();
    const next = new Date(2026, 1, 1).getTime();
    await prisma.assetLog.createMany({ data: [first - 1, first, next - 1, next].map((ms) => ({
      actress_id: 1, actress_name: 'Boundary', action_type: 'UPDATE', video_delta: -3, created_at: new Date(ms),
    })) });
    const chart = await getDesktopAssetLogChart();
    expect(chart.map((row) => row['资产出库'])).toEqual([3, 0, 0, 0, 0, 3]);
  });

  it('reads only the requested tier and combines tier with the existing name filter', async () => {
    const first = await prisma.tier.create({ data: { name: 'First' } });
    const second = await prisma.tier.create({ data: { name: 'Second' } });
    await prisma.actress.createMany({ data: [
      { name: 'Sample A', tierId: first.id, video_count: 1 },
      { name: 'Other', tierId: first.id, video_count: 2 },
      { name: 'Sample B', tierId: second.id, video_count: 3 },
    ] });
    const rows = await getDesktopActresses('Sample', first.id);
    expect(rows.map((row) => row.name)).toEqual(['Sample A']);
  });

  it('returns the actors counted by each dashboard metric across tiers', async () => {
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    jest.setSystemTime(new Date(2026, 11, 3, 12));
    const limited = await prisma.tier.create({ data: { name: 'Limited', video_limit: 10 } });
    const unlimited = await prisma.tier.create({ data: { name: 'Unlimited', video_limit: null } });
    const oldDate = new Date(2026, 10, 2, 12);
    await prisma.actress.createMany({ data: [
      { name: 'Over', tierId: limited.id, video_count: 11, career_to: '  ', status: 'retired', asset_updated_at: oldDate },
      { name: 'At limit', tierId: limited.id, video_count: 10, asset_updated_at: new Date(2026, 10, 3, 12) },
      { name: 'Retired', tierId: limited.id, video_count: 12, career_to: '2020', status: 'active', asset_updated_at: oldDate },
      { name: 'Unlimited', tierId: unlimited.id, video_count: 200, asset_updated_at: oldDate },
    ] });

    const stats = await getDesktopDashboardStats();
    const cases = [
      ['all', stats.m1.totalCount, ['Over', 'At limit', 'Retired', 'Unlimited']],
      ['active', stats.m1.activeCount, ['Over', 'At limit', 'Unlimited']],
      ['retired', stats.m1.retiredCount, ['Retired']],
      ['over-limit', stats.m2.pendingManagement, ['Over', 'Retired']],
      ['stale', stats.m2.pendingUpdate, ['Over', 'Unlimited']],
    ] as const;

    for (const [filter, count, expected] of cases) {
      const rows = await getDesktopActresses(undefined, undefined, filter);
      expect(rows.map((row) => row.name)).toEqual(expected);
      expect(rows).toHaveLength(count);
      expect(await getDesktopActressIds(filter)).toEqual(rows.map((row) => row.id));
    }
  });

  it('pages a global ordering across scan batches, with unfiltered totals and full-list alias search', async () => {
    const tier = await prisma.tier.create({ data: { name: 'S', video_limit: 1000 } });
    await prisma.actress.createMany({ data: Array.from({ length: 1003 }, (_, i) => ({
      tierId: tier.id, name: `Actor ${i}`, video_count: i, aliases: i === 1001 ? '["Others"]' : '[]',
    })) });
    const request = { source: tier.id, query: '', sortKey: 'video_count', direction: 'desc', page: 1 } as const;
    const first = await getDesktopActressPage(request);
    expect((await getDesktopDashboardStats()).m1.totalCount).toBe(1003);
    expect(await getDesktopActressIds('over-limit')).toHaveLength(2);
    expect(first.rows).toHaveLength(100);
    expect(first.rows[0].video_count).toBe(1002);
    expect(first.summary).toMatchObject({ videos: 502503, overLimit: 2 });
    const end = await getDesktopActressPage({ ...request, snapshot: first.snapshot, page: 99 });
    expect(end.snapshot).toBe(first.snapshot);
    expect(end.rows.map(row => row.video_count)).toEqual([2, 1, 0]);
    const result = await getDesktopActressPage({ ...request, source: 'all', query: 'OTHerS', snapshot: first.snapshot });
    expect(result).toMatchObject({ total: 1003, matched: 1, rows: [{ video_count: 1001 }] });
    expect((await getDesktopActressPage({ ...request, query: 'others' })).matched).toBe(0);
    await prisma.actress.deleteMany({ where: { video_count: { lt: 4 } } });
    const refreshed = await getDesktopActressPage({ ...request, page: 11 });
    expect(refreshed.rows).toHaveLength(99);
    expect(refreshed.total).toBe(999);
  });

  it('selects the fields for each profile ordering, with missing values last and Chinese name ties', async () => {
    const tier = await prisma.tier.create({ data: { name: 'S' } });
    await prisma.actress.createMany({ data: [
      { name: '张', tierId: tier.id, video_count: 1, birthday: '1990', career_from: '2015', cup: 'C', asset_updated_at: new Date('2020-01-01') },
      { name: '安', tierId: tier.id, video_count: 1, birthday: '1980', career_from: '2018', cup: 'D', asset_updated_at: new Date('2021-01-01') },
      { name: '白', tierId: tier.id, video_count: 0, asset_updated_at: new Date('2019-01-01') },
    ] });
    for (const sortKey of ['video_count', 'age', 'cup', 'asset_expanded_at', 'career_duration'] as const) {
      const result = await getDesktopActressPage({ source: 'all', query: '', sortKey, direction: 'desc', page: 1 });
      expect(result.rows.map(row => row.name)).toEqual(sortKey === 'career_duration' ? ['张', '安', '白'] : ['安', '张', '白']);
    }
  });

  it('keeps explicitly cleared profile fields empty in the actor list', async () => {
    const tier = await prisma.tier.create({ data: { name: 'S' } });
    await prisma.actress.create({
      data: { name: 'Sample', tierId: tier.id, video_count: 0, birth_date: '1990', cup_size: 'A' },
    });

    expect(await getDesktopActresses()).toMatchObject([{ birthday: '', cup: '' }]);
  });

  it('loads alternate names for all-actor list search and tolerates malformed legacy aliases', async () => {
    const first = await prisma.tier.create({ data: { name: 'First' } });
    const second = await prisma.tier.create({ data: { name: 'Second' } });
    const alias = await prisma.actress.create({ data: {
      name: '鈴木', roman: 'Suzuki Aya', aliases: '["佐藤"]', tierId: first.id, video_count: 1,
    } });
    const legacy = await prisma.actress.create({ data: {
      name: '佐藤', aliases: 'malformed legacy data', tierId: second.id, video_count: 2, career_to: '2020年',
    } });
    expect(await getDesktopActresses(undefined, undefined, 'all')).toMatchObject([
      { id: alias.id, name: '鈴木', roman: 'Suzuki Aya', aliases: ['佐藤'], tierName: 'First' },
      { id: legacy.id, name: '佐藤', aliases: [], tierName: 'Second' },
    ]);
  });
});
