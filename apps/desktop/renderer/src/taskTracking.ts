import type { TaskState } from '../../core/desktopTaskStore';

export function isTaskTerminal(task: TaskState) {
  return task.phase === 'completed' || task.phase === 'cancelled' || task.phase === 'failed';
}

export function trackDesktopTask(
  fetchTask: (afterEventCount: number) => Promise<TaskState | null>,
  onSnapshot: (task: TaskState | null) => void,
  onError: (error: unknown) => void,
) {
  let events: NonNullable<TaskState['events']> = [];
  let previous: TaskState | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    stopped = true;
    clearTimeout(timer);
  };
  const tick = async () => {
    let task: TaskState | null;
    try {
      task = await fetchTask(events.length);
    } catch (error) {
      if (!stopped) onError(error);
      return;
    }
    if (stopped) return;
    if (task?.events?.length) events = events.concat(task.events);
    // Emby can take several polls per request. Idle ticks need no React update.
    if (!task || !previous || task.events?.length || isTaskTerminal(task) ||
        task.progress !== previous.progress || task.total !== previous.total ||
        task.phase !== previous.phase || task.status !== previous.status || task.scope !== previous.scope) {
      onSnapshot(task?.events ? { ...task, events } : task);
      previous = task ?? undefined;
    }
    if (!stopped && task && !isTaskTerminal(task)) timer = setTimeout(() => void tick(), 450);
  };
  void tick();
  return stop;
}

export function getRetryableSyncTask(task: TaskState | null) {
  if (!task || !isTaskTerminal(task)) return null;
  const { kind } = task;
  if (kind !== 'emby-id-sync' && kind !== 'video-count-sync') return null;
  const ids = [...new Set((task.events ?? [])
    .filter((event) => event.result === 'error' && event.retryable !== false)
    .map((event) => event.actressId)
    .filter((id): id is number => typeof id === 'number'))];
  return ids.length === 0 ? null : { kind, ids };
}
