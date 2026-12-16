import { fetchActressCountFromEmby, fetchEmbyIdsByName } from './embyApi';
import { normalizeEmbyIdList, toEmbyIdJson } from './embyIdJsonDesktop';
import { prisma } from './prismaClient';
import {
  createDesktopTaskId,
  isDesktopTaskCancelRequested,
  runDesktopTask,
  setDesktopTaskState,
  type EmbyIdSyncSummary,
  type TaskActivityEvent,
  type TierSyncLogEvent,
  type TierSyncSummary,
} from './desktopTaskStore';

const syncFields = { id: true, name: true, video_count: true, emby_id: true } as const;
type SyncRow = { id: number; name: string; video_count: number; emby_id: string };

// Read only the current batch. Preserve selection order and report missing IDs individually.
async function* selectedRows<T extends SyncRow>(
  ids: number[], load: (batch: number[]) => Promise<T[]>, taskId: string,
) {
  for (let start = 0; start < ids.length; start += 200) {
    if (isDesktopTaskCancelRequested(taskId)) return;
    const batch = ids.slice(start, start + 200);
    const rows = new Map((await load(batch)).map((row) => [row.id, row]));
    for (const id of batch) {
      if (isDesktopTaskCancelRequested(taskId)) return;
      yield { id, row: rows.get(id) };
    }
  }
}

async function updateSyncedVideoCount(actress: SyncRow, newCount: number) {
  const videoDelta = newCount - actress.video_count;
  if (videoDelta === 0) return videoDelta;

  await prisma.$transaction(async (tx) => {
    // Discard stale results if another action changed the source data during the Emby request.
    await tx.actress.update({
      where: { id: actress.id, name: actress.name, video_count: actress.video_count, emby_id: actress.emby_id },
      data: {
        video_count: newCount,
        ...(videoDelta > 0 ? { asset_updated_at: new Date() } : {}),
      },
    });
    await tx.assetLog.create({
      data: {
        actress_id: actress.id,
        actress_name: actress.name,
        action_type: 'UPDATE',
        video_delta: videoDelta,
      },
    });
  });
  return videoDelta;
}

function buildTierSummary(events: TierSyncLogEvent[]): TierSyncSummary {
  let success = 0;
  let skipped = 0;
  let error = 0;
  let netDelta = 0;
  let increasedTotal = 0;
  let decreasedAbsTotal = 0;
  let changedCount = 0;
  let unchangedCount = 0;

  for (const e of events) {
    if (e.result === 'skipped') skipped++;
    else if (e.result === 'error') error++;
    else if (e.result === 'success') {
      success++;
      if (e.delta === null) continue;
      netDelta += e.delta;
      if (e.delta > 0) increasedTotal += e.delta;
      if (e.delta < 0) decreasedAbsTotal += -e.delta;
      if (e.delta !== 0) changedCount++;
      else unchangedCount++;
    }
  }

  return {
    total: events.length,
    success,
    skipped,
    error,
    netDelta,
    increasedTotal,
    decreasedAbsTotal,
    changedCount,
    unchangedCount,
  };
}

export function startDesktopSyncEmbyIdsTask(actressIds: number[]) {
  const taskId = createDesktopTaskId();
  const startedAt = new Date().toISOString();
  const title = '批量补全 Emby ID';
  const summary: EmbyIdSyncSummary = {
    total: actressIds.length,
    existingEmbyId: 0,
    bound: 0,
    notFound: 0,
    error: 0,
  };
  const events: TaskActivityEvent[] = [];
  let scope: string | undefined;
  let scopeTierId: number | null = null;

  const flush = (
    done: number,
    last?: { name: string; result: 'success' | 'skipped' | 'error'; detail: string },
    status = 'processing',
    finishedAt?: string,
  ) => {
    setDesktopTaskState(taskId, {
      taskId,
      kind: 'emby-id-sync',
      title,
      scope,
      progress: done,
      total: actressIds.length,
      status,
      startedAt,
      finishedAt,
      currentItem: last?.name,
      events,
      lastProcessedItem: last,
      summary: { ...summary, total: done },
    });
  };

  const updateScope = (actress: { tierId: number; tier?: { name: string } | null }) => {
    if (!actress.tier) return;
    if (scopeTierId === null) {
      scopeTierId = actress.tierId;
      scope = `${actress.tier.name} 分类`;
      return;
    }
    if (scopeTierId !== actress.tierId) {
      scope = '多分类';
    }
  };

  const pushEvent = (
    index: number,
    actressId: number,
    subjectName: string,
    action: string,
    result: TaskActivityEvent['result'],
    detail: string,
  ) => {
    events.push({
      id: `${taskId}-${index}`,
      index,
      timestamp: new Date().toISOString(),
      actressId,
      subjectId: actressId,
      subjectName,
      name: subjectName,
      action,
      result,
      detail,
    });
  };

  flush(0);

  void runDesktopTask(taskId, async () => {
    const rows = selectedRows(actressIds, (batch) => prisma.actress.findMany({
      where: { id: { in: batch } },
      select: { ...syncFields, tierId: true, tier: { select: { name: true } } },
    }), taskId);
    let done = 0;
    for await (const { id: actressId, row: actress } of rows) {
      done++;
      let subjectName = `ID: ${actressId}`;
      try {
        if (!actress) {
          summary.error++;
          pushEvent(done, actressId, subjectName, '同步失败', 'error', '演员不存在');
          flush(done, { name: subjectName, result: 'error', detail: '演员不存在' });
          continue;
        }
        subjectName = actress.name;
        updateScope(actress);

        const actressEmbyIds = normalizeEmbyIdList(actress.emby_id);
        if (actressEmbyIds.length > 0) {
          summary.existingEmbyId++;
          flush(done, { name: actress.name, result: 'skipped', detail: '已存在 Emby ID，已跳过' });
          continue;
        }

        const ids = await fetchEmbyIdsByName(actress.name);
        if (ids.length === 0) {
          summary.notFound++;
          pushEvent(done, actress.id, actress.name, 'Emby 未找到', 'skipped', '按演员名未找到匹配');
          flush(done, { name: actress.name, result: 'skipped', detail: '按演员名未找到匹配' });
          continue;
        }

        await prisma.actress.update({
          where: { id: actress.id, name: actress.name, emby_id: actress.emby_id },
          data: { emby_id: toEmbyIdJson(ids) },
        });
        summary.bound++;
        const detail = `已绑定 ${ids.length} 个 ID`;
        pushEvent(done, actress.id, actress.name, '新增绑定', 'updated', detail);
        flush(done, { name: actress.name, result: 'success', detail });
      } catch (e) {
        const detail = e instanceof Error ? e.message : '数据库或 Emby 请求失败';
        summary.error++;
        pushEvent(done, actressId, subjectName, '同步失败', 'error', detail);
        flush(done, { name: subjectName, result: 'error', detail });
      }
    }

    if (done < actressIds.length) {
      flush(done, undefined, 'completed:cancelled', new Date().toISOString());
      return;
    }
    flush(actressIds.length, undefined, 'completed', new Date().toISOString());
  });

  return { taskId };
}

export function startDesktopSyncMovieCountsTask(actressIds: number[]) {
  return startVideoSync(actressIds);
}

export function startDesktopTierVideoCountSyncTask(tierId: number) {
  return startVideoSync(tierId);
}

function startVideoSync(source: number[] | number) {
  const taskId = createDesktopTaskId();
  const startedAt = new Date().toISOString();
  const title = Array.isArray(source) && source.length === 1 ? '刷新影片数量' : '批量刷新影片数量';
  const events: TierSyncLogEvent[] = [];
  let scope: string | undefined;
  let total = Array.isArray(source) ? source.length : 0;

  const flush = (status: string, last?: TierSyncLogEvent, finishedAt?: string) => {
    setDesktopTaskState(taskId, {
      taskId, kind: 'video-count-sync', title, scope, progress: events.length, total,
      status, startedAt, finishedAt, currentItem: last?.name, events,
      lastProcessedItem: last && { name: last.name, result: last.result, detail: last.detail },
      ...(finishedAt ? { summary: buildTierSummary(events) } : {}),
    });
  };

  flush('starting');
  void runDesktopTask(taskId, async () => {
    let rows: AsyncIterable<{ id: number; row?: SyncRow }> | Iterable<{ id: number; row: SyncRow }>;
    if (typeof source === 'number') {
      const tier = await prisma.tier.findUnique({ where: { id: source }, select: { name: true } });
      if (!tier) throw new Error('分类不存在');
      scope = `${tier.name} 分类`;
      const actresses = await prisma.actress.findMany({
        where: { tierId: source }, select: syncFields, orderBy: { id: 'asc' },
      });
      total = actresses.length;
      rows = actresses.map((row) => ({ id: row.id, row }));
    } else {
      rows = selectedRows(source, (batch) => prisma.actress.findMany({
        where: { id: { in: batch } }, select: syncFields,
      }), taskId);
    }
    flush('processing');
    for await (const { id, row } of rows) {
      if (isDesktopTaskCancelRequested(taskId)) break;
      const index = events.length + 1;
      const name = row?.name ?? `ID: ${id}`;
      if (Array.isArray(source) && total === 1) scope = name;
      let result: TierSyncLogEvent['result'];
      let detail: string;
      let after: number | null = null;
      let delta: number | null = null;
      try {
        if (!row) throw new Error('演员不存在');
        const ids = [...new Set(normalizeEmbyIdList(row.emby_id))];
        if (!ids.length) {
          result = 'skipped';
          detail = '未关联 Emby ID，已跳过';
        } else {
          const count = await fetchActressCountFromEmby(ids);
          delta = await updateSyncedVideoCount(row, count);
          after = count;
          result = 'success';
          detail = delta === 0 ? '库存无变化' : `已同步为 ${count} 部`;
        }
      } catch (error) {
        result = 'error';
        detail = error instanceof Error ? error.message : '同步失败';
      }
      const before = row?.video_count ?? null;
      const event = {
        id: `${taskId}-${index}`, index, timestamp: new Date().toISOString(),
        actressId: id, subjectId: id, subjectName: name, name, action: '刷新影片数量',
        result, detail, before, after, oldCount: before, newCount: after, delta,
      };
      events.push(event);
      flush('processing', event);
    }
    flush(events.length < total ? 'completed:cancelled' : 'completed', undefined, new Date().toISOString());
  });
  return { taskId };
}
