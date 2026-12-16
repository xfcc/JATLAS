import { getRetryableSyncTask, trackDesktopTask } from '../../apps/desktop/renderer/src/taskTracking';
import type { TaskState } from '../../apps/desktop/core/desktopTaskStore';

const completed: TaskState = { phase: 'completed', status: 'completed', progress: 1, total: 1 };
const failedEvent = {
  actressId: 42, name: 'Example', result: 'error' as const, oldCount: null, newCount: null, delta: null, detail: 'Failed',
};

describe('desktop task tracking', () => {
  afterEach(() => jest.useRealTimers());

  it('waits for the current request before polling again', async () => {
    jest.useFakeTimers();
    let resolveFirst!: (task: TaskState) => void;
    const snapshots: Array<TaskState | null> = [];
    const poll = jest.fn()
      .mockImplementationOnce(() => new Promise<TaskState>((resolve) => { resolveFirst = resolve; }))
      .mockResolvedValue(completed);
    trackDesktopTask(poll, (task) => snapshots.push(task), () => {});
    await jest.advanceTimersByTimeAsync(900);
    expect(poll).toHaveBeenCalledTimes(1);
    const running = { ...completed, phase: 'running' as const, status: 'processing' };
    resolveFirst(running);
    await jest.advanceTimersByTimeAsync(900);
    expect(snapshots).toEqual([running, completed]);
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('requests only new events using event count, keeping all events at completion', async () => {
    jest.useFakeTimers();
    const running = { ...completed, progress: 4, total: 6, phase: 'running' as const, status: 'processing' };
    const finalEvent = { ...failedEvent, actressId: 43 };
    const poll = jest.fn()
      .mockResolvedValueOnce({ ...running, events: [failedEvent] })
      .mockResolvedValueOnce({ ...running, progress: 5, events: [] })
      .mockResolvedValueOnce({ ...completed, progress: 6, total: 6, events: [finalEvent] });
    const receive = jest.fn();
    trackDesktopTask(poll, receive, () => {});
    await jest.advanceTimersByTimeAsync(900);

    expect(poll.mock.calls).toEqual([[0], [1], [1]]);
    expect(receive.mock.lastCall?.[0].events).toEqual([failedEvent, finalEvent]);
  });

  it('skips unchanged progress ticks but always delivers the terminal state', async () => {
    jest.useFakeTimers();
    const running = { ...completed, phase: 'running' as const, status: 'processing', events: [] };
    const poll = jest.fn().mockResolvedValueOnce(running).mockResolvedValueOnce(running).mockResolvedValueOnce(completed);
    const receive = jest.fn();
    trackDesktopTask(poll, receive, () => {});
    await jest.advanceTimersByTimeAsync(900);
    expect(receive.mock.calls).toEqual([[running], [completed]]);
  });

  it('ignores responses received after tracking has been stopped', async () => {
    let resolve!: (task: TaskState) => void;
    const received = jest.fn();
    const stop = trackDesktopTask(
      () => new Promise<TaskState>((complete) => { resolve = complete; }),
      received,
      () => {},
    );
    stop();
    resolve(completed);
    await Promise.resolve();
    expect(received).not.toHaveBeenCalled();
  });

  it('offers retries only for actor sync failures that have an actor id', () => {
    const task = { ...completed, events: [failedEvent, failedEvent, { ...failedEvent, retryable: false, actressId: 43 }] };
    expect(getRetryableSyncTask({ ...task, kind: 'storage-import' })).toBeNull();
    expect(getRetryableSyncTask({ ...task, phase: 'running', kind: 'emby-id-sync' })).toBeNull();
    expect(getRetryableSyncTask({ ...task, kind: 'emby-id-sync' })).toEqual({ kind: 'emby-id-sync', ids: [42] });
    expect(getRetryableSyncTask({ ...task, kind: 'video-count-sync' })).toEqual({ kind: 'video-count-sync', ids: [42] });
  });
});
