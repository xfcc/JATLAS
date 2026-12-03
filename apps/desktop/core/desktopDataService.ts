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
    throw new Error('Tier name is required');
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
      throw new Error('Tier name is required');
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
      throw new Error('Cannot delete tier: reassign or remove actresses first.');
    }
    throw e;
  }
}

export async function getDesktopDashboardStats(): Promise<DesktopDashboardStats> {
  const actresses = await prisma.actress.findMany({
    select: {
      video_count: true,
      career_to: true,
      emby_id: true,
      asset_updated_at: true,
      tier: {
        select: {
          id: true,
          video_limit: true,
          name: true,
        },
      },
    },
  });

  const metricFilters = assetActressMetricFilters();
  const totalCount = actresses.length;
  const activeCount = actresses.filter(metricFilters.active).length;
  const retiredCount = totalCount - activeCount;
  const totalAssets = actresses.reduce((sum, a) => sum + a.video_count, 0);

  const overLimitActresses = actresses.filter(metricFilters['over-limit']);
  const overloadedAssets = overLimitActresses
    .reduce((sum, a) => sum + (a.video_count - (a.tier.video_limit ?? 0)), 0);

  const pendingEmbyLink = actresses.filter((a) => normalizeEmbyIdList(a.emby_id).length === 0).length;
  const pendingManagement = overLimitActresses.length;
  const pendingUpdate = actresses.filter(metricFilters.stale).length;

  const tierDistribution = new Map<number, { name: string; count: number; total_video_count: number }>();
  for (const actress of actresses) {
    const { id, name } = actress.tier;
    const summary = tierDistribution.get(id) ?? { name, count: 0, total_video_count: 0 };
    summary.count++;
    summary.total_video_count += actress.video_count;
    tierDistribution.set(id, summary);
  }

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
  const firstMonth = new Date(now.getFullYear(), now.getMonth() - 5, 1);
  const logs = await prisma.assetLog.findMany({
    // SQLite stores some legacy timestamps as text. The buckets below enforce the upper bound.
    where: { created_at: { gte: firstMonth }, action_type: { in: ['CREATE', 'UPDATE'] } },
    select: { created_at: true, action_type: true, video_delta: true },
  });

  const monthKey = (date: Date) => date.getFullYear() * 12 + date.getMonth();
  const monthMap = new Map<number, DesktopAssetLogChartRow>();
  for (let i = 5; i >= 0; i--) {
    const month = new Date(now.getFullYear(), now.getMonth() - i, 1);
    monthMap.set(monthKey(month), {
      name: String(month.getMonth() + 1),
      '资产入库': 0,
      '资产出库': 0,
      '收录扩张': 0,
    });
  }

  for (const log of logs) {
    const entry = monthMap.get(monthKey(log.created_at));
    if (!entry) continue;

    if (log.action_type === 'CREATE') {
      entry['收录扩张'] += 1;
    } else if (log.action_type === 'UPDATE') {
      if (log.video_delta > 0) {
        entry['资产入库'] += log.video_delta;
      } else {
        entry['资产出库'] += Math.abs(log.video_delta);
      }
    }
  }

  return [...monthMap.values()];
}

const actressWithTier = { tier: { select: { name: true, video_limit: true } } } satisfies Prisma.ActressInclude;

function toDesktopActress(row: Prisma.ActressGetPayload<{ include: typeof actressWithTier }>): DesktopActress {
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

export async function getDesktopActresses(query?: string, tierId?: number, metric?: AssetActressMetric) {
  const name = query?.trim();
  const rows = await prisma.actress.findMany({
    where: { tierId, ...(name ? { name: { contains: name } } : {}) },
    include: actressWithTier,
    orderBy: { id: 'asc' },
  });
  const matchingRows = metric === undefined ? rows : rows.filter(assetActressMetricFilters()[metric]);
  return matchingRows.map(toDesktopActress);
}

export async function createDesktopActress(input: DesktopActressInput) {
  const careerTo = input.career_to?.trim() ?? '';
  const created = await prisma.$transaction(async (tx) => {
    const row = await tx.actress.create({
      data: {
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
      },
      include: { tier: true },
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

export async function updateDesktopActress(id: number, input: DesktopActressInput) {
  const careerTo = input.career_to?.trim() ?? '';
  const updated = await prisma.$transaction(async (tx) => {
    const before = await tx.actress.findUnique({ where: { id } });
    if (!before) {
      throw new Error('Actress not found');
    }

    const videoCountIncreased = input.video_count > before.video_count;
    const row = await tx.actress.update({
      where: { id },
      data: {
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
        ...(videoCountIncreased ? { asset_updated_at: new Date() } : {}),
      },
      include: { tier: true },
    });

    const delta = row.video_count - before.video_count;
    if (delta !== 0) {
      await tx.assetLog.create({
        data: {
          actress_id: id,
          actress_name: row.name,
          action_type: 'UPDATE',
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
    throw new Error('Tier not found');
  }
  const resolvedPath = resolveStoragePath(rawPath);
  const folders = await listChildDirectoryNames(resolvedPath);
  return { resolvedPath, folders };
}

export async function deleteDesktopActress(id: number) {
  await prisma.$transaction(async (tx) => {
    const found = await tx.actress.findUnique({ where: { id } });
    if (!found) {
      throw new Error('Actress not found');
    }

    await tx.actress.delete({ where: { id } });
    await tx.assetLog.create({
      data: {
        actress_id: found.id,
        actress_name: found.name,
        action_type: 'DELETE',
        video_delta: -found.video_count,
      },
    });
  });
}
