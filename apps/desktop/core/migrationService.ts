import { PrismaClient, type Prisma } from '@prisma/client';
import fs from 'fs/promises';
import path from 'path';
import type { DesktopRuntimeConfig } from './configService';

export const CURRENT_DATABASE_SCHEMA_VERSION = 8;

export type DatabaseMigrationStatus = {
  required: boolean;
  currentVersion: number;
  targetVersion: number;
  databasePath: string;
  backupDirectory: string;
  steps: string[];
};

export function sqlitePathFromDatabaseUrl(databaseUrl: string): string {
  if (typeof databaseUrl !== 'string' || !databaseUrl.startsWith('file:')) {
    throw new Error('Only SQLite file: database URLs are supported.');
  }
  const databasePath = databaseUrl.slice('file:'.length);
  if (!path.isAbsolute(databasePath)) {
    throw new Error('请选择使用绝对路径的 SQLite 数据库文件。');
  }
  if (databasePath.includes('?')) {
    throw new Error('数据库文件路径包含问号，请重命名文件或目录后重新选择。');
  }
  return databasePath;
}

export async function hasExistingDatabase(databaseUrl: string): Promise<boolean> {
  const dbPath = sqlitePathFromDatabaseUrl(databaseUrl);
  try {
    const stat = await fs.stat(dbPath);
    return stat.isFile() && stat.size > 0;
  } catch (e) {
    const code = e && typeof e === 'object' && 'code' in e ? (e as NodeJS.ErrnoException).code : undefined;
    if (code === 'ENOENT') {
      return false;
    }
    throw e;
  }
}

export async function ensureDatabaseDirectory(databaseUrl: string) {
  const dbPath = sqlitePathFromDatabaseUrl(databaseUrl);
  await fs.mkdir(path.dirname(dbPath), { recursive: true });
}

function createMigrationStatus(databaseUrl: string, currentVersion: number): DatabaseMigrationStatus {
  const databasePath = sqlitePathFromDatabaseUrl(databaseUrl);
  return {
    required: currentVersion < CURRENT_DATABASE_SCHEMA_VERSION,
    currentVersion,
    targetVersion: CURRENT_DATABASE_SCHEMA_VERSION,
    databasePath,
    backupDirectory: path.dirname(databasePath),
    steps: [
      '备份当前数据库文件',
      '补齐当前版本需要的表结构和字段',
      '回填旧版本缺失的默认数据',
      '记录新的数据库版本',
    ],
  };
}

export async function readDatabaseSchemaVersion(client: Prisma.TransactionClient): Promise<number> {
  const tableRows = await client.$queryRaw<Array<{ name: string }>>`
    SELECT name FROM sqlite_master WHERE type = 'table' AND name = '_jatlas_meta'
  `;
  if (tableRows.length === 0) return 0;

  const rows = await client.$queryRaw<Array<{ value: string }>>`
    SELECT "value" FROM "_jatlas_meta" WHERE "key" = 'schema_version' LIMIT 1
  `;
  const version = Number(rows[0]?.value);
  if (Number.isInteger(version) && version > CURRENT_DATABASE_SCHEMA_VERSION) {
    throw new Error(`数据库版本 ${version} 由更高版本的 JATLAS 创建，请使用对应版本打开。`);
  }
  return Number.isInteger(version) && version >= 0 ? version : 0;
}

export async function getDatabaseMigrationStatus(config: DesktopRuntimeConfig, allowCreate = false): Promise<DatabaseMigrationStatus> {
  if (!(await hasExistingDatabase(config.databaseUrl))) {
    if (!allowCreate) throw new Error('找不到原数据库或文件为空，请检查磁盘挂载或重新选择已有数据。');
    return createMigrationStatus(config.databaseUrl, CURRENT_DATABASE_SCHEMA_VERSION);
  }

  const client = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    const version = await readDatabaseSchemaVersion(client);
    if (version === 0) {
      const tables = await client.$queryRaw<Array<{ name: string }>>`
        SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('Tier', 'Actress')
      `;
      if (!tables.length) throw new Error('未找到 JATLAS 的分类或演员表，请检查选择的数据库。');
    }
    return createMigrationStatus(config.databaseUrl, version);
  } finally {
    await client.$disconnect();
  }
}

function migrationTimestamp(date = new Date()) {
  const pad = (value: number) => String(value).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

export async function backupDatabaseBeforeMigration(config: DesktopRuntimeConfig): Promise<string> {
  const parsed = path.parse(sqlitePathFromDatabaseUrl(config.databaseUrl));
  const baseName = `${parsed.name}.before-migration.${migrationTimestamp()}`;
  const extension = parsed.ext || '.db';
  const client = new PrismaClient({ datasources: { db: { url: config.databaseUrl } } });
  try {
    for (let index = 0; ; index++) {
      const suffix = index === 0 ? '' : `-${index}`;
      const backupPath = path.join(parsed.dir, `${baseName}${suffix}${extension}`);
      try {
        const file = await fs.open(backupPath, 'wx', 0o600);
        await file.close();
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') continue;
        throw error;
      }

      try {
        await client.$executeRaw`VACUUM INTO ${backupPath}`;
        return backupPath;
      } catch (error) {
        await fs.rm(backupPath, { force: true });
        throw error;
      }
    }
  } finally {
    await client.$disconnect();
  }
}

export async function markDatabaseSchemaCurrent(client: Prisma.TransactionClient) {
  await client.$executeRaw`
    CREATE TABLE IF NOT EXISTS "_jatlas_meta" (
      "key" TEXT NOT NULL PRIMARY KEY,
      "value" TEXT NOT NULL,
      "updated_at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `;
  await client.$executeRaw`
    INSERT INTO "_jatlas_meta" ("key", "value", "updated_at")
    VALUES ('schema_version', ${String(CURRENT_DATABASE_SCHEMA_VERSION)}, CURRENT_TIMESTAMP)
    ON CONFLICT("key") DO UPDATE SET
      "value" = excluded."value",
      "updated_at" = excluded."updated_at"
  `;
}
