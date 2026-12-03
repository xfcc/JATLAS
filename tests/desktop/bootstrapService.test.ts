import { PrismaClient } from '@prisma/client';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import { initializeDatabaseForDesktop } from '../../apps/desktop/core/bootstrapService';
import { CURRENT_DATABASE_SCHEMA_VERSION } from '../../apps/desktop/core/migrationService';

describe('initializeDatabaseForDesktop', () => {
  let tempDir: string;
  let client: PrismaClient;
  let databaseUrl: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-desktop-bootstrap-'));
    databaseUrl = `file:${path.join(tempDir, 'jatlas.db')}`;
    client = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  });

  afterEach(async () => {
    await client.$disconnect();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const initialize = () => initializeDatabaseForDesktop({ dbMode: 'sqlite', databaseUrl });

  async function createLegacyDatabase() {
    await client.$executeRaw`CREATE TABLE "Tier" (id INTEGER PRIMARY KEY, name TEXT NOT NULL)`;
    await client.$executeRaw`CREATE TABLE "Actress" (
      id INTEGER PRIMARY KEY, name TEXT NOT NULL, tierId INTEGER NOT NULL,
      birth_date TEXT NOT NULL, career_period TEXT NOT NULL, updated_at DATETIME NOT NULL
    )`;
    await client.$executeRaw`INSERT INTO "Tier" VALUES (1, 'S')`;
    await client.$executeRaw`INSERT INTO "Actress" VALUES (1, 'Sample', 1, '1990', '2010~2020', '2020-07-01 00:00:00')`;
  }

  it('initializes a new SQLite database with the current schema', async () => {
    await initialize();

    expect(await client.actress.count()).toBe(0);
    expect(await client.assetLog.count()).toBe(0);
    expect(await client.$queryRaw`SELECT value FROM "_jatlas_meta" WHERE key = 'schema_version'`)
      .toEqual([{ value: String(CURRENT_DATABASE_SCHEMA_VERSION) }]);
  });

  it('backfills legacy fields before deriving the actor status', async () => {
    await createLegacyDatabase();
    await initialize();

    expect(await client.tier.findUnique({ where: { id: 1 } })).toMatchObject({ total_video_limit: 100 });
    expect(await client.actress.findUnique({ where: { id: 1 } })).toMatchObject({
      birthday: '1990',
      career_from: '2010',
      career_to: '2020',
      status: 'retired',
      asset_updated_at: new Date('2020-07-01T00:00:00Z'),
    });
  });

  it('preserves fields cleared after the database has been migrated', async () => {
    await createLegacyDatabase();
    await initialize();
    await client.tier.update({ where: { id: 1 }, data: { total_video_limit: null } });
    await client.actress.update({ where: { id: 1 }, data: { career_to: '', status: 'active' } });

    await initialize();

    expect(await client.tier.findUnique({ where: { id: 1 } })).toMatchObject({ total_video_limit: null });
    expect(await client.actress.findUnique({ where: { id: 1 } })).toMatchObject({ career_to: '', status: 'active' });
  });

  it('rolls back schema changes when legacy data cannot be migrated', async () => {
    await createLegacyDatabase();
    await client.$executeRaw`INSERT INTO "Tier" VALUES (2, 'S')`;

    await expect(initialize()).rejects.toThrow();

    const columns = await client.$queryRaw<Array<{ name: string }>>`PRAGMA table_info("Actress")`;
    expect(columns.map(({ name }) => name)).toEqual(['id', 'name', 'tierId', 'birth_date', 'career_period', 'updated_at']);
    await client.$executeRaw`DELETE FROM "Tier" WHERE id = 2`;
    await initialize();

    expect(await client.actress.findUnique({ where: { id: 1 } })).toMatchObject({
      asset_updated_at: new Date('2020-07-01T00:00:00Z'),
    });
  });
});
