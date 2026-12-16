import { prisma } from './prismaClient';
import {
  createDesktopTaskId,
  isDesktopTaskCancelRequested,
  runDesktopTask,
  setDesktopTaskState,
  type StorageImportSummary,
  type TaskActivityEvent,
} from './desktopTaskStore';
import { normalizeStorageImportName } from './textNormalize';

type StorageImportStats = {
  scannedFolders: number;
  validNames: number;
  created: number;
  existingCurrent: number;
  existingOther: number;
  skippedEmpty: number;
  skippedDuplicate: number;
  error: number;
};

function createImportEvent(
  taskId: string,
  index: number,
  subjectName: string,
  result: TaskActivityEvent['result'],
  detail: string,
  subjectId?: number,
  action = '导入演员',
): TaskActivityEvent {
  return {
    id: `${taskId}-${index}`,
    index,
    timestamp: new Date().toISOString(),
    subjectName,
    subjectId,
    actressId: subjectId,
    name: subjectName,
    action,
    result,
    detail,
    retryable: false,
  };
}

function buildStorageImportSummary(stats: StorageImportStats): StorageImportSummary {
  return {
    total: stats.scannedFolders,
    scannedFolders: stats.scannedFolders,
    validNames: stats.validNames,
    created: stats.created,
    skippedExisting: stats.existingCurrent + stats.existingOther,
    existingCurrent: stats.existingCurrent,
    existingOther: stats.existingOther,
    skippedEmpty: stats.skippedEmpty,
    skippedDuplicate: stats.skippedDuplicate,
    error: stats.error,
  };
}

// Actors and their creation logs must commit together. RETURNING order is not guaranteed.
async function insertActors(tierId: number, names: string[]) {
  return prisma.$transaction(async (tx) => {
    const rows = await tx.actress.createManyAndReturn({
      data: names.map((name) => ({ name, tierId, video_count: 0, emby_id: '[]' })),
      select: { id: true, name: true },
    });
    if (rows.length !== names.length) throw new Error('新增演员数与预期不符');
    const logs = await tx.assetLog.createMany({
      data: rows.map((row) => ({
        actress_id: row.id, actress_name: row.name, action_type: 'CREATE', video_delta: 0,
      })),
    });
    if (logs.count !== rows.length) throw new Error('演员创建日志不完整');
    return new Map(rows.map((row) => [row.name, row.id]));
  });
}

export function startDesktopStorageImportTask(tierId: number, folderNames: string[]) {
  const taskId = createDesktopTaskId();
  const startedAt = new Date().toISOString();
  setDesktopTaskState(taskId, {
    taskId,
    kind: 'storage-import',
    title: '批量导入演员',
    progress: 0,
    total: folderNames.length,
    status: 'starting',
    startedAt,
    events: [],
  });

  void runDesktopTask(taskId, async () => {
    const tier = await prisma.tier.findUnique({ where: { id: tierId }, select: { name: true } });
    if (!tier) throw new Error('分类不存在');

    const scope = `${tier.name} 分类`;
    const hasCandidateNames = folderNames.some((name) => name.trim().length > 0);
    const existingRows =
      hasCandidateNames
        ? await prisma.actress.findMany({
            select: { name: true, tierId: true, tier: { select: { name: true } } },
            orderBy: { id: 'asc' },
          })
        : [];
    const existingByExactName = new Map(existingRows.map((row) => [row.name, row]));
    const existingByNormalizedName = new Map<string, (typeof existingRows)[number]>();
    for (const row of existingRows) {
      const normalizedName = normalizeStorageImportName(row.name);
      if (!existingByNormalizedName.has(normalizedName)) existingByNormalizedName.set(normalizedName, row);
    }
    const seenNames = new Set<string>();
    const events: TaskActivityEvent[] = [];
    const stats: StorageImportStats = {
      scannedFolders: folderNames.length,
      validNames: 0,
      created: 0,
      existingCurrent: 0,
      existingOther: 0,
      skippedEmpty: 0,
      skippedDuplicate: 0,
      error: 0,
    };

    const flush = (progress: number, status = 'processing') => {
      const last = events[events.length - 1];
      setDesktopTaskState(taskId, {
        taskId, kind: 'storage-import', title: '批量导入演员', scope, progress,
        total: folderNames.length, status, startedAt, events,
        finishedAt: status === 'processing' ? undefined : new Date().toISOString(),
        currentItem: folderNames[progress - 1],
        lastProcessedItem: last && {
          name: last.subjectName, detail: last.detail,
          result: last.result === 'error' ? 'error' : last.result === 'skipped' ? 'skipped' : 'success',
        },
        summary: buildStorageImportSummary(stats),
      });
    };

    const batchSize = 50;
    flush(0);
    for (let offset = 0; offset < folderNames.length; offset += batchSize) {
      if (isDesktopTaskCancelRequested(taskId)) {
        flush(offset, 'completed:cancelled');
        return;
      }
      const pending: { index: number; name: string }[] = [];
      const batchEvents: TaskActivityEvent[] = [];
      const end = Math.min(offset + batchSize, folderNames.length);
      for (let i = offset; i < end; i++) {
        const name = folderNames[i].trim();
        if (!name) {
          stats.skippedEmpty++;
          continue;
        }
        const normalized = normalizeStorageImportName(name);
        if (seenNames.has(normalized)) {
          stats.skippedDuplicate++;
          continue;
        }
        seenNames.add(normalized);
        stats.validNames++;
        const existing = existingByExactName.get(name) ?? existingByNormalizedName.get(normalized);
        if (!existing) {
          pending.push({ index: i + 1, name });
        } else if (existing.tierId === tierId) {
          stats.existingCurrent++;
        } else {
          stats.existingOther++;
          batchEvents.push(createImportEvent(
            taskId, i + 1, name, 'skipped', `已存在于 ${existing.tier.name} 分类`, undefined, '存在于其他分类',
          ));
        }
      }

      // A single bad name or failing log must not prevent other rows from importing.
      const save = async (items: typeof pending): Promise<void> => {
        if (!items.length) return;
        let ids: Map<string, number>;
        try {
          ids = await insertActors(tierId, items.map(({ name }) => name));
        } catch (error) {
          if (items.length > 1) {
            const middle = Math.floor(items.length / 2);
            await save(items.slice(0, middle));
            await save(items.slice(middle));
            return;
          }
          const [{ name, index }] = items;
          stats.error++;
          batchEvents.push(createImportEvent(
            taskId, index, name, 'error', error instanceof Error ? error.message : '数据库写入失败', undefined, '写入失败',
          ));
          return;
        }
        stats.created += items.length;
        for (const { name, index } of items) {
          const id = ids.get(name);
          batchEvents.push(createImportEvent(
            taskId, index, name, 'created', `已新增到 ${tier.name} 分类，演员 ID #${id}`, id, '新增演员',
          ));
        }
      };
      await save(pending);
      events.push(...batchEvents.sort((a, b) => a.index - b.index));
      flush(end);
    }
    flush(folderNames.length, 'completed');
  });

  return { taskId };
}
