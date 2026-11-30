import {
  createDesktopTaskId,
  desktopTasks,
  getDesktopTaskState,
  isDesktopTaskTerminal,
  isDesktopTaskCancelRequested,
  requestCancelDesktopTask,
  setDesktopTaskState,
  taskPhaseFromStatus,
} from '../../apps/desktop/core/desktopTaskStore';

describe('desktop task store', () => {
  beforeEach(() => desktopTasks.clear());
  afterEach(() => desktopTasks.clear());

  it('uses explicit phases for legacy status details', () => {
    expect(taskPhaseFromStatus('starting')).toBe('queued');
    expect(taskPhaseFromStatus('processing (2 successful)')).toBe('running');
    expect(taskPhaseFromStatus('completed:cancelled')).toBe('cancelled');
    expect(taskPhaseFromStatus('completed (2 successful)')).toBe('completed');
    expect(taskPhaseFromStatus('error:tier_not_found')).toBe('failed');

    const state = setDesktopTaskState('failed-task', { progress: 0, total: 1, status: 'error:network' });
    expect(state.phase).toBe('failed');
    expect(isDesktopTaskTerminal(state)).toBe(true);
  });

  it('can return only newly appended events while preserving the full task history', () => {
    const events = [1, 2].map((id) => ({
      actressId: id, name: 'Artist', result: 'success' as const, oldCount: 0, newCount: 1, delta: 1, detail: '',
    }));
    setDesktopTaskState('sync', { progress: 4, total: 5, status: 'processing', events });
    expect(getDesktopTaskState('sync', 1)).toMatchObject({ progress: 4, events: [events[1]] });
    expect(getDesktopTaskState('sync', 2)).toMatchObject({ progress: 4, events: [] });
    expect(getDesktopTaskState('sync')?.events).toEqual(events);
  });

  it('uses collision-resistant task ids', () => {
    expect(createDesktopTaskId()).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  });

  it('keeps at most one hundred finished tasks', () => {
    for (let index = 0; index < 105; index += 1) {
      setDesktopTaskState(`task-${index}`, { progress: 1, total: 1, status: 'completed' });
    }

    expect(desktopTasks.size).toBe(100);
    expect(getDesktopTaskState('task-0')).toBeNull();
    expect(getDesktopTaskState('task-104')?.phase).toBe('completed');
  });

  it('retains the finished history when there are active tasks', () => {
    for (let index = 0; index < 100; index += 1) {
      setDesktopTaskState(`task-${index}`, { progress: 1, total: 1, status: 'completed' });
    }
    setDesktopTaskState('active', { progress: 0, total: 1, status: 'processing' });

    expect(getDesktopTaskState('task-0')?.phase).toBe('completed');
    expect(desktopTasks.size).toBe(101);
  });

  it('keeps a long-running task when it finishes after the newer tasks', () => {
    setDesktopTaskState('long-running', { progress: 0, total: 1, status: 'processing' });
    for (let index = 0; index < 100; index += 1) {
      setDesktopTaskState(`task-${index}`, { progress: 1, total: 1, status: 'completed' });
    }
    setDesktopTaskState('long-running', { progress: 1, total: 1, status: 'completed' });

    expect(getDesktopTaskState('long-running')?.phase).toBe('completed');
    expect(getDesktopTaskState('task-0')).toBeNull();
  });

  it('only records cancellation requests for active tasks', () => {
    setDesktopTaskState('finished', { progress: 1, total: 1, status: 'completed' });
    requestCancelDesktopTask('finished');
    requestCancelDesktopTask('unknown');

    expect(isDesktopTaskCancelRequested('finished')).toBe(false);
    expect(isDesktopTaskCancelRequested('unknown')).toBe(false);
  });
});
