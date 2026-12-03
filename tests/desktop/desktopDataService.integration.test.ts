import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { initializeDatabaseForDesktop } from '../../apps/desktop/core/bootstrapService';
import {
  getDesktopActresses,
  getDesktopAssetLogChart,
  getDesktopDashboardStats,
} from '../../apps/desktop/core/desktopDataService';
import { prisma, resetDesktopPrismaClient } from '../../apps/desktop/core/prismaClient';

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
