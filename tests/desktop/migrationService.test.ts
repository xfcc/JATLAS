import { PrismaClient } from '@prisma/client';
import fs from 'fs/promises';
import os from 'os';
import path from 'path';
import {
  CURRENT_DATABASE_SCHEMA_VERSION,
  backupDatabaseBeforeMigration,
  getDatabaseMigrationStatus,
  markDatabaseSchemaCurrent,
} from '../../apps/desktop/core/migrationService';

describe('database migration service', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'jatlas-migration-service-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  const databaseUrl = (fileName = 'jatlas.db') => `file:${path.join(tempDir, fileName)}`;

  async function createLegacyDatabase(url: string) {
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await client.$executeRawUnsafe(`
        CREATE TABLE "Tier" (
          "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
          "name" TEXT NOT NULL,
          "video_limit" INTEGER
        )
      `);
      await client.$executeRawUnsafe(`INSERT INTO "Tier" ("name", "video_limit") VALUES ('S', 100)`);
    } finally {
      await client.$disconnect();
    }
  }

  it.each([
    ['file:./jalibrary.db', '绝对路径'],
    ['file:/example/has?question.db', '问号'],
  ])('rejects a database URL with ambiguous filesystem semantics (%s)', async (url, reason) => {
    await expect(getDatabaseMigrationStatus({ dbMode: 'sqlite', databaseUrl: url })).rejects.toThrow(reason);
  });

  it('uses literal punctuation in native database and backup file names', async () => {
    const url = databaseUrl("library #%20 'sample'.db");
    await createLegacyDatabase(url);

    const config = { dbMode: 'sqlite' as const, databaseUrl: url };
    expect((await getDatabaseMigrationStatus(config)).required).toBe(true);
    const backupPath = await backupDatabaseBeforeMigration(config);
    const backup = new PrismaClient({ datasources: { db: { url: `file:${backupPath}` } } });
    try {
      expect(await backup.$queryRaw`SELECT name FROM "Tier"`).toEqual([{ name: 'S' }]);
    } finally {
      await backup.$disconnect();
    }
  });

  it('does not silently recreate a missing configured database', async () => {
    const config = { dbMode: 'sqlite' as const, databaseUrl: databaseUrl('missing.db') };
    await expect(getDatabaseMigrationStatus(config)).rejects.toThrow('找不到原数据库');
    expect((await getDatabaseMigrationStatus(config, true)).required).toBe(false);
    expect(await fs.readdir(tempDir)).toEqual([]);
  });

  it('rejects unrelated SQLite files before offering migration', async () => {
    const url = databaseUrl();
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await client.$executeRaw`CREATE TABLE unrelated (id INTEGER PRIMARY KEY)`;
      await expect(getDatabaseMigrationStatus({ dbMode: 'sqlite', databaseUrl: url })).rejects.toThrow('未找到 JATLAS');
    } finally {
      await client.$disconnect();
    }
  });

  it('requires confirmation for a non-empty legacy database without schema metadata', async () => {
    const url = databaseUrl();
    await createLegacyDatabase(url);

    const status = await getDatabaseMigrationStatus({ dbMode: 'sqlite', databaseUrl: url });

    expect(status.required).toBe(true);
    expect(status.currentVersion).toBe(0);
    expect(status.targetVersion).toBe(CURRENT_DATABASE_SCHEMA_VERSION);
    expect(status.steps).toContain('备份当前数据库文件');
    expect(status.steps).toContain('补齐当前版本需要的表结构和字段');
  });

  it('does not require confirmation for a database already marked current', async () => {
    const url = databaseUrl();
    await createLegacyDatabase(url);
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await markDatabaseSchemaCurrent(client);
    } finally {
      await client.$disconnect();
    }

    const status = await getDatabaseMigrationStatus({ dbMode: 'sqlite', databaseUrl: url });

    expect(status.required).toBe(false);
    expect(status.currentVersion).toBe(CURRENT_DATABASE_SCHEMA_VERSION);
  });

  it('refuses to open a database written by a newer release', async () => {
    const url = databaseUrl();
    await createLegacyDatabase(url);
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await markDatabaseSchemaCurrent(client);
      const nextVersion = String(CURRENT_DATABASE_SCHEMA_VERSION + 1);
      await client.$executeRaw`UPDATE "_jatlas_meta" SET value = ${nextVersion}`;

      await expect(getDatabaseMigrationStatus({ dbMode: 'sqlite', databaseUrl: url })).rejects.toThrow('更高版本');
    } finally {
      await client.$disconnect();
    }
  });

  it('creates a restorable snapshot including committed WAL data', async () => {
    const url = databaseUrl('library.db');
    await createLegacyDatabase(url);
    const client = new PrismaClient({ datasources: { db: { url } } });
    try {
      await client.$queryRaw`PRAGMA journal_mode=WAL`;
      await client.$queryRaw`PRAGMA wal_autocheckpoint=0`;
      await client.$executeRaw`INSERT INTO "Tier" ("name") VALUES ('WAL entry')`;
      expect((await fs.stat(path.join(tempDir, 'library.db-wal'))).size).toBeGreaterThan(0);

      const backupPath = await backupDatabaseBeforeMigration({ dbMode: 'sqlite', databaseUrl: url });
      const backup = new PrismaClient({ datasources: { db: { url: `file:${backupPath}` } } });
      try {
        expect(path.dirname(backupPath)).toBe(tempDir);
        expect(path.basename(backupPath)).toMatch(/^library\.before-migration\.\d{8}-\d{6}\.db$/);
        expect(await backup.$queryRaw`SELECT name FROM "Tier" ORDER BY id`).toEqual([
          { name: 'S' },
          { name: 'WAL entry' },
        ]);
      } finally {
        await backup.$disconnect();
      }
    } finally {
      await client.$disconnect();
    }
  });

  it('retains the original backup when another snapshot is made in the same second', async () => {
    const url = databaseUrl('library.db');
    await createLegacyDatabase(url);
    jest.useFakeTimers({ doNotFake: ['nextTick', 'setImmediate', 'setTimeout'] });
    try {
      const config = { dbMode: 'sqlite' as const, databaseUrl: url };
      const firstBackup = await backupDatabaseBeforeMigration(config);
      const secondBackup = await backupDatabaseBeforeMigration(config);

      expect(secondBackup).not.toEqual(firstBackup);
      await expect(fs.stat(firstBackup)).resolves.toBeDefined();
      await expect(fs.stat(secondBackup)).resolves.toBeDefined();
    } finally {
      jest.useRealTimers();
    }
  });
});
