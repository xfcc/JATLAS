import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { initializeDatabaseForDesktop } from '../../apps/desktop/core/bootstrapService';
import {
  getDesktopActresses,
  getDesktopActress,
  getDesktopAssetLogChart,
  getDesktopDashboardStats,
  searchDesktopActresses,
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

  it('keeps explicitly cleared profile fields empty in the actor list', async () => {
    const tier = await prisma.tier.create({ data: { name: 'S' } });
    await prisma.actress.create({
      data: { name: 'Sample', tierId: tier.id, video_count: 0, birth_date: '1990', cup_size: 'A' },
    });

    expect(await getDesktopActresses()).toMatchObject([{ birthday: '', cup: '' }]);
  });

  it('searches globally by name, alias and romanization, ranking exact names first', async () => {
    const first = await prisma.tier.create({ data: { name: 'First' } });
    const second = await prisma.tier.create({ data: { name: 'Second' } });
    const alias = await prisma.actress.create({ data: {
      name: '鈴木', roman: 'Suzuki Aya', aliases: '["佐藤"]', tierId: first.id, video_count: 1,
    } });
    const exact = await prisma.actress.create({ data: {
      name: '佐藤', aliases: 'malformed legacy data', tierId: second.id, video_count: 2, career_to: '2020年',
    } });
    await prisma.actress.create({ data: { name: '永井_', tierId: first.id, video_count: 0 } });

    expect(await searchDesktopActresses(' 佐藤 ')).toEqual([
      { id: exact.id, tierId: second.id, tierName: 'Second', name: '佐藤', status: 'retired' },
      { id: alias.id, tierId: first.id, tierName: 'First', name: '鈴木', status: 'active' },
    ]);
    expect(await searchDesktopActresses('sUZUKI')).toMatchObject([{ id: alias.id }]);
    expect(await searchDesktopActresses('_')).toMatchObject([{ name: '永井_' }]);
    expect(await searchDesktopActresses('   ')).toEqual([]);
    expect(await getDesktopActress(alias.id)).toMatchObject({ id: alias.id, aliases: ['佐藤'] });
    expect(await getDesktopActress(-1)).toBeNull();
  });
});
