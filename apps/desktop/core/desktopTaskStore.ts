import { randomUUID } from 'node:crypto';

export type TierSyncLogEvent = {
  id?: string;
  index?: number;
  timestamp?: string;
  actressId: number;
  subjectId?: number;
  subjectName?: string;
  name: string;
  action?: string;
  result: 'success' | 'skipped' | 'error';
  before?: number | string | null;
  after?: number | string | null;
  oldCount: number | null;
  newCount: number | null;
  delta: number | null;
  detail: string;
  retryable?: boolean;
};

export type TierSyncSummary = {
  total: number;
  success: number;
  skipped: number;
  error: number;
  netDelta: number;
  increasedTotal: number;
  decreasedAbsTotal: number;
  changedCount: number;
  unchangedCount: number;
};

export type StorageImportSummary = {
  total: number;
  scannedFolders: number;
  validNames: number;
  created: number;
  skippedExisting: number;
  existingCurrent: number;
  existingOther: number;
  skippedEmpty: number;
  skippedDuplicate: number;
  error: number;
};

export type EmbyIdSyncSummary = {
  total: number;
  existingEmbyId: number;
  bound: number;
  notFound: number;
  error: number;
};

export type TaskSummary = Partial<TierSyncSummary & StorageImportSummary & EmbyIdSyncSummary> &
  Record<string, number | undefined>;

export type TaskActivityEvent = {
  id: string;
  index: number;
  timestamp: string;
  subjectName: string;
  subjectId?: number;
  actressId?: number;
  name?: string;
  action: string;
  result: 'created' | 'updated' | 'unchanged' | 'success' | 'skipped' | 'error';
  before?: number | string | null;
  after?: number | string | null;
  oldCount?: number | null;
  newCount?: number | null;
  delta?: number | null;
  detail: string;
  retryable?: boolean;
};

export type TaskPhase = 'queued' | 'running' | 'completed' | 'cancelled' | 'failed';

export type TaskState = {
  taskId?: string;
  kind?: 'storage-import' | 'video-count-sync' | 'emby-id-sync' | 'database-change' | 'storage-scan';
  title?: string;
  scope?: string;
  progress: number;
  total: number;
  phase: TaskPhase;
  status: string;
  startedAt?: string;
  finishedAt?: string;
  currentItem?: string;
  lastProcessedItem?: {
    name: string;
    result: 'success' | 'skipped' | 'error';
    detail: string;
  };
  // Task producers append to the published log; IPC copies it from the requested cursor.
  events?: ReadonlyArray<TierSyncLogEvent | TaskActivityEvent>;
  summary?: TaskSummary;
};

export type TaskStateInput = Omit<TaskState, 'phase'> & { phase?: TaskPhase };

const MAX_RETAINED_TASKS = 100;

const globalTasks = globalThis as typeof globalThis & {
  __JATLAS_DESKTOP_SYNC_TASKS__?: Map<string, TaskState>;
};

export const desktopTasks: Map<string, TaskState> =
  globalTasks.__JATLAS_DESKTOP_SYNC_TASKS__ ?? (globalTasks.__JATLAS_DESKTOP_SYNC_TASKS__ = new Map());

const cancelRequested = new Set<string>();

export function requestCancelDesktopTask(taskId: string) {
  const task = getDesktopTaskState(taskId);
  if (task && !isDesktopTaskTerminal(task)) cancelRequested.add(taskId);
}

export function isDesktopTaskCancelRequested(taskId: string) {
  return cancelRequested.has(taskId);
}

export function clearDesktopTaskCancel(taskId: string) {
  cancelRequested.delete(taskId);
}

export function createDesktopTaskId() {
  return randomUUID();
}

export function taskPhaseFromStatus(status: string): TaskPhase {
  if (status === 'starting') return 'queued';
  if (status === 'completed:cancelled') return 'cancelled';
  if (status.startsWith('completed')) return 'completed';
  if (status.startsWith('error:')) return 'failed';
  return 'running';
}

export function isDesktopTaskTerminal(task: Pick<TaskState, 'phase'>) {
  return task.phase === 'completed' || task.phase === 'cancelled' || task.phase === 'failed';
}

function pruneDesktopTasks() {
  if (desktopTasks.size <= MAX_RETAINED_TASKS) return;
  const terminalTaskIds: string[] = [];
  for (const [taskId, task] of desktopTasks) {
    if (isDesktopTaskTerminal(task)) terminalTaskIds.push(taskId);
  }
  for (const taskId of terminalTaskIds.slice(0, Math.max(0, terminalTaskIds.length - MAX_RETAINED_TASKS))) {
    desktopTasks.delete(taskId);
    clearDesktopTaskCancel(taskId);
  }
}

export function setDesktopTaskState(taskId: string, input: TaskStateInput) {
  const task = { ...input, phase: input.phase ?? taskPhaseFromStatus(input.status) } satisfies TaskState;
  const previous = desktopTasks.get(taskId);
  if (previous && !isDesktopTaskTerminal(previous) && isDesktopTaskTerminal(task)) {
    // Keep terminal tasks in completion order, including those that started much earlier.
    desktopTasks.delete(taskId);
  }
  desktopTasks.set(taskId, task);
  if (isDesktopTaskTerminal(task)) pruneDesktopTasks();
  return task;
}

export function getDesktopTaskState(taskId: string, afterEventCount?: number) {
  const task = desktopTasks.get(taskId);
  if (!task) return null;
  if (!task.phase) {
    task.phase = taskPhaseFromStatus(task.status);
  }
  if (afterEventCount !== undefined && Number.isSafeInteger(afterEventCount) && afterEventCount >= 0) {
    return { ...task, events: task.events?.slice(afterEventCount) ?? [] };
  }
  return task;
}

export async function runDesktopTask(taskId: string, run: () => Promise<void>) {
  try {
    await run();
  } catch (error) {
    const task = getDesktopTaskState(taskId);
    if (task && !isDesktopTaskTerminal(task)) {
      const detail = error instanceof Error ? error.message : '任务执行失败';
      setDesktopTaskState(taskId, {
        ...task,
        phase: 'failed',
        status: `error:${detail}`,
        finishedAt: new Date().toISOString(),
      });
    } else {
      console.error('后台任务完成后发生错误', error);
    }
  } finally {
    clearDesktopTaskCancel(taskId);
  }
}
