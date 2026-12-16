import { actressOrder, actressSortValue, tierStaleCutoff } from '../shared/assetHealth';
import { actressPageSize, pageOffset, type ActressPage, type ActressPageRequest } from '../shared/actressPage';
import { Prisma } from '@prisma/client';
import { actressStatusFromCareerTo } from '../shared/actressProfileRules';
import { assetActressMetricFilters, type AssetActressMetric } from '../shared/assetActressMetrics';
import { normalizeEmbyIdList, toEmbyIdJson } from './embyIdJsonDesktop';
import { listChildDirectoryNames, resolveStoragePath } from './storagePath';
import { prisma } from './prismaClient';

export type DesktopTier = {
  id: number;
  name: string;
  video_limit: number | null;
  total_video_limit: number | null;
  status: string;
  actressCount: number;
};

export type DesktopTierInput = {
  name: string;
  video_limit: number | null;
  total_video_limit: number | null;
  status: string;
};

export type DesktopDashboardStats = {
  m1: {
    totalCount: number;
    activeCount: number;
    retiredCount: number;
    totalAssets: number;
    overloadedAssets: number;
  };
  m2: {
    pendingEmbyLink: number;
    pendingManagement: number;
    pendingUpdate: number;
  };
  m3: Array<{
    name: string;
    id: number;
    count: number;
    total_video_count: number;
    percentage: number;
  }>;
};

export type DesktopAssetLogChartRow = {
  name: string;
  '资产入库': number;
  '资产出库': number;
  '收录扩张': number;
};

export type DesktopActress = {
  id: number;
  name: string;
  tierId: number;
  tierName: string;
  video_count: number;
  status: string;
  embyIds: string[];
  roman: string;
  aliases: string[];
  birthday: string;
  cup: string;
  bust: string;
  waist: string;
  hip: string;
  career_from: string;
  career_to: string;
  minnano_url: string;
  avatar_path: string;
  tags: string[];
  asset_expanded_at: string;
};

export type DesktopActressInput = {
  name: string;
  tierId: number;
  video_count: number;
  embyIds?: string[];
  roman?: string;
  aliases?: string[];
  birthday?: string;
  cup?: string;
  bust?: string;
  waist?: string;
  hip?: string;
  career_from?: string;
  career_to?: string;
  minnano_url?: string;
  avatar_path?: string;
  tags?: string[];
};

function normalizeStringList(value: string): string[] {
  try {
    const parsed = JSON.parse(value) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((v): v is string => typeof v === 'string' && v.trim().length > 0);
  } catch {
    return [];
  }
}

function serializeStringList(ids: string[] | undefined): string {
  const clean = (ids ?? []).filter((v) => typeof v === 'string' && v.trim().length > 0);
  return JSON.stringify(clean);
}

export async function getDesktopTiers() {
  const tiers = await prisma.tier.findMany({
    orderBy: { id: 'asc' },
    include: { _count: { select: { actresses: true } } },
  });
  return tiers.map(
    (t): DesktopTier => ({
      id: t.id,
      name: t.name,
      video_limit: t.video_limit,
      total_video_limit: t.total_video_limit,
      status: t.status,
      actressCount: t._count.actresses,
    }),
  );
}

export async function createDesktopTier(input: DesktopTierInput) {
  const name = input.name.trim();
  if (!name) {
    throw new Error('请填写分类名称。');
  }
  const created = await prisma.tier.create({
    data: {
      name,
      video_limit: input.video_limit,
      total_video_limit: input.total_video_limit,
      status: input.status || 'active',
    },
  });
  return {
    id: created.id,
    name: created.name,
    video_limit: created.video_limit,
    total_video_limit: created.total_video_limit,
    status: created.status,
    actressCount: 0,
  } satisfies DesktopTier;
}

export async function updateDesktopTier(id: number, input: Partial<DesktopTierInput>) {
  const data: { name?: string; video_limit?: number | null; total_video_limit?: number | null; status?: string } = {};
  if (input.name !== undefined) {
    const name = input.name.trim();
    if (!name) {
      throw new Error('请填写分类名称。');
    }
    data.name = name;
  }
  if (input.video_limit !== undefined) {
    data.video_limit = input.video_limit;
  }
  if (input.total_video_limit !== undefined) {
    data.total_video_limit = input.total_video_limit;
  }
  if (input.status !== undefined) {
    data.status = input.status;
  }
  const updated = await prisma.tier.update({
    where: { id },
    data,
    include: { _count: { select: { actresses: true } } },
  });
  return {
    id: updated.id,
    name: updated.name,
    video_limit: updated.video_limit,
    total_video_limit: updated.total_video_limit,
    status: updated.status,
    actressCount: updated._count.actresses,
  } satisfies DesktopTier;
}

export async function deleteDesktopTier(id: number) {
  try {
    await prisma.tier.delete({ where: { id } });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2003') {
      throw new Error('请先移走或删除分类下的演员。');
    }
    throw e;
  }
}

type MetricRow = {
  id: number; video_count: number; video_limit: number | null; career_to: string; asset_updated_at: Date;
};

// Call inside one read transaction so inserts and deletes cannot skew consecutive batches.
async function* metricBatches<T extends MetricRow>(db: Prisma.TransactionClient, fields: Prisma.Sql, tierId?: number) {
  const batch = 1000;
  let after: number | undefined;
  for (;;) {
    const rows: T[] = await db.$queryRaw`
      SELECT a.id, a.video_count, a.asset_updated_at, a.career_to, t.video_limit ${fields}
      FROM Actress a LEFT JOIN Tier t ON t.id = a.tierId
      WHERE 1=1
        ${tierId === undefined ? Prisma.empty : Prisma.sql`AND a.tierId = ${tierId}`}
        ${after === undefined ? Prisma.empty : Prisma.sql`AND a.id > ${after}`}
      ORDER BY a.id LIMIT ${batch}
    `;
    if (rows.length) yield rows;
    if (rows.length < batch) return;
    after = rows[rows.length - 1].id;
  }
}

export async function getDesktopDashboardStats(): Promise<DesktopDashboardStats> {
  type DashboardRow = MetricRow & { tierId: number; name: string | null; emby_id: string };
  const metricFilters = assetActressMetricFilters();
  let totalCount = 0;
  let activeCount = 0, totalAssets = 0, overloadedAssets = 0;
  let pendingEmbyLink = 0, pendingManagement = 0, pendingUpdate = 0;
  const tierDistribution = new Map<number, { name: string; count: number; total_video_count: number }>();
  await prisma.$transaction(async db => {
    const fields = Prisma.sql`, a.tierId, t.name, a.emby_id`;
    for await (const actresses of metricBatches<DashboardRow>(db, fields)) {
      totalCount += actresses.length;
      for (const actress of actresses) {
        const { tierId: id, name, video_limit } = actress;
        if (name === null) throw new Error(`演员所属分类 #${id} 不存在，请检查数据库。`);
        const metricRow = { ...actress, tier: actress };
        totalAssets += actress.video_count;
        if (metricFilters.active(metricRow)) activeCount++;
        if (metricFilters.stale(metricRow)) pendingUpdate++;
        if (metricFilters['over-limit'](metricRow)) {
          pendingManagement++;
          overloadedAssets += actress.video_count - (video_limit ?? 0);
        }
        if (normalizeEmbyIdList(actress.emby_id).length === 0) pendingEmbyLink++;
        let summary = tierDistribution.get(id);
        if (!summary) {
          summary = { name, count: 0, total_video_count: 0 };
          tierDistribution.set(id, summary);
        }
        summary.count++;
        summary.total_video_count += actress.video_count;
      }
    }
  }, { timeout: 30000 });
  const retiredCount = totalCount - activeCount;

  const m3 = Array.from(tierDistribution, ([id, data]) => ({
    ...data,
    id,
    percentage: (data.count / totalCount) * 100,
  })).sort((a, b) => b.count - a.count);

  return {
    m1: {
      totalCount,
      activeCount,
      retiredCount,
      totalAssets,
      overloadedAssets,
    },
    m2: {
      pendingEmbyLink,
      pendingManagement,
      pendingUpdate,
    },
    m3,
  };
}

export async function getDesktopAssetLogChart(): Promise<DesktopAssetLogChartRow[]> {
  const now = new Date();
  // Use JS local calendar boundaries, including DST, for both Prisma milliseconds and legacy UTC text.
  const months = Array.from({ length: 7 }, (_, i) => new Date(now.getFullYear(), now.getMonth() - 5 + i, 1));
  const buckets = months.slice(1).map((end, i) => Prisma.sql`WHEN ms < ${end.getTime()} THEN ${i}`);
  const rows = await prisma.$queryRaw<Array<{ bucket: bigint; added: bigint; removed: bigint; created: bigint }>>`
    WITH logs AS (
      SELECT action_type, video_delta,
        CASE WHEN typeof(created_at) = 'text' THEN unixepoch(created_at) * 1000 ELSE created_at END AS ms
      FROM AssetLog WHERE action_type IN ('CREATE', 'UPDATE')
    )
    SELECT CASE ${Prisma.join(buckets, ' ')} END AS bucket,
      SUM(CASE WHEN action_type = 'UPDATE' AND video_delta > 0 THEN video_delta ELSE 0 END) AS added,
      SUM(CASE WHEN action_type = 'UPDATE' AND video_delta < 0 THEN -video_delta ELSE 0 END) AS removed,
      SUM(action_type = 'CREATE') AS created
    FROM logs WHERE ms >= ${months[0].getTime()} AND ms < ${months[6].getTime()}
    GROUP BY bucket
  `;
  const chart = months.slice(0, 6).map((month) => ({
    name: String(month.getMonth() + 1), '资产入库': 0, '资产出库': 0, '收录扩张': 0,
  }));
  for (const row of rows) {
    const entry = chart[Number(row.bucket)];
    entry['资产入库'] = Number(row.added);
    entry['资产出库'] = Number(row.removed);
    entry['收录扩张'] = Number(row.created);
  }
  return chart;
}

const actressFields = {
  id: true, name: true, tierId: true, video_count: true, emby_id: true, roman: true, aliases: true,
  birthday: true, cup: true, bust: true, waist: true, hip: true, career_from: true, career_to: true,
  minnano_url: true, avatar_path: true, tags: true, asset_updated_at: true,
  tier: { select: { name: true, video_limit: true } },
} satisfies Prisma.ActressSelect;

function toDesktopActress(row: Prisma.ActressGetPayload<{ select: typeof actressFields }>): DesktopActress {
  return {
    id: row.id,
    name: row.name,
    tierId: row.tierId,
    tierName: row.tier.name,
    video_count: row.video_count,
    status: actressStatusFromCareerTo(row.career_to),
    embyIds: normalizeEmbyIdList(row.emby_id),
    roman: row.roman,
    aliases: normalizeStringList(row.aliases),
    birthday: row.birthday,
    cup: row.cup,
    bust: row.bust,
    waist: row.waist,
    hip: row.hip,
    career_from: row.career_from,
    career_to: row.career_to,
    minnano_url: row.minnano_url,
    avatar_path: row.avatar_path,
    tags: normalizeStringList(row.tags),
    asset_expanded_at: row.asset_updated_at.toISOString(),
  };
}

// Preserve Intl ordering and profile date rules without loading full profiles for sorting.
async function buildPageIndex(db: Prisma.TransactionClient, request: ActressPageRequest) {
  const { source, sortKey, direction } = request;
  const term = request.query.trim().toLowerCase();
  const searchAliases = source === 'all' && term !== '';
  const matches = (value: string) => value.toLowerCase().includes(term);
  const filter = typeof source === 'number' ? undefined : assetActressMetricFilters()[source];
  const now = new Date();
  const cutoff = tierStaleCutoff(now);
  const summary = { videos: 0, overLimit: 0, stale: 0 };
  const keys: { id: number; name: string; value: number }[] = [];
  let total = 0;
  type IndexRow = MetricRow & {
    name: string; career_from?: string; birthday?: string; cup?: string; roman?: string; aliases?: string;
  };
  const fields = Prisma.sql`, a.name
    ${searchAliases ? Prisma.sql`, a.roman, a.aliases` : Prisma.empty}
    ${sortKey === 'age' ? Prisma.sql`, a.birthday` : Prisma.empty}
    ${sortKey === 'career_duration' ? Prisma.sql`, a.career_from` : Prisma.empty}
    ${sortKey === 'cup' ? Prisma.sql`, a.cup` : Prisma.empty}
  `;
  for await (const rows of metricBatches<IndexRow>(db, fields, typeof source === 'number' ? source : undefined)) {
    for (const row of rows) {
      if (filter && !filter({ ...row, tier: row })) continue;
      total++;
      summary.videos += row.video_count;
      if (row.video_limit !== null && row.video_count > row.video_limit) summary.overLimit++;
      if (row.asset_updated_at.getTime() < cutoff) summary.stale++;
      if (term && !matches(row.name) && !(searchAliases &&
          (matches(row.roman ?? '') || normalizeStringList(row.aliases ?? '').some(matches)))) continue;
      const value = actressSortValue(row, sortKey, now);
      keys.push({ id: row.id, name: row.name, value });
    }
  }
  return { total, summary, ids: keys.sort(actressOrder(direction)).map(entry => entry.id) };
}

// Only explicit page navigation reuses the ordered IDs. A refresh always builds a new snapshot.
let lastIndex: (Awaited<ReturnType<typeof buildPageIndex>> & { key: string; snapshot: number }) | undefined;
let snapshotSequence = 0;
export async function getDesktopActressPage(request: ActressPageRequest): Promise<ActressPage> {
  const { source, query, sortKey, direction, page, snapshot } = request;
  const key = JSON.stringify([process.env.DATABASE_URL, source, query, sortKey, direction]);
  return prisma.$transaction(async db => {
    const cached = lastIndex?.key === key && lastIndex.snapshot === snapshot ? lastIndex : undefined;
    const index = cached ?? { ...await buildPageIndex(db, request), key, snapshot: ++snapshotSequence };
    const { ids, total, summary } = index;
    const start = pageOffset(page, ids.length);
    const pageIds = ids.slice(start, start + actressPageSize);
    const rows = await db.actress.findMany({ where: { id: { in: pageIds } }, select: actressFields });
    const positions = new Map(pageIds.map((id, i) => [id, i]));
    rows.sort((a, b) => positions.get(a.id)! - positions.get(b.id)!);
    lastIndex = index;
    return { rows: rows.map(toDesktopActress), total, matched: ids.length, summary, snapshot: index.snapshot };
  }, { timeout: 30000 });
}

export async function getDesktopActressIds(source: number | AssetActressMetric) {
  const orderBy = { id: 'asc' } as const;
  if (typeof source === 'number' || source === 'all') {
    const rows = await prisma.actress.findMany({
      where: typeof source === 'number' ? { tierId: source } : {}, select: { id: true }, orderBy,
    });
    return rows.map((row) => row.id);
  }
  const filter = assetActressMetricFilters()[source];
  return prisma.$transaction(async db => {
    const ids: number[] = [];
    for await (const rows of metricBatches<MetricRow>(db, Prisma.empty)) {
      for (const row of rows) if (filter({ ...row, tier: row })) ids.push(row.id);
    }
    return ids;
  }, { timeout: 30000 });
}

function actressData(input: DesktopActressInput) {
  if (!input.name.trim()) throw new Error('请填写演员名称。');
  if (!Number.isInteger(input.video_count) || input.video_count < 0 || input.video_count > 2147483647) {
    throw new Error('影片数量必须是有效的非负整数。');
  }
  const careerTo = input.career_to?.trim() ?? '';
  return {
    name: input.name.trim(),
    tierId: input.tierId,
    video_count: input.video_count,
    status: actressStatusFromCareerTo(careerTo),
    emby_id: toEmbyIdJson(input.embyIds),
    roman: input.roman?.trim() ?? '',
    aliases: serializeStringList(input.aliases),
    birthday: input.birthday?.trim() ?? '',
    cup: input.cup?.trim() ?? '',
    bust: input.bust?.trim() ?? '',
    waist: input.waist?.trim() ?? '',
    hip: input.hip?.trim() ?? '',
    career_from: input.career_from?.trim() ?? '',
    career_to: careerTo,
    minnano_url: input.minnano_url?.trim() ?? '',
    avatar_path: input.avatar_path?.trim() ?? '',
    tags: serializeStringList(input.tags),
  };
}

export async function createDesktopActress(input: DesktopActressInput) {
  const data = actressData(input);
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.actress.create({
      data,
      select: actressFields,
    });
    await tx.assetLog.create({
      data: {
        actress_id: row.id,
        actress_name: row.name,
        action_type: 'CREATE',
        video_delta: row.video_count,
      },
    });
    return row;
  });
  return toDesktopActress(created);
}

export type ActressSyncBaseline = Pick<DesktopActress, 'video_count' | 'embyIds'>;

export async function updateDesktopActress(id: number, input: DesktopActressInput, baseline: ActressSyncBaseline) {
  const data = actressData(input);
  const updated = await prisma.$transaction(async (tx) => {
    const before = await tx.actress.findUnique({ where: { id }, select: { video_count: true, emby_id: true } });
    if (!before) {
      throw new Error('演员不存在。');
    }

    if (before.video_count !== baseline.video_count ||
      JSON.stringify(normalizeEmbyIdList(before.emby_id)) !== JSON.stringify(baseline.embyIds)) {
      throw new Error('影片数量或 Emby ID 已发生变化，请返回列表重新打开演员资料后再保存。');
    }
    const videoCountIncreased = input.video_count > before.video_count;
    const row = await tx.actress.update({
      where: { id },
      data: {
        ...data,
        ...(videoCountIncreased ? { asset_updated_at: new Date() } : {}),
      },
      select: actressFields,
    });

    const delta = row.video_count - before.video_count;
    if (delta !== 0) {
      await tx.assetLog.create({
        data: {
          actress_id: id,
          actress_name: row.name,
          action_type: 'MANUAL_UPDATE',
          video_delta: delta,
        },
      });
    }
    return row;
  });

  return toDesktopActress(updated);
}

export async function scanDesktopTierStorage(tierId: number, rawPath: string) {
  const tier = await prisma.tier.findUnique({ where: { id: tierId }, select: { id: true } });
  if (!tier) {
    throw new Error('分类不存在。');
  }
  const resolvedPath = resolveStoragePath(rawPath);
  const folders = await listChildDirectoryNames(resolvedPath);
  return { resolvedPath, folders };
}

export async function deleteDesktopActress(id: number) {
  await prisma.$transaction(async (tx) => {
    const found = await tx.actress.findUnique({ where: { id }, select: { name: true, video_count: true } });
    if (!found) {
      throw new Error('演员不存在。');
    }

    await tx.actress.delete({ where: { id } });
    await tx.assetLog.create({
      data: {
        actress_id: id,
        actress_name: found.name,
        action_type: 'DELETE',
        video_delta: -found.video_count,
      },
    });
  });
}
