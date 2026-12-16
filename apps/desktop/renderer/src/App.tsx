import { actressPageSize, type ActressPage, type ActressPageRequest } from '../../shared/actressPage';
import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { DesktopBootstrapState } from '../../core/bootstrapService';
import type {
  DesktopActress,
  DesktopActressInput,
  DesktopAssetLogChartRow,
  DesktopDashboardStats,
  DesktopTier,
  DesktopTierInput,
} from '../../core/desktopDataService';
import type { DesktopRuntimeConfig } from '../../core/configService';
import type { TaskActivityEvent, TaskState } from '../../core/desktopTaskStore';
import type { AssetActressMetric } from '../../shared/assetActressMetrics';
import {
  formatActressCreatedSummaryText,
  formatActressDeletedSummaryText,
  formatActressUpdatedSummaryText,
  formatEmbyIdSyncSummaryText,
  formatRuntimeSettingsSummaryText,
  formatStorageScanSummaryText,
  formatStorageImportSummaryText,
  formatTierCreatedSummaryText,
  formatTierDeletedSummaryText,
  formatTierUpdatedSummaryText,
  formatVideoCountSyncSummaryText,
  getActressCreatedSnapshot,
  getActressDeletedSnapshot,
  getActressUpdateChanges,
  getRuntimeSettingsChanges,
  getStorageScanLogEntries,
  getTierCreatedSnapshot,
  getTierDeletedSnapshot,
  getTierUpdateChanges,
  type ActressLogEntry,
  type RuntimeSettingChange,
  type TierLogEntry,
} from './activityLogFormatting';
import { countPendingActressFields } from './actressDraft';
import { formatActressAge, formatActressCareerDuration } from '../../shared/actressProfileMetrics';
import { localImageSrc } from './avatarImage';
import {
  assetHealthLabel,
  getAssetHealthStatus,
  type ActressSortKey,
  type SortDirection,
} from '../../shared/assetHealth';
import { getBootstrapFailureMessage } from './bootstrapState';
import { ActivityLogPane } from './components/ActivityLogPane';
import { ActressEditorToolbar } from './components/ActressEditorToolbar';
import { ActressNameCell } from './components/ActressNameCell';
import { AssetsOverview } from './components/AssetsOverview';
import { IntroPage } from './components/IntroPage';
import { SettingsPage } from './components/SettingsPage';
import { assetActressMetricLabels, assetMetricCopy } from './metricCopy';
import { defaultLogPaneWidth, getSplitPaneWidths, workspaceSplitterWidth } from './splitPaneState';
import { getScannedFolders, type StorageScanSnapshot } from './storageScanState';
import { getRetryableSyncTask, isTaskTerminal, trackDesktopTask } from './taskTracking';
import { formatActivityTerminalLines, type ActivitySnapshot } from './activityTerminalFormatting';
import {
  desktopThemeAttribute,
  normalizeDesktopThemeMode,
  type DesktopThemeMode,
} from './terminalTheme';
import { buildAssetCategoryCards, parseTierLimitInput, workspaceTabs, type WorkspaceTab } from './workspaceNavigation';

type EditorView =
  | { kind: 'actress'; id: number | null; returnTierId?: number; returnMetric?: AssetActressMetric }
  | { kind: 'tier'; id: number | null }
  | { kind: 'tier-detail'; id: number }
  | { kind: 'asset-metric'; metric: AssetActressMetric }
  | null;


const initialDatabaseUrl = 'file:./jatlas-desktop.db';

function defaultDatabaseUrlFromConfigPath(configPath: string) {
  const normalized = configPath.replace(/\\/g, '/');
  const lastSlash = normalized.lastIndexOf('/');
  if (lastSlash < 0) {
    return initialDatabaseUrl;
  }
  return `file:${normalized.slice(0, lastSlash)}/jatlas-desktop.db`;
}

function databasePathFromUrl(databaseUrl: string) {
  return databaseUrl.startsWith('file:') ? databaseUrl.slice('file:'.length) : databaseUrl;
}

async function readDefaultDatabaseFile(configPath: string) {
  const defaultFile = await window.desktopApi.getDefaultDatabaseFile().catch(() => null);
  const databaseUrl = defaultFile?.databaseUrl ?? defaultDatabaseUrlFromConfigPath(configPath);
  return { databaseUrl, filePath: defaultFile?.filePath ?? databasePathFromUrl(databaseUrl) };
}

function parseCommaSeparatedValues(value: string) {
  return value
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function compactTierStoragePaths(paths: Record<string, string>) {
  const clean = Object.fromEntries(
    Object.entries(paths)
      .map(([key, value]) => [key, value.trim()] as const)
      .filter(([, value]) => value.length > 0),
  );
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function normalizeTaskEvent(event: NonNullable<TaskState['events']>[number], fallbackIndex: number): TaskActivityEvent {
  return {
    id: event.id ?? `${event.action ?? 'event'}-${fallbackIndex}`,
    index: event.index ?? fallbackIndex,
    timestamp: event.timestamp ?? new Date().toISOString(),
    subjectName: event.subjectName ?? event.name ?? `#${fallbackIndex}`,
    subjectId: event.subjectId ?? event.actressId,
    actressId: event.actressId,
    name: event.name,
    action: event.action ?? '处理',
    result: event.result,
    before: event.before ?? event.oldCount,
    after: event.after ?? event.newCount,
    oldCount: event.oldCount,
    newCount: event.newCount,
    delta: event.delta,
    detail: event.detail,
    retryable: event.retryable,
  };
}

const displayDateTime = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
});

function formatDisplayDateTime(value: string) {
  const time = Date.parse(value);
  return Number.isNaN(time) ? '-' : displayDateTime.format(time);
}

function sortIndicator(isActive: boolean, direction: SortDirection) {
  if (!isActive) return '↕';
  return direction === 'asc' ? '↑' : '↓';
}

function taskSummaryText(task: TaskState) {
  if (task.phase === 'failed') return task.status.replace(/^error:/, '');
  const summary = task.summary;
  if (!summary) return undefined;
  if (task.kind === 'storage-import') {
    return formatStorageImportSummaryText(summary, task.total);
  }
  if (task.kind === 'video-count-sync') {
    return formatVideoCountSyncSummaryText(summary, task.total);
  }
  if (task.kind === 'emby-id-sync') {
    return formatEmbyIdSyncSummaryText(summary, task.total);
  }
  return `已处理 ${task.progress} / ${task.total}。`;
}

function taskToActivitySnapshot(task: TaskState, fallbackId: string): ActivitySnapshot {
  return {
    activityId: task.taskId ?? fallbackId,
    kind: task.kind,
    title: task.title ?? '后台操作',
    scope: task.scope,
    status: task.status,
    progress: task.progress,
    total: task.total,
    summaryText: taskSummaryText(task),
    events: (task.events ?? []).map((event, index) => normalizeTaskEvent(event, index + 1)),
    startedAt: task.startedAt,
    finishedAt: task.finishedAt,
  };
}

function createSimpleActivity(
  title: string,
  detail: string,
  result: TaskActivityEvent['result'] = 'success',
  scope?: string,
): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const event: TaskActivityEvent = {
    id: `local-${timestamp}-${Math.random().toString(36).slice(2, 7)}`,
    index: 1,
    timestamp,
    subjectName: scope ?? title,
    action: title,
    result,
    detail,
  };
  return {
    activityId: event.id,
    title,
    scope,
    status: result === 'error' ? 'error:operation' : 'completed',
    progress: 1,
    total: 1,
    summaryText: detail,
    events: [event],
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createStorageScanActivity(folders: string[], resolvedPath: string, scope?: string): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const entries = getStorageScanLogEntries(folders, resolvedPath);
  const events: TaskActivityEvent[] = entries.map((entry, index) => ({
    id: `storage-scan-${timestamp}-${index + 1}`,
    index: index + 1,
    timestamp,
    subjectName: entry.label,
    action: '扫描结果',
    result: folders.length === 0 && entry.label === '扫描结果' ? 'skipped' : 'success',
    detail: entry.detail,
  }));
  return {
    activityId: `storage-scan-${timestamp}`,
    title: '扫描存储地址',
    scope,
    status: 'completed',
    progress: folders.length,
    total: folders.length,
    summaryText: formatStorageScanSummaryText(folders.length),
    events,
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createRuntimeSettingsActivity(changes: RuntimeSettingChange[]): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const events: TaskActivityEvent[] = changes.map((change, index) => ({
    id: `settings-${timestamp}-${index + 1}`,
    index: index + 1,
    timestamp,
    subjectName: change.label,
    action: '配置变更',
    result: 'updated',
    detail: change.detail,
  }));
  return {
    activityId: `settings-${timestamp}`,
    kind: 'database-change',
    title: '保存设置',
    scope: '全局操作',
    status: 'completed',
    progress: changes.length,
    total: changes.length,
    summaryText: formatRuntimeSettingsSummaryText(changes.length),
    events,
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createRuntimeSettingsFailureActivity(detail: string): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const event: TaskActivityEvent = {
    id: `settings-error-${timestamp}`,
    index: 1,
    timestamp,
    subjectName: '写入配置文件失败',
    action: '失败原因',
    result: 'error',
    detail,
  };
  return {
    activityId: event.id,
    kind: 'database-change',
    title: '保存设置',
    scope: '全局操作',
    status: 'error:operation',
    progress: 1,
    total: 1,
    summaryText: '运行配置保存失败。',
    events: [event],
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createActressMaintenanceActivity(
  title: string,
  scope: string,
  summaryText: string,
  groupTitle: '信息变更' | '初始信息' | '删除快照',
  entries: ActressLogEntry[],
  result: TaskActivityEvent['result'],
): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const events: TaskActivityEvent[] = entries.map((entry, index) => ({
    id: `actress-${timestamp}-${index + 1}`,
    index: index + 1,
    timestamp,
    subjectName: entry.label,
    action: groupTitle,
    result,
    detail: entry.detail,
  }));
  return {
    activityId: `actress-${timestamp}`,
    kind: 'database-change',
    title,
    scope,
    status: 'completed',
    progress: entries.length,
    total: entries.length,
    summaryText,
    events,
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createTierMaintenanceActivity(
  title: string,
  scope: string,
  summaryText: string,
  groupTitle: '信息变更' | '初始信息' | '删除快照',
  entries: TierLogEntry[],
  result: TaskActivityEvent['result'],
): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const events: TaskActivityEvent[] = entries.map((entry, index) => ({
    id: `tier-${timestamp}-${index + 1}`,
    index: index + 1,
    timestamp,
    subjectName: entry.label,
    action: groupTitle,
    result,
    detail: entry.detail,
  }));
  return {
    activityId: `tier-${timestamp}`,
    kind: 'database-change',
    title,
    scope,
    status: 'completed',
    progress: entries.length,
    total: entries.length,
    summaryText,
    events,
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

function createTierFailureActivity(
  title: string,
  scope: string,
  summaryText: string,
  subjectName: string,
  detail: string,
): ActivitySnapshot {
  const timestamp = new Date().toISOString();
  const event: TaskActivityEvent = {
    id: `tier-error-${timestamp}`,
    index: 1,
    timestamp,
    subjectName,
    action: '失败原因',
    result: 'error',
    detail,
  };
  return {
    activityId: event.id,
    kind: 'database-change',
    title,
    scope,
    status: 'error:operation',
    progress: 1,
    total: 1,
    summaryText,
    events: [event],
    startedAt: timestamp,
    finishedAt: timestamp,
  };
}

export function App() {
  const [bootstrap, setBootstrap] = useState<DesktopBootstrapState | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [databaseUrl, setDatabaseUrl] = useState(initialDatabaseUrl);
  const [selectedDatabasePath, setSelectedDatabasePath] = useState('');
  const [defaultDatabasePath, setDefaultDatabasePath] = useState('');
  const [defaultDatabaseUrl, setDefaultDatabaseUrl] = useState('');
  const [embyServerUrl, setEmbyServerUrl] = useState('');
  const [embyApiKey, setEmbyApiKey] = useState('');
  const [themeMode, setThemeMode] = useState<DesktopThemeMode>('dark');
  const [storageRootPath, setStorageRootPath] = useState('');
  const [tierStoragePaths, setTierStoragePaths] = useState<Record<string, string>>({});
  const [runtimeConfigBaseline, setRuntimeConfigBaseline] = useState<DesktopRuntimeConfig | null>(null);
  const activeDatabaseUrlRef = useRef<string | null>(null);
  const [tiers, setTiers] = useState<DesktopTier[]>([]);
  const [listResult, setListResult] = useState<{ params: ActressPageRequest; data: ActressPage }>();
  const nextPageSnapshot = useRef<number | undefined>(undefined);
  const [query, setQuery] = useState('');
  const [requestedPage, setRequestedPage] = useState(1);
  const listTop = useRef<HTMLDivElement>(null);
  const savedActressRow = useRef<DesktopActress | null>(null);

  const [editingId, setEditingId] = useState<number | null>(null);
  const [name, setName] = useState('');
  const [tierId, setTierId] = useState<number>(1);
  const [videoCount, setVideoCount] = useState<number>(0);
  const [embyIdsInput, setEmbyIdsInput] = useState('');
  const [romanInput, setRomanInput] = useState('');
  const [aliasesInput, setAliasesInput] = useState('');
  const [birthdayInput, setBirthdayInput] = useState('');
  const [cupInput, setCupInput] = useState('');
  const [bustInput, setBustInput] = useState('');
  const [waistInput, setWaistInput] = useState('');
  const [hipInput, setHipInput] = useState('');
  const [careerFromInput, setCareerFromInput] = useState('');
  const [careerToInput, setCareerToInput] = useState('');
  const [minnanoUrlInput, setMinnanoUrlInput] = useState('');
  const [avatarPathInput, setAvatarPathInput] = useState('');
  const [profileTagsInput, setProfileTagsInput] = useState('');
  const [minnanoFetching, setMinnanoFetching] = useState(false);
  const actressFormRevision = useRef(0);
  const [savedActressDraft, setSavedActressDraft] = useState<DesktopActressInput | null>(null);
  const actressDraft: DesktopActressInput = {
    name: name.trim(),
    tierId,
    video_count: Number(videoCount) || 0,
    embyIds: parseCommaSeparatedValues(embyIdsInput),
    roman: romanInput,
    aliases: parseCommaSeparatedValues(aliasesInput),
    birthday: birthdayInput,
    cup: cupInput,
    bust: bustInput,
    waist: waistInput,
    hip: hipInput,
    career_from: careerFromInput,
    career_to: careerToInput,
    minnano_url: minnanoUrlInput,
    avatar_path: avatarPathInput,
    tags: parseCommaSeparatedValues(profileTagsInput),
  };
  const pendingActressFields = savedActressDraft ? countPendingActressFields(savedActressDraft, actressDraft) : 0;

  const [tab, setTab] = useState<WorkspaceTab>('assets');
  const [editorView, setEditorView] = useState<EditorView>(null);
  const actressListSource = editorView?.kind === 'tier-detail' ? editorView.id
    : editorView?.kind === 'asset-metric' ? editorView.metric
      : editorView?.kind === 'actress' ? editorView.returnMetric ?? editorView.returnTierId : undefined;
  const actressListRequest = useRef(0);
  const pendingListRead = useRef<Promise<ActressPage> | null>(null);
  const [actressListLoadError, setActressListLoadError] = useState<string | null>(null);
  const [dashboardStats, setDashboardStats] = useState<DesktopDashboardStats | null>(null);
  const [assetChart, setAssetChart] = useState<DesktopAssetLogChartRow[] | null>(null);

  const [tierEditingId, setTierEditingId] = useState<number | null>(null);
  const [tierName, setTierName] = useState('');
  const [tierLimitRaw, setTierLimitRaw] = useState('');
  const [tierTotalLimitRaw, setTierTotalLimitRaw] = useState('');

  const [syncTaskState, setSyncTaskState] = useState<TaskState | null>(null);
  const pollRef = useRef<(() => void) | null>(null);
  const startingTaskRef = useRef(false);
  const [startingTask, setStartingTask] = useState(false);
  const [activePollingTaskId, setActivePollingTaskId] = useState<string | null>(null);
  const [activityHistory, setActivityHistory] = useState<ActivitySnapshot[]>([]);
  const [actressEditorActivity, setActressEditorActivity] = useState<ActivitySnapshot | null>(null);
  const [isLogPaneOpen, setIsLogPaneOpen] = useState(false);
  const [viewportWidth, setViewportWidth] = useState(() => window.innerWidth);
  const [preferredLogPaneWidth, setPreferredLogPaneWidth] = useState(defaultLogPaneWidth);
  const { logPaneWidth, functionPaneWidth, minFunctionPaneWidth, maxFunctionPaneWidth } =
    getSplitPaneWidths(viewportWidth, preferredLogPaneWidth);

  const [storagePathInput, setStoragePathInput] = useState('');
  const [storageScan, setStorageScan] = useState<StorageScanSnapshot | null>(null);
  const [tierActressSortKey, setTierActressSortKey] = useState<ActressSortKey>('video_count');
  const [tierActressSortDirection, setTierActressSortDirection] = useState<SortDirection>('desc');
  const listParams = useMemo(() => actressListSource === undefined ? undefined : ({
    source: actressListSource, query, page: requestedPage, sortKey: tierActressSortKey, direction: tierActressSortDirection,
  }), [actressListSource, query, requestedPage, tierActressSortKey, tierActressSortDirection]);
  const listParamsRef = useRef(listParams);
  listParamsRef.current = listParams;
  const activityLogBodyRef = useRef<HTMLDivElement | null>(null);
  const activityLogLastLineRef = useRef<HTMLDivElement | null>(null);
  const operationPaneBodyRef = useRef<HTMLDivElement | null>(null);

  const stopPoll = () => {
    pollRef.current?.();
    pollRef.current = null;
  };

  useEffect(() => () => stopPoll(), []);

  useEffect(() => {
    document.documentElement.dataset.theme = desktopThemeAttribute(themeMode);
  }, [themeMode]);

  const editorId = editorView?.kind === 'asset-metric' ? editorView.metric : editorView?.id;
  useEffect(() => {
    operationPaneBodyRef.current?.scrollTo({ top: 0 });
  }, [tab, editorView?.kind, editorId]);

  useEffect(() => {
    const onResize = () => setViewportWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const appendActivity = (activity: ActivitySnapshot) => {
    setIsLogPaneOpen(true);
    setActivityHistory((prev) => [activity, ...prev.filter((item) => item.activityId !== activity.activityId)].slice(0, 30));
  };

  const beginActressEditorActivity = (title: string, scope: string, summaryText: string) => {
    setActressEditorActivity({
      activityId: 'actress-editor',
      title,
      scope,
      status: 'processing',
      progress: 0,
      total: 1,
      summaryText,
      events: [],
      startedAt: new Date().toISOString(),
    });
    setIsLogPaneOpen(true);
  };

  const archiveTaskActivity = (task: TaskState, fallbackId: string) => {
    const id = task.taskId ?? fallbackId;
    appendActivity(taskToActivitySnapshot(task, id));
  };

  useEffect(() => {
    if (tiers.length === 0) return;
    const first = tiers[0].id;
    setTierId((id) => (tiers.some((t) => t.id === id) ? id : first));
  }, [tiers]);

  const applyRuntimeConfigState = (config: DesktopRuntimeConfig) => {
    if (activeDatabaseUrlRef.current !== null && activeDatabaseUrlRef.current !== config.databaseUrl) {
      stopPoll();
      setActivePollingTaskId(null);
      setSyncTaskState(null);
      setActivityHistory([]);
      setActressEditorActivity(null);
      setEditorView(null);
      setEditingId(null);
      setQuery('');
      setStorageScan(null);
      setTiers([]);
      setListResult(undefined);
      nextPageSnapshot.current = undefined;
      setActressListLoadError(null);
      setDashboardStats(null);
      setAssetChart(null);
    }
    activeDatabaseUrlRef.current = config.databaseUrl;
    setDatabaseUrl(config.databaseUrl);
    setSelectedDatabasePath(databasePathFromUrl(config.databaseUrl));
    setEmbyServerUrl(config.embyServerUrl ?? '');
    setEmbyApiKey(config.embyApiKey ?? '');
    setThemeMode(normalizeDesktopThemeMode(config.themeMode));
    setStorageRootPath(config.storageRootPath ?? '');
    setTierStoragePaths(config.tierStoragePaths ?? {});
    setRuntimeConfigBaseline(config);
  };

  useEffect(() => {
    let cancelled = false;
    const loadBootstrapState = async () => {
      const state = await window.desktopApi.getBootstrapState();
      if (cancelled) return;
      const bootstrapFailure = getBootstrapFailureMessage(state);
      if (bootstrapFailure) {
        setError(bootstrapFailure);
      }
      if (!state.initialized && !state.migration?.required && state.configPath) {
        const defaultFile = await readDefaultDatabaseFile(state.configPath);
        if (cancelled) return;
        setDefaultDatabaseUrl(defaultFile.databaseUrl);
        setDefaultDatabasePath(defaultFile.filePath);
        setDatabaseUrl((current) => current === initialDatabaseUrl ? defaultFile.databaseUrl : current);
      }
      if (state.configured && state.initialized) {
        const config = await window.desktopApi.getRuntimeConfig();
        if (!cancelled && config) {
          applyRuntimeConfigState(config);
        }
      }
      if (!cancelled) setBootstrap(state);
    };
    void loadBootstrapState().catch((e) => {
      if (!cancelled) setError(e instanceof Error ? e.message : '读取桌面配置失败。');
    });
    return () => { cancelled = true; };
  }, []);

  const loadActressList = async (snapshot?: number) => {
    const params = listParamsRef.current;
    if (!params) return;
    const sourceDatabase = activeDatabaseUrlRef.current;
    const request = ++actressListRequest.current;
    setActressListLoadError(null);
    const isCurrent = () => activeDatabaseUrlRef.current === sourceDatabase &&
      listParamsRef.current === params && actressListRequest.current === request;
    try {
      // Run at most one scan. If typing outruns it, only the latest query gets the next turn.
      if (pendingListRead.current) {
        await pendingListRead.current.catch(() => undefined);
        if (!isCurrent()) return;
      }
      const read = window.desktopApi.listActressPage({ ...params, snapshot });
      pendingListRead.current = read;
      const data = await read.finally(() => { pendingListRead.current = null; });
      if (!isCurrent()) return;
      setListResult({ params, data });
      setActressListLoadError(null);
    } catch (e) {
      if (!isCurrent()) return;
      setActressListLoadError(e instanceof Error ? e.message : '加载演员列表失败');
      throw e;
    }
  };

  const dashboardRequest = useRef(0);
  const tiersRequest = useRef(0);
  const chartRequest = useRef(0);
  const loadDashboardData = async (includeChart = true) => {
    const request = ++dashboardRequest.current;
    const chartId = includeChart ? ++chartRequest.current : null;
    const sourceDatabase = activeDatabaseUrlRef.current;
    const [stats, chart] = await Promise.all([
      window.desktopApi.getDashboard(),
      includeChart ? window.desktopApi.getAssetLogChart() : undefined,
    ]);
    if (activeDatabaseUrlRef.current !== sourceDatabase) return;
    if (request === dashboardRequest.current) setDashboardStats(stats);
    if (chart && chartId === chartRequest.current) setAssetChart(chart);
  };

  const loadTiersOnly = async () => {
    const sourceDatabase = activeDatabaseUrlRef.current;
    const request = ++tiersRequest.current;
    const nextTiers = await window.desktopApi.listTiers();
    if (request !== tiersRequest.current) return;
    if (activeDatabaseUrlRef.current !== sourceDatabase) return;
    setTiers(nextTiers);
  };

  const refreshAssetData = async (task?: TaskState) => {
    const sync = task?.kind === 'video-count-sync' || task?.kind === 'emby-id-sync';
    if (task?.phase === 'completed' && task.summary?.error === 0 &&
        (task.summary.bound === 0 || task.summary.changedCount === 0 || task.summary.created === 0)) return;
    const sourceDatabase = activeDatabaseUrlRef.current;
    try {
      await Promise.all([
        sync ? undefined : loadTiersOnly(),
        loadDashboardData(task?.kind !== 'emby-id-sync'),
        loadActressList(),
      ]);
    } catch (e) {
      if (sourceDatabase === activeDatabaseUrlRef.current) {
        appendActivity(createSimpleActivity('刷新资产数据', e instanceof Error ? e.message : '刷新资产数据失败', 'error'));
      }
    }
  };

  useEffect(() => {
    if (!bootstrap?.configured || !bootstrap?.initialized) {
      return;
    }
    void (async () => {
      try {
        if (tab === 'assets') {
          await Promise.all([loadTiersOnly(), loadDashboardData()]);
        } else if (tab === 'config') {
          await loadTiersOnly();
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : '加载数据失败');
      }
    })();
  }, [bootstrap?.configured, bootstrap?.initialized, tab]);

  useEffect(() => {
    if (!bootstrap?.initialized || !listParams) return;
    const snapshot = nextPageSnapshot.current;
    nextPageSnapshot.current = undefined;
    void loadActressList(snapshot).catch((e) => {
      appendActivity(createSimpleActivity('加载演员列表', e instanceof Error ? e.message : '加载演员列表失败', 'error'));
    });
  }, [bootstrap?.initialized, listParams]);

  const beginPollTask = (taskId: string) => {
    stopPoll();
    setIsLogPaneOpen(true);
    setActivePollingTaskId(taskId);
    setSyncTaskState({
      taskId,
      title: '后台操作',
      progress: 0,
      total: 0,
      phase: 'queued',
      status: 'starting',
      startedAt: new Date().toISOString(),
      events: [],
    });
    const onTrackingError = (detail: string) => {
      stopPoll();
      setActivePollingTaskId(null);
      setSyncTaskState(null);
      appendActivity(createSimpleActivity('读取后台任务状态', detail, 'error'));
    };
    pollRef.current = trackDesktopTask(
      (eventCount) => window.desktopApi.getSyncTask(taskId, eventCount),
      (t) => {
        if (!t) {
          onTrackingError('找不到后台任务。');
          return;
        }
        setSyncTaskState(t);
        if (isTaskTerminal(t)) {
          stopPoll();
          setActivePollingTaskId(null);
          archiveTaskActivity(t, taskId);
          void refreshAssetData(t);
        }
      },
      (e) => onTrackingError(e instanceof Error ? e.message : '读取后台任务状态失败。'),
    );
  };

  const onCancelSyncTask = async () => {
    const id = activePollingTaskId;
    if (!id) return;
    setError(null);
    try {
      await window.desktopApi.cancelSyncTask(id);
    } catch (e) {
      appendActivity(createSimpleActivity('取消后台任务', e instanceof Error ? e.message : '取消失败', 'error'));
    }
  };

  const startTrackedTask = async (title: string, start: () => Promise<{ taskId: string } | null>) => {
    if (startingTaskRef.current || pollRef.current) return;
    startingTaskRef.current = true;
    setStartingTask(true);
    setError(null);
    try {
      const started = await start();
      if (started) beginPollTask(started.taskId);
    } catch (e) {
      appendActivity(createSimpleActivity(title, e instanceof Error ? e.message : `${title}失败`, 'error'));
    } finally {
      startingTaskRef.current = false;
      setStartingTask(false);
    }
  };

  const onRetryFailedTierSync = () => {
    if (!retryableSyncTask) return;
    const { kind, ids } = retryableSyncTask;
    return startTrackedTask('重试失败项', () => kind === 'emby-id-sync'
      ? window.desktopApi.startSyncEmbyIds(ids)
      : window.desktopApi.startSyncMovieCounts(ids));
  };

  const runtimeConfigDraft = (): DesktopRuntimeConfig => ({
    dbMode: 'sqlite',
    databaseUrl,
    embyServerUrl: embyServerUrl.trim() || undefined,
    embyApiKey: embyApiKey.trim() || undefined,
    themeMode,
    tierStoragePaths: compactTierStoragePaths(tierStoragePaths),
    storageRootPath: storageRootPath.trim() || undefined,
  });

  const requirePersistedRuntimeConfig = async () => {
    const config = runtimeConfigBaseline ?? await window.desktopApi.getRuntimeConfig();
    if (!config) throw new Error('无法读取已保存的桌面配置。');
    return config;
  };

  const discardPendingProfileLookup = () => {
    actressFormRevision.current += 1;
    setMinnanoFetching(false);
    setActressEditorActivity(null);
  };

  const onTierSyncEmbyIds = (id: number) => {
    return startTrackedTask('批量补全 Emby ID', async () => {
      const task = await window.desktopApi.startSyncEmbyIds(id);
      if (!task) appendActivity(createSimpleActivity('批量补全 Emby ID', '当前分类下没有演员。', 'skipped'));
      return task;
    });
  };

  const onTierBulkVideoSync = (id: number) =>
    startTrackedTask('批量刷新影片数量', () => window.desktopApi.startTierVideoSync(id));

  const onMetricListSync = (metric: AssetActressMetric, kind: 'emby-id-sync' | 'video-count-sync') => {
    const title = kind === 'emby-id-sync' ? '批量补全 Emby ID' : '批量刷新影片数量';
    return startTrackedTask(title, async () => {
      const task = kind === 'emby-id-sync'
        ? await window.desktopApi.startSyncEmbyIds(metric)
        : await window.desktopApi.startSyncMovieCounts(metric);
      if (!task) appendActivity(createSimpleActivity(title, '当前名单没有演员。', 'skipped', assetActressMetricLabels[metric]));
      return task;
    });
  };

  const onRefreshActressVideoCount = (id: number) =>
    startTrackedTask('刷新影片数量', () => window.desktopApi.startSyncMovieCounts([id]));

  const persistTierStoragePath = async (id: number, rawValue: string) => {
    const config = await requirePersistedRuntimeConfig();
    const nextPaths = { ...config.tierStoragePaths };
    const value = rawValue.trim();
    if (value) {
      nextPaths[String(id)] = value;
    } else {
      delete nextPaths[String(id)];
    }
    const saved = await window.desktopApi.saveRuntimeConfig({ ...config, tierStoragePaths: compactTierStoragePaths(nextPaths) });
    const savedPaths = saved.tierStoragePaths ?? {};
    setTierStoragePaths(savedPaths);
    setRuntimeConfigBaseline(saved);
    return savedPaths;
  };

  const onScanStorage = async () => {
    if (!activeScanSource?.path) {
      setError('请输入存储目录路径。');
      return;
    }
    setLoading(true);
    setError(null);
    setStorageScan(null);
    try {
      const result = await window.desktopApi.scanStorage(activeScanSource.tierId, activeScanSource.path);
      if (activeScanSource.databaseUrl !== activeDatabaseUrlRef.current) return;
      setStorageScan({ source: activeScanSource, folders: result.folders });
      appendActivity(createStorageScanActivity(result.folders, result.resolvedPath, activeTierDetail ? `${activeTierDetail.name} 分类` : undefined));
    } catch (e) {
      if (activeScanSource.databaseUrl === activeDatabaseUrlRef.current) {
        appendActivity(createSimpleActivity('扫描存储地址', e instanceof Error ? e.message : '扫描失败', 'error'));
      }
    } finally {
      setLoading(false);
    }
  };

  const onBatchImportStorageFolders = (id: number) => {
    if (!storageFolders || storageFolders.length === 0) {
      setError('请先扫描文件夹，再执行导入。');
      return;
    }
    return startTrackedTask('批量导入演员', () => window.desktopApi.startStorageImport(id, storageFolders));
  };

  const readSavedConfig = async () => {
    const config = await window.desktopApi.getRuntimeConfig();
    if (!config) throw new Error('无法读取切换后的数据库配置。');
    return config;
  };

  const initializeWithDatabaseUrl = async (nextDatabaseUrl: string) => {
    setSaving(true);
    setError(null);
    try {
      const previous = bootstrap?.configured ? await window.desktopApi.getRuntimeConfig() : null;
      const config: DesktopRuntimeConfig = {
        themeMode,
        ...previous,
        dbMode: 'sqlite',
        databaseUrl: nextDatabaseUrl,
      };
      const result = await window.desktopApi.saveConfigAndInit(config);
      if (result.initialized) applyRuntimeConfigState(await readSavedConfig());
      setBootstrap(result);
      if (!result.initialized && !result.migration?.required) {
        setError(result.message);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存桌面配置失败');
    } finally {
      setSaving(false);
    }
  };

  const onSaveConfig = async () => {
    await initializeWithDatabaseUrl(databaseUrl);
  };

  const onCreateDefaultDatabase = async () => {
    const nextUrl = defaultDatabaseUrl || initialDatabaseUrl;
    const nextPath = defaultDatabasePath || databasePathFromUrl(nextUrl);
    setDatabaseUrl(nextUrl);
    setSelectedDatabasePath(nextPath);
    await initializeWithDatabaseUrl(nextUrl);
  };

  const onConfirmDatabaseMigration = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await window.desktopApi.confirmDatabaseMigration();
      if (result.initialized) {
        const saved = await window.desktopApi.getRuntimeConfig();
        if (!saved) throw new Error('无法读取升级后的桌面配置。');
        applyRuntimeConfigState(saved);
      } else {
        setError(result.message);
      }
      setBootstrap(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : '数据库升级失败');
    } finally {
      setSaving(false);
    }
  };

  const onCancelDatabaseMigration = async () => {
    setSaving(true);
    setError(null);
    try {
      const result = await window.desktopApi.cancelDatabaseMigration();
      if (result.initialized) {
        const restored = await window.desktopApi.getRuntimeConfig();
        if (!restored) throw new Error('无法读取恢复后的桌面配置。');
        applyRuntimeConfigState(restored);
      } else if (!result.configured && result.configPath) {
        const defaultFile = await readDefaultDatabaseFile(result.configPath);
        setDefaultDatabaseUrl(defaultFile.databaseUrl);
        setDefaultDatabasePath(defaultFile.filePath);
      }
      setBootstrap(result);
    } catch (e) {
      setError(e instanceof Error ? e.message : '取消数据库升级失败');
    } finally {
      setSaving(false);
    }
  };

  const onSelectDatabaseFile = async () => {
    setError(null);
    try {
      const result = await window.desktopApi.selectDatabaseFile();
      if (result.canceled) return;
      setDatabaseUrl(result.databaseUrl);
      setSelectedDatabasePath(result.filePath);
    } catch (e) {
      setError(e instanceof Error ? e.message : '选择数据库文件失败。');
    }
  };

  const onSelectStorageFolder = async () => {
    setError(null);
    try {
      const result = await window.desktopApi.selectStorageFolder();
      if (result.canceled) return;
      setStoragePathInput(result.folderPath);
    } catch (e) {
      setError(e instanceof Error ? e.message : '选择存储目录失败。');
    }
  };

  const onSelectAvatarFile = async () => {
    const actorName = name.trim();
    if (!actorName) {
      setError('请先填写演员名称。');
      return;
    }
    setError(null);
    const revision = actressFormRevision.current;
    try {
      const result = await window.desktopApi.selectAvatarFile(actorName);
      if (result.canceled || revision !== actressFormRevision.current) return;
      setAvatarPathInput(result.avatarPath);
    } catch (e) {
      if (revision === actressFormRevision.current) setError(e instanceof Error ? e.message : '选择头像失败');
    }
  };

  const onSaveRuntimeSettings = async () => {
    setSaving(true);
    setError(null);
    try {
      const nextConfig = runtimeConfigDraft();
      const databaseChanged = Boolean(
        runtimeConfigBaseline && runtimeConfigBaseline.databaseUrl !== nextConfig.databaseUrl,
      );
      if (databaseChanged) {
        if (startingTaskRef.current || pollRef.current) {
          throw new Error('请在后台任务结束后切换数据库。');
        }
        const state = await window.desktopApi.saveConfigAndInit(nextConfig);
        setBootstrap(state);
        if (!state.initialized) {
          if (!state.migration?.required) setError(state.message);
          return;
        }
      }
      const saved = databaseChanged
        ? await readSavedConfig()
        : await window.desktopApi.saveRuntimeConfig(nextConfig);
      applyRuntimeConfigState(saved);
      appendActivity(createRuntimeSettingsActivity(getRuntimeSettingsChanges(runtimeConfigBaseline, saved)));
      if (databaseChanged) {
        await loadTiersOnly();
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : '保存设置失败';
      appendActivity(createRuntimeSettingsFailureActivity(detail));
    } finally {
      setSaving(false);
    }
  };

  const onChangeThemeMode = async (value: DesktopThemeMode) => {
    const nextThemeMode = normalizeDesktopThemeMode(value);
    if (nextThemeMode === themeMode) return;
    setThemeMode(nextThemeMode);
    setSaving(true);
    setError(null);
    try {
      const config = await requirePersistedRuntimeConfig();
      const nextConfig = { ...config, themeMode: nextThemeMode };
      const saved = await window.desktopApi.saveRuntimeConfig(nextConfig);
      const savedThemeMode = normalizeDesktopThemeMode(saved.themeMode);
      setThemeMode(savedThemeMode);
      setRuntimeConfigBaseline(saved);
      appendActivity(createRuntimeSettingsActivity(getRuntimeSettingsChanges(runtimeConfigBaseline, saved)));
    } catch (e) {
      setThemeMode(themeMode);
      const detail = e instanceof Error ? e.message : '保存视觉模式失败';
      appendActivity(createRuntimeSettingsFailureActivity(detail));
    } finally {
      setSaving(false);
    }
  };

  const resetTierForm = () => {
    setTierEditingId(null);
    setTierName('');
    setTierLimitRaw('');
    setTierTotalLimitRaw('');
  };

  const onEditTier = (row: DesktopTier) => {
    setTierEditingId(row.id);
    setTierName(row.name);
    setTierLimitRaw(row.video_limit === null ? '' : String(row.video_limit));
    setTierTotalLimitRaw(row.total_video_limit === null ? '' : String(row.total_video_limit));
    setStoragePathInput(tierStoragePaths[String(row.id)] ?? '');
    setEditorView({ kind: 'tier', id: row.id });
  };

  const onOpenTierDetail = (row: DesktopTier) => {
    openTierDetail(row.id);
  };

  const openTierDetail = (id: number) => {
    setEditorView({ kind: 'tier-detail', id });
    resetActressListNavigation(id);
  };

  const openAssetMetric = (metric: AssetActressMetric) => {
    setEditorView({ kind: 'asset-metric', metric });
    resetActressListNavigation(metric);
  };

  const resetActressListNavigation = (source: number | AssetActressMetric) => {
    if (source !== actressListSource) {
      setListResult(undefined);
      nextPageSnapshot.current = undefined;
      setActressListLoadError(null);
    }
    setStorageScan(null);
    setError(null);
    setQuery('');
    setRequestedPage(1);
  };

  const onSubmitTier = async () => {
    const name = tierName.trim();
    if (!name) {
      setError('请填写分类名称。');
      return;
    }
    const video_limit = parseTierLimitInput(tierLimitRaw);
    if (video_limit === undefined) {
      setError('影片上限必须是非负整数，留空表示不限制。');
      return;
    }
    const total_video_limit = parseTierLimitInput(tierTotalLimitRaw);
    if (total_video_limit === undefined) {
      setError('分类影片上限必须是非负整数，留空会按演员数和影片上限自动计算。');
      return;
    }
    setSubmitting(true);
    setError(null);
    const originalTier = tiers.find((row) => row.id === tierEditingId);
    const input: DesktopTierInput = { name, video_limit, total_video_limit, status: originalTier?.status ?? 'active' };
    const tierStoragePathValue = storagePathInput.trim();
    let savedTier: DesktopTier | null = null;
    try {
      if (tierEditingId === null) {
        const created = await window.desktopApi.createTier(input);
        savedTier = created;
        setTiers((prev) => [...prev, created]);
        appendActivity(
          createTierMaintenanceActivity(
            '新增分类',
            `${created.name} 分类`,
            formatTierCreatedSummaryText(),
            '初始信息',
            getTierCreatedSnapshot(created),
            'created',
          ),
        );
      } else {
        const updated = await window.desktopApi.updateTier(tierEditingId, input);
        savedTier = updated;
        setTiers((prev) => prev.map((row) => (row.id === tierEditingId ? updated : row)));
        const changes = originalTier ? getTierUpdateChanges(originalTier, updated) : [];
        appendActivity(
          createTierMaintenanceActivity(
            '编辑分类',
            `${updated.name} 分类`,
            formatTierUpdatedSummaryText(changes.length),
            '信息变更',
            changes,
            'updated',
          ),
        );
      }
      if ((tierStoragePaths[String(savedTier.id)] ?? '') !== tierStoragePathValue) {
        await persistTierStoragePath(savedTier.id, tierStoragePathValue);
      }
      resetTierForm();
      setStoragePathInput('');
      setEditorView(null);
    } catch (e) {
      if (savedTier) {
        setTierEditingId(savedTier.id);
        setEditorView({ kind: 'tier', id: savedTier.id });
        appendActivity(createSimpleActivity(
          '保存分类存储目录',
          e instanceof Error ? e.message : '保存存储目录失败。',
          'error',
          `${savedTier.name} 分类`,
        ));
        return;
      }
      const detail = e instanceof Error ? e.message : '保存分类失败';
      appendActivity(
        createTierFailureActivity(
          '保存分类',
          `${input.name} 分类`,
          '分类保存失败。',
          '保存失败',
          detail,
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const onDeleteTier = async (id: number) => {
    if (!window.confirm('确认删除这个分类？请先移走该分类下的演员。')) {
      return;
    }
    setSubmitting(true);
    setError(null);
    const previousTiers = tiers;
    const targetTier = tiers.find((row) => row.id === id);
    try {
      setTiers((prev) => prev.filter((row) => row.id !== id));
      await window.desktopApi.deleteTier(id);
      try {
        await persistTierStoragePath(id, '');
      } catch {
        appendActivity(createSimpleActivity('清理目录配置', '分类已删除，存储目录配置清理失败。', 'error'));
      }
      appendActivity(
        targetTier
          ? createTierMaintenanceActivity(
              '删除分类',
              `${targetTier.name} 分类`,
              formatTierDeletedSummaryText(),
              '删除快照',
              getTierDeletedSnapshot(targetTier),
              'success',
            )
          : createSimpleActivity('删除分类', `已删除分类 #${id}。`, 'success', `分类 #${id}`),
      );
      if (tierEditingId === id) {
        resetTierForm();
      }
    } catch (e) {
      setTiers(previousTiers);
      const detail = e instanceof Error ? e.message : '删除分类失败';
      appendActivity(
        createTierFailureActivity(
          '删除分类',
          targetTier ? `${targetTier.name} 分类` : `分类 #${id}`,
          '分类删除失败。',
          '删除失败',
          detail,
        ),
      );
    } finally {
      setSubmitting(false);
    }
  };

  const resetForm = () => {
    savedActressRow.current = null;
    discardPendingProfileLookup();
    setEditingId(null);
    setSavedActressDraft(null);
    setName('');
    setVideoCount(0);
    setEmbyIdsInput('');
    setRomanInput('');
    setAliasesInput('');
    setBirthdayInput('');
    setCupInput('');
    setBustInput('');
    setWaistInput('');
    setHipInput('');
    setCareerFromInput('');
    setCareerToInput('');
    setMinnanoUrlInput('');
    setAvatarPathInput('');
    setProfileTagsInput('');
    if (tiers.length > 0) {
      setTierId(tiers[0].id);
    }
  };

  const onFetchMinnanoProfile = async () => {
    const actorName = name.trim();
    if (!actorName) {
      appendActivity(createSimpleActivity('获取 Minnano 更新', '请先填写演员名称。', 'error'));
      return;
    }

    setMinnanoFetching(true);
    const revision = actressFormRevision.current;
    setError(null);
    const sourceUrl = minnanoUrlInput.trim();
    beginActressEditorActivity(
      '获取 Minnano 更新',
      actorName,
      sourceUrl ? `正在通过 Minnano 来源地址获取资料：${sourceUrl}` : `正在按「${actorName}」从 Minnano 获取资料。`,
    );

    try {
      const profile = await window.desktopApi.fetchMinnanoProfile(actorName, sourceUrl || undefined);
      if (revision !== actressFormRevision.current) return;
      const fieldChanges: string[] = [];
      const applyText = (label: string, value: string, setter: (next: string) => void) => {
        const next = value.trim();
        if (!next) return;
        setter(next);
        fieldChanges.push(label);
      };
      const applyList = (label: string, values: string[], setter: (next: string) => void) => {
        if (values.length === 0) return;
        setter(values.join(', '));
        fieldChanges.push(label);
      };

      applyText('英文名', profile.roman, setRomanInput);
      applyList('别名', profile.aliases, setAliasesInput);
      applyText('出生日期', profile.birthday, setBirthdayInput);
      applyText('罩杯', profile.cup, setCupInput);
      applyText('胸围', profile.bust, setBustInput);
      applyText('腰围', profile.waist, setWaistInput);
      applyText('臀围', profile.hip, setHipInput);
      applyText('出演开始', profile.career_from, setCareerFromInput);
      applyText('出演结束', profile.career_to, setCareerToInput);
      applyList('标签', profile.tags, setProfileTagsInput);
      applyText('Minnano 来源地址', profile.sourceUrl, setMinnanoUrlInput);
      applyText('头像', profile.avatarPath ?? '', setAvatarPathInput);

      const summary =
        fieldChanges.length > 0
          ? `已从 Minnano 填充 ${fieldChanges.length} 个字段：${fieldChanges.join('、')}。保存前不会写入数据库。`
          : 'Minnano 返回了页面，但没有解析到可填充字段。';
      appendActivity(createSimpleActivity('获取 Minnano 更新', `${summary} 来源：${profile.sourceUrl}`, 'success', profile.matchedName || actorName));
    } catch (e) {
      if (revision !== actressFormRevision.current) return;
      const detail = e instanceof Error ? e.message : 'Minnano 抓取失败。';
      appendActivity(createSimpleActivity('获取 Minnano 更新', detail, 'error', actorName));
    } finally {
      if (revision === actressFormRevision.current) {
        setMinnanoFetching(false);
        setActressEditorActivity(null);
      }
    }
  };

  const onSubmitActress = async () => {
    if (!pendingActressFields || submitting || minnanoFetching) return;
    if (!actressDraft.name) {
      appendActivity(createSimpleActivity('保存演员', '请填写演员名称。', 'error'));
      return;
    }
    setSubmitting(true);
    setError(null);
    const input = actressDraft;
    beginActressEditorActivity('保存演员', input.name, '正在保存演员资料。');
    try {
      if (editingId === null) {
        const created = await window.desktopApi.createActress(input);
        appendActivity(
          createActressMaintenanceActivity(
            '新增演员',
            created.name,
            formatActressCreatedSummaryText(created.tierName),
            '初始信息',
            getActressCreatedSnapshot(created),
            'created',
          ),
        );
        syncActressForm(created);
        setEditorView({ kind: 'actress', id: created.id, returnTierId: created.tierId });
      } else {
        const baseline = savedActressRow.current;
        if (!baseline || baseline.id !== editingId) throw new Error('请重新打开演员资料。');
        const updated = await window.desktopApi.updateActress(editingId, input, {
          video_count: baseline.video_count, embyIds: baseline.embyIds,
        });
        const changes = getActressUpdateChanges(baseline, updated);
        appendActivity(
          createActressMaintenanceActivity(
            '编辑演员',
            updated.name,
            formatActressUpdatedSummaryText(changes.length),
            '信息变更',
            changes,
            'updated',
          ),
        );
        syncActressForm(updated);
        if (editorView?.kind !== 'actress' || !editorView.returnMetric) {
          setEditorView({ kind: 'actress', id: updated.id, returnTierId: updated.tierId });
        }
      }
      setActressEditorActivity(null);
      await refreshAssetData();
    } catch (e) {
      setActressEditorActivity(null);
      appendActivity(createSimpleActivity('保存演员', e instanceof Error ? e.message : '保存演员失败', 'error', input.name));
    } finally {
      setSubmitting(false);
    }
  };

  const onEdit = (
    row: DesktopActress,
    destination: { returnTierId?: number; returnMetric?: AssetActressMetric } = { returnTierId: row.tierId },
  ) => {
    discardPendingProfileLookup();
    syncActressForm(row);
    setEditorView({ kind: 'actress', id: row.id, ...destination });
  };

  const syncActressForm = (row: DesktopActress) => {
    savedActressRow.current = row;
    setSavedActressDraft(row);
    setEditingId(row.id);
    setName(row.name);
    setTierId(row.tierId);
    setVideoCount(row.video_count);
    setEmbyIdsInput(row.embyIds.join(', '));
    setRomanInput(row.roman);
    setAliasesInput(row.aliases.join(', '));
    setBirthdayInput(row.birthday);
    setCupInput(row.cup);
    setBustInput(row.bust);
    setWaistInput(row.waist);
    setHipInput(row.hip);
    setCareerFromInput(row.career_from);
    setCareerToInput(row.career_to);
    setMinnanoUrlInput(row.minnano_url);
    setAvatarPathInput(row.avatar_path);
    setProfileTagsInput(row.tags.join(', '));
  };

  const onCreateActress = (returnTierId?: number) => {
    resetForm();
    const initialTierId = returnTierId ?? tiers[0]?.id ?? tierId;
    setTierId(initialTierId);
    setSavedActressDraft({ name: '', tierId: initialTierId, video_count: 0 });
    setEditorView({ kind: 'actress', id: null, returnTierId });
  };

  const onLeaveActress = () => {
    if (editorView?.kind !== 'actress') return;
    resetForm();
    setError(null);
    setEditorView(editorView.returnMetric ? { kind: 'asset-metric', metric: editorView.returnMetric }
      : editorView.returnTierId ? { kind: 'tier-detail', id: editorView.returnTierId } : null);
  };

  const onCreateTier = () => {
    resetTierForm();
    setStoragePathInput('');
    setEditorView({ kind: 'tier', id: null });
  };

  const onDelete = async (id: number) => {
    const target = visibleActresses.find((row) => row.id === id);
    if (!target || !window.confirm(`确认从台账删除「${target.name}」及其资料？不会删除 NAS 文件。`)) return;
    setSubmitting(true);
    setError(null);
    try {
      await window.desktopApi.deleteActress(id);
      setListResult(prev => prev && { ...prev, data: { ...prev.data, rows: prev.data.rows.filter(row => row.id !== id) } });
      await refreshAssetData();
      appendActivity(createActressMaintenanceActivity(
        '删除演员', target.name, formatActressDeletedSummaryText(), '删除快照', getActressDeletedSnapshot(target), 'success',
      ));
      if (editingId === id) resetForm();
    } catch (e) {
      appendActivity(createSimpleActivity('删除演员', e instanceof Error ? e.message : '删除演员失败', 'error', target?.name ?? `演员 #${id}`));
    } finally {
      setSubmitting(false);
    }
  };

  const onStartWorkspaceResize = (event: ReactMouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = logPaneWidth;

    const onMouseMove = (moveEvent: MouseEvent) => {
      const nextWidth = startWidth + startX - moveEvent.clientX;
      setPreferredLogPaneWidth(getSplitPaneWidths(window.innerWidth, nextWidth).logPaneWidth);
    };

    const onMouseUp = () => {
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
      window.removeEventListener('mousemove', onMouseMove);
      window.removeEventListener('mouseup', onMouseUp);
    };

    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };

  const onWorkspaceSplitterKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (!isLogPaneOpen || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
    event.preventDefault();
    const direction = event.key === 'ArrowLeft' ? 1 : -1;
    setPreferredLogPaneWidth((preferredWidth) => {
      const currentWidth = getSplitPaneWidths(viewportWidth, preferredWidth).logPaneWidth;
      const nextWidth = getSplitPaneWidths(viewportWidth, currentWidth + direction * 24).logPaneWidth;
      return nextWidth === currentWidth ? preferredWidth : nextWidth;
    });
  };

  const activeTierDetail = editorView?.kind === 'tier-detail' ? tiers.find((row) => row.id === editorView.id) ?? null : null;
  const activeAssetMetric = editorView?.kind === 'asset-metric' ? editorView.metric : null;
  const activeStoragePath = activeTierDetail ? (tierStoragePaths[String(activeTierDetail.id)] ?? storageRootPath).trim() : '';
  const activeScanSource = activeTierDetail && runtimeConfigBaseline
    ? { databaseUrl: runtimeConfigBaseline.databaseUrl, tierId: activeTierDetail.id, path: activeStoragePath }
    : null;
  const storageFolders = getScannedFolders(storageScan, activeScanSource);
  const listData = listResult && listResult.params.source === actressListSource ? listResult.data : undefined;
  const actressListLoaded = Boolean(listResult && listResult.params === listParams);
  const visibleActresses = actressListLoaded && listData ? listData.rows : [];
  const totalActresses = listData?.total ?? 0;
  const matched = listData?.matched ?? 0;
  const pageCount = Math.max(1, Math.ceil(matched / actressPageSize));
  const page = Math.min(requestedPage, pageCount);
  const pageStart = (page - 1) * actressPageSize;
  const changePage = (next: number) => {
    nextPageSnapshot.current = listData?.snapshot;
    setRequestedPage(next);
    listTop.current?.scrollIntoView({ block: 'start' });
  };
  const pagination = pageCount > 1 && listResult?.params.query === query ? (
    <div className="actress-pagination" role="group" aria-label="演员列表翻页">
      <span aria-live="polite">{pageStart + 1}–{Math.min(pageStart + actressPageSize, matched)} / {matched} 人</span>
      <button type="button" disabled={page === 1} onClick={() => changePage(page - 1)}>上一页</button>
      <select aria-label="跳转到页" value={page} onChange={(event) => changePage(Number(event.target.value))}>
        {Array.from({ length: pageCount }, (_, i) => <option key={i} value={i + 1}>{i + 1} / {pageCount}</option>)}
      </select>
      <button type="button" disabled={page === pageCount} onClick={() => changePage(page + 1)}>下一页</button>
    </div>
  ) : null;
  const { videos: activeTierTotalVideoCount, overLimit: activeTierMaintenanceCount, stale: activeTierGovernanceCount } =
    listData?.summary ?? { videos: 0, overLimit: 0, stale: 0 };
  const tierVideoLimits = useMemo(() => new Map(tiers.map((tier) => [tier.id, tier.video_limit])), [tiers]);
  const missingTierStoragePath = !activeScanSource?.path;
  const scanStorageDisabledReason = missingTierStoragePath
    ? '请先在配置中设置该分类的存储目录。'
    : loading
      ? '正在扫描文件夹。'
      : undefined;
  const taskBusy = startingTask || Boolean(activePollingTaskId);
  // Log polling and pane resizing should not rebuild every table row.
  const rowActions = useRef({ onEdit, onDelete, onRefreshActressVideoCount });
  useLayoutEffect(() => {
    rowActions.current = { onEdit, onDelete, onRefreshActressVideoCount };
  });
  const actressRows = useMemo(() => visibleActresses.map((row) => {
    const health = getAssetHealthStatus(row.video_count, tierVideoLimits.get(row.tierId) ?? null);
    const missingEmbyId = row.embyIds.length === 0;
    return (
      <tr key={row.id}>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>
          <ActressNameCell
            name={row.name}
            avatarSrc={row.avatar_path ? localImageSrc(row.avatar_path) : undefined}
            retired={row.status === 'retired'}
            missingEmbyId={missingEmbyId}
          />
        </td>
        {activeAssetMetric ? <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>{row.tierName}</td> : null}
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>{row.video_count}</td>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>{row.cup || '-'}</td>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>{formatActressAge(row.birthday, row.career_to)}</td>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>
          {formatActressCareerDuration(row.career_from, row.career_to)}
        </td>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>
          <span className={`asset-health-badge is-${health}`}>{assetHealthLabel(health)}</span>
        </td>
        <td style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>{formatDisplayDateTime(row.asset_expanded_at)}</td>
        <td className="actress-row-actions" style={{ padding: 8, borderTop: '1px solid var(--line-soft)' }}>
          <button
            aria-label={`刷新 ${row.name} 的影片数量`}
            onClick={() => void rowActions.current.onRefreshActressVideoCount(row.id)}
            disabled={taskBusy}
          >
            刷新
          </button>
          <button aria-label={`编辑演员 ${row.name}`} onClick={() => rowActions.current.onEdit(row, activeAssetMetric ? { returnMetric: activeAssetMetric } : undefined)}>
            编辑
          </button>
          <button aria-label={`删除演员 ${row.name}`} className="danger-action-button" onClick={() => void rowActions.current.onDelete(row.id)} disabled={submitting}>
            删除
          </button>
        </td>
      </tr>
    );
  }), [visibleActresses, tierVideoLimits, taskBusy, submitting, activeAssetMetric]);
  const metricListActionsDisabled = taskBusy || submitting || Boolean(actressListLoadError) || totalActresses === 0;
  const importStorageDisabledReason = taskBusy
    ? '已有任务正在执行。'
    : !storageFolders
      ? '请先扫描文件夹。'
      : storageFolders.length === 0
        ? '没有可导入的一级子文件夹。'
        : undefined;
  const onSortTierActresses = (key: ActressSortKey) => {
    setRequestedPage(1);
    if (tierActressSortKey === key) {
      setTierActressSortDirection((direction) => (direction === 'asc' ? 'desc' : 'asc'));
      return;
    }
    setTierActressSortKey(key);
    setTierActressSortDirection('desc');
  };
  const assetCategoryCards = useMemo(() => buildAssetCategoryCards({
    tiers, distribution: dashboardStats?.m3 ?? [],
  }), [tiers, dashboardStats]);
  const activeActivity = useMemo(
    () => syncTaskState && !isTaskTerminal(syncTaskState)
      ? taskToActivitySnapshot(syncTaskState, activePollingTaskId ?? syncTaskState.taskId ?? 'active-task')
      : null,
    [syncTaskState, activePollingTaskId],
  );
  const historyLines = useMemo(
    () => isLogPaneOpen ? [...activityHistory].reverse().flatMap(formatActivityTerminalLines) : [],
    [activityHistory, isLogPaneOpen],
  );
  const terminalLines = useMemo(
    () => !isLogPaneOpen ? [] : [
      ...historyLines,
      ...(activeActivity ? formatActivityTerminalLines(activeActivity) : []),
      ...(actressEditorActivity ? formatActivityTerminalLines(actressEditorActivity) : []),
    ],
    [historyLines, activeActivity, actressEditorActivity, isLogPaneOpen],
  );
  const hasRunningActivity = Boolean(activeActivity || actressEditorActivity);
  const activityHasFailure = (activity: ActivitySnapshot) =>
    activity.status.startsWith('error:') || activity.events.some((event) => event.result === 'error');
  const historyHasFailure = useMemo(() => activityHistory.some(activityHasFailure), [activityHistory]);
  const hasFailedActivity = historyHasFailure || Boolean(activeActivity && activityHasFailure(activeActivity));
  const retryableSyncTask = useMemo(() => getRetryableSyncTask(syncTaskState), [syncTaskState]);
  const retryableFailureCount = taskBusy ? 0 : retryableSyncTask?.ids.length ?? 0;

  useEffect(() => {
    if (!isLogPaneOpen || terminalLines.length === 0) return;
    const frame = window.requestAnimationFrame(() => {
      activityLogLastLineRef.current?.scrollIntoView({ block: 'center' });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [isLogPaneOpen, terminalLines]);

  if (bootstrap?.migration?.required) {
    const migration = bootstrap.migration;
    return (
      <main className="app-shell setup-shell desktop-surface" style={{ padding: 24, maxWidth: 960 }}>
        <h1 style={{ marginTop: 0 }}>需要升级数据库</h1>
        <p>检测到这是旧版本数据库。JATLAS 需要先升级数据库结构，才能继续使用。</p>
        <p>升级前会自动创建一份备份，确认后才会修改当前数据库文件。</p>

        <div className="setup-choice-grid">
          <section className="setup-choice-card is-primary">
            <span className="setup-choice-kicker">Database Upgrade</span>
            <h2>备份并升级</h2>
            <p>当前数据库版本：v0.{migration.currentVersion}</p>
            <p>需要升级到：v0.{migration.targetVersion}</p>
            <p>备份位置：与当前数据库同目录</p>
            <code>{migration.databasePath}</code>
            <button type="button" onClick={() => void onConfirmDatabaseMigration()} disabled={saving}>
              {saving ? '正在升级...' : '备份并升级数据库'}
            </button>
          </section>

          <section className="setup-choice-card">
            <span className="setup-choice-kicker">Upgrade Steps</span>
            <h2>升级内容</h2>
            <p>升级完成后会自动进入主界面。</p>
            <ul>
              {migration.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
            {migration.backupPath ? <code>{migration.backupPath}</code> : null}
            <button type="button" onClick={() => void onCancelDatabaseMigration()} disabled={saving} style={{ padding: '8px 12px' }}>
              暂不升级
            </button>
          </section>
          {error ? <p style={{ color: 'var(--red)' }}>{error}</p> : null}
        </div>
      </main>
    );
  }

  if (!bootstrap || !bootstrap.configured || !bootstrap.initialized) {
    return (
      <main className="app-shell setup-shell desktop-surface" style={{ padding: 24, maxWidth: 960 }}>
        <h1 style={{ marginTop: 0 }}>JATLAS 初始设置</h1>
        <p>
          第一次使用可以直接开启新的数据，JATLAS 会自动创建本地数据库。已有旧数据时，也可以关联之前的 .db / .sqlite / .sqlite3 文件。
        </p>
        <div className="setup-choice-grid">
          <section className="setup-choice-card is-primary">
            <span className="setup-choice-kicker">推荐 / New Database</span>
            <h2>开启新的数据</h2>
            <p>适合第一次使用。应用会在本机应用数据目录内创建新的 JATLAS 数据库，并自动完成表结构初始化。</p>
            <code>{defaultDatabasePath || selectedDatabasePath || '正在读取默认数据库位置...'}</code>
            <button type="button" onClick={() => void onCreateDefaultDatabase()} disabled={saving || !defaultDatabaseUrl.trim()}>
              {saving ? '正在创建...' : '开启新的数据'}
            </button>
          </section>

          <section className="setup-choice-card">
            <span className="setup-choice-kicker">迁移 / Existing Database</span>
            <h2>关联已有数据</h2>
            <p>适合已经有 JATLAS 旧数据库文件，或需要继续使用之前的本地数据。</p>
            <label>
              数据库文件
              <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                <input
                  readOnly
                  style={{ width: '100%' }}
                  value={selectedDatabasePath}
                  placeholder="请选择 .db / .sqlite / .sqlite3 文件"
                />
                <button type="button" onClick={onSelectDatabaseFile} style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>
                  选择文件
                </button>
              </div>
            </label>
            <button onClick={() => void onSaveConfig()} disabled={saving || !selectedDatabasePath.trim()} style={{ padding: '8px 12px' }}>
              {saving ? '正在关联...' : '关联并进入'}
            </button>
          </section>
          {error ? <p style={{ color: 'var(--red)' }}>{error}</p> : null}
        </div>
      </main>
    );
  }

  return (
    <main
      className="app-shell workspace-shell"
      style={
        {
          '--workspace-splitter-width': isLogPaneOpen ? `${workspaceSplitterWidth}px` : '0px',
          '--log-pane-width': isLogPaneOpen ? `${logPaneWidth}px` : '0px',
        } as CSSProperties
      }
    >
      <section className="function-pane" aria-label="功能区">
        <header className="workspace-header">
          <div className="terminal-title-block">
            <span className="terminal-kicker">本机@JATLAS:~/资产</span>
            <h1>JATLAS 资产控制台</h1>
          </div>
          <div className="workspace-header-actions">
            {!isLogPaneOpen ? (
              <button
                type="button"
                className="activity-log-title-toggle"
                onClick={() => setIsLogPaneOpen(true)}
                aria-expanded={false}
                aria-label="展开操作日志"
              >
                ⇥
              </button>
            ) : null}
          </div>
        </header>

        {!editorView ? (
          <nav className="workspace-tabs" aria-label="功能切换">
            {workspaceTabs.map(({ key, label }) => (
              <button
                key={key}
                className={tab === key ? 'workspace-tab active' : 'workspace-tab'}
                aria-current={tab === key ? 'page' : undefined}
                disabled={saving || submitting}
                onClick={() => {
                  setEditorView(null);
                  setTab(key);
                }}
              >
                {label}
              </button>
            ))}
          </nav>
        ) : null}

        {editorView?.kind === 'actress' ? (
          <ActressEditorToolbar
            pendingFields={pendingActressFields}
            loadingProfile={minnanoFetching}
            saving={submitting}
            hasName={Boolean(actressDraft.name)}
            onBack={onLeaveActress}
            onFetch={() => void onFetchMinnanoProfile()}
            onSave={() => void onSubmitActress()}
          />
        ) : null}

        <div className="operation-pane-body" ref={operationPaneBodyRef}>

      {editorView?.kind === 'tier' ? (
        <section style={{ marginBottom: 16, padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
          <button type="button" onClick={() => setEditorView(null)} disabled={submitting} style={{ marginBottom: 12 }}>
            返回配置
          </button>
          <h2 style={{ marginTop: 0 }}>{editorView.id === null ? '新建分类' : `编辑分类 #${editorView.id}`}</h2>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 150px 150px', gap: 8 }}>
            <label>
              分类名称
              <input placeholder="分类名称" value={tierName} onChange={(e) => setTierName(e.target.value)} />
            </label>
            <label>
              单人影片上限
              <input
                placeholder="空=不限"
                value={tierLimitRaw}
                onChange={(e) => setTierLimitRaw(e.target.value)}
              />
            </label>
            <label>
              分类影片上限
              <input
                placeholder="空=自动"
                value={tierTotalLimitRaw}
                onChange={(e) => setTierTotalLimitRaw(e.target.value)}
              />
            </label>
          </div>
          <label style={{ marginTop: 10 }}>
            存储目录
            <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <input
                style={{ width: '100%' }}
                placeholder="例如 /Volumes/JAV_output/S"
                value={storagePathInput}
                onChange={(e) => setStoragePathInput(e.target.value)}
              />
              <button type="button" onClick={() => void onSelectStorageFolder()} style={{ padding: '8px 12px', whiteSpace: 'nowrap' }}>
                选择目录
              </button>
            </div>
          </label>
          <div style={{ display: 'flex', gap: 8, marginTop: 12 }}>
            <button onClick={() => void onSubmitTier()} disabled={submitting} aria-busy={submitting}>
              保存分类
            </button>
            <button
              type="button"
              onClick={() => {
                resetTierForm();
                setStoragePathInput('');
                setEditorView(null);
              }}
              disabled={submitting}
            >
              取消
            </button>
          </div>
        </section>
      ) : null}

      {activeTierDetail || activeAssetMetric ? (
        <section style={{ marginBottom: 16, padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
          <button type="button" onClick={() => setEditorView(null)} style={{ marginBottom: 12 }}>
            返回资产
          </button>
          {activeTierDetail ? <>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginBottom: 16 }}>
            <div style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>演员数</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{totalActresses}</div>
            </div>
            <div style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>影片总数</div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{activeTierTotalVideoCount}</div>
            </div>
            <div style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }} title={assetMetricCopy.actressesAtOrOverLimit.description}>
                {assetMetricCopy.actressesAtOrOverLimit.label}
              </div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{activeTierMaintenanceCount}</div>
            </div>
            <div style={{ padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
              <div style={{ fontSize: 12, color: 'var(--muted)' }} title={assetMetricCopy.profileNotUpdatedSixMonths.description}>
                {assetMetricCopy.profileNotUpdatedSixMonths.label}
              </div>
              <div style={{ fontSize: 20, fontWeight: 700 }}>{activeTierGovernanceCount}</div>
            </div>
          </div>

          <h3 style={{ marginTop: 0 }}>分类批量管理</h3>
          <div style={{ display: 'grid', gap: 10, marginBottom: 16 }}>
            {activeStoragePath ? (
              <p style={{ margin: 0 }}>
                <strong>存储目录：</strong> <code>{activeStoragePath}</code>
              </p>
            ) : null}
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
              <span className="disabled-action-tip" title={scanStorageDisabledReason}>
                <button
                  type="button"
                  onClick={() => void onScanStorage()}
                  disabled={Boolean(scanStorageDisabledReason)}
                  aria-busy={loading}
                >
                  扫描文件夹
                </button>
              </span>
              <span className="disabled-action-tip" title={importStorageDisabledReason}>
                <button
                  type="button"
                  onClick={() => void onBatchImportStorageFolders(activeTierDetail.id)}
                  disabled={Boolean(importStorageDisabledReason)}
                  aria-busy={taskBusy}
                >
                  导入演员
                </button>
              </span>
              <button type="button" onClick={() => void onTierSyncEmbyIds(activeTierDetail.id)} disabled={taskBusy}>
                批量补全 Emby ID
              </button>
              <button type="button" onClick={() => void onTierBulkVideoSync(activeTierDetail.id)} disabled={taskBusy}>
                批量刷新影片数量
              </button>
            </div>
          </div>
          </> : null}
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 16, marginBottom: 10 }}>
            <h3 style={{ margin: 0 }}>{activeAssetMetric ? `${assetActressMetricLabels[activeAssetMetric]} · ${actressListLoaded ? totalActresses : '—'}` : '当前分类演员'}</h3>
            {activeTierDetail ? <button type="button" onClick={() => onCreateActress(activeTierDetail.id)}>
              新增演员
            </button> : null}
          </div>
          {activeAssetMetric ? (
            <div className="asset-metric-list-actions">
              <div role="group" aria-label="名单批量操作" aria-describedby="asset-metric-list-scope">
                <button type="button" onClick={() => void onMetricListSync(activeAssetMetric, 'emby-id-sync')} disabled={metricListActionsDisabled}>
                  批量补全 Emby ID
                </button>
                <button type="button" onClick={() => void onMetricListSync(activeAssetMetric, 'video-count-sync')} disabled={metricListActionsDisabled}>
                  批量刷新影片数量
                </button>
              </div>
              <small id="asset-metric-list-scope">处理本名单全部演员</small>
            </div>
          ) : null}
          <div ref={listTop} className="actress-list-tools">
            <input
              value={query}
              onChange={(e) => { setQuery(e.target.value); setRequestedPage(1); }}
              placeholder={activeAssetMetric === 'all' ? '按姓名、别名或英文名搜索'
                : activeAssetMetric ? '在当前列表内搜索演员' : '在当前分类内搜索演员'}
              style={{ minWidth: 260 }}
            />
            {pagination}
          </div>
          <div style={{ border: '1px solid var(--line)', borderRadius: 0, overflowX: 'auto' }}>
            <table className="actress-list-table" style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ background: 'transparent' }}>
                  <th style={{ textAlign: 'left', padding: 8 }}>演员</th>
                  {activeAssetMetric ? <th style={{ textAlign: 'left', padding: 8 }}>所属分类</th> : null}
                  <th style={{ textAlign: 'left', padding: 8 }}>
                    <button type="button" className="table-sort-button" onClick={() => onSortTierActresses('video_count')}>
                      影片 {sortIndicator(tierActressSortKey === 'video_count', tierActressSortDirection)}
                    </button>
                  </th>
                  <th style={{ textAlign: 'left', padding: 8 }}>
                    <button type="button" className="table-sort-button" onClick={() => onSortTierActresses('cup')}>
                      罩杯 {sortIndicator(tierActressSortKey === 'cup', tierActressSortDirection)}
                    </button>
                  </th>
                  <th style={{ textAlign: 'left', padding: 8 }}>
                    <button type="button" className="table-sort-button" onClick={() => onSortTierActresses('age')}>
                      年龄 {sortIndicator(tierActressSortKey === 'age', tierActressSortDirection)}
                    </button>
                  </th>
                  <th style={{ textAlign: 'left', padding: 8 }}>
                    <button type="button" className="table-sort-button" onClick={() => onSortTierActresses('career_duration')}>
                      从业时长 {sortIndicator(tierActressSortKey === 'career_duration', tierActressSortDirection)}
                    </button>
                  </th>
                  <th style={{ textAlign: 'left', padding: 8 }}>资产状态</th>
                  <th style={{ textAlign: 'left', padding: 8 }}>
                    <button type="button" className="table-sort-button" onClick={() => onSortTierActresses('asset_expanded_at')}>
                      资产扩增时间 {sortIndicator(tierActressSortKey === 'asset_expanded_at', tierActressSortDirection)}
                    </button>
                  </th>
                  <th style={{ textAlign: 'left', padding: 8 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {actressRows}
                {visibleActresses.length === 0 ? (
                  <tr>
                    <td style={{ padding: 10 }} colSpan={activeAssetMetric ? 9 : 8}>
                      {actressListLoadError ?? (!actressListLoaded ? '正在加载演员…'
                        : query.trim() ? '没有符合搜索条件的演员。'
                          : activeAssetMetric ? '当前指标下没有演员。' : '当前分类下没有演员。')}
                    </td>
                  </tr>
                ) : null}
              </tbody>
            </table>
          </div>
          {pagination}
        </section>
      ) : null}

      {editorView?.kind === 'actress' ? (
        <section style={{ marginBottom: 16, padding: 12, border: '1px solid var(--line)', borderRadius: 0 }}>
          <h2 style={{ marginTop: 0 }}>{name.trim() ? `${name.trim()} - 女优信息` : '新增演员 - 女优信息'}</h2>
          <fieldset className="entity-form-sections" disabled={submitting || minnanoFetching} aria-label="演员资料">
            <section className="entity-form-section">
              <h3>资产信息</h3>
              <div className="entity-form-grid">
                <label>
                  演员名称
                  <input placeholder="演员名称" value={name} onChange={(e) => {
                    discardPendingProfileLookup();
                    setName(e.target.value);
                  }} />
                </label>
                <label>
                  所属分类
                  <select value={tierId} onChange={(e) => setTierId(Number(e.target.value))}>
                    {tiers.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  影片数量
                  <input
                    type="number"
                    min={0} step={1} max={2147483647}
                    placeholder="影片数量"
                    value={videoCount}
                    onChange={(e) => setVideoCount(Number(e.target.value))}
                  />
                </label>
                <label className="entity-form-field-wide">
                  Emby ID
                  <input
                    placeholder="多个 ID 用英文逗号分隔"
                    value={embyIdsInput}
                    onChange={(e) => setEmbyIdsInput(e.target.value)}
                  />
                </label>
              </div>
            </section>

            <section className="entity-form-section">
              <h3>数据源</h3>
              <div className="entity-form-grid">
                <div className="entity-form-field-wide avatar-editor">
                  <div className="avatar-preview-frame">
                    {avatarPathInput ? <img src={localImageSrc(avatarPathInput)} alt={`${name || '演员'}头像`} /> : <span>无头像</span>}
                  </div>
                  <div className="avatar-editor-actions">
                    <button type="button" onClick={() => void onSelectAvatarFile()} disabled={!name.trim()}>
                      选择头像
                    </button>
                    <button type="button" onClick={() => setAvatarPathInput('')} disabled={!avatarPathInput.trim()}>
                      移除头像
                    </button>
                    {avatarPathInput ? <code>{avatarPathInput}</code> : null}
                  </div>
                </div>
                <label className="entity-form-field-wide">
                  Minnano 网页地址 / Minnano URL
                  <input
                    placeholder="例如 https://www.minnano-av.com/actress832690.html"
                    value={minnanoUrlInput}
                    onChange={(e) => {
                      discardPendingProfileLookup();
                      setMinnanoUrlInput(e.target.value);
                    }}
                  />
                </label>
              </div>
            </section>

            <section className="entity-form-section">
              <h3>女优情报</h3>
              <div className="entity-form-grid">
                <label>
                  英文名 / roman
                  <input placeholder="例如 Okuda Saki" value={romanInput} onChange={(e) => setRomanInput(e.target.value)} />
                </label>
                <label className="entity-form-field-wide">
                  别名 / aliases
                  <input placeholder="例如 のんちゃん, のんたん" value={aliasesInput} onChange={(e) => setAliasesInput(e.target.value)} />
                </label>
                <label>
                  出生日期 / birthday
                  <input placeholder="例如 1997年03月12日" value={birthdayInput} onChange={(e) => setBirthdayInput(e.target.value)} />
                </label>
                <label>
                  罩杯 / cup
                  <input placeholder="例如 A" value={cupInput} onChange={(e) => setCupInput(e.target.value)} />
                </label>
                <label>
                  胸围 / bust
                  <input placeholder="例如 77" value={bustInput} onChange={(e) => setBustInput(e.target.value)} />
                </label>
                <label>
                  腰围 / waist
                  <input placeholder="例如 54" value={waistInput} onChange={(e) => setWaistInput(e.target.value)} />
                </label>
                <label>
                  臀围 / hip
                  <input placeholder="例如 85" value={hipInput} onChange={(e) => setHipInput(e.target.value)} />
                </label>
                <label>
                  出演开始 / career from
                  <input placeholder="例如 2012" value={careerFromInput} onChange={(e) => setCareerFromInput(e.target.value)} />
                </label>
                <label>
                  出演结束 / career to
                  <input placeholder="空=至今" value={careerToInput} onChange={(e) => setCareerToInput(e.target.value)} />
                </label>
                <label className="entity-form-field-wide">
                  标签 / tags
                  <input
                    placeholder="例如 微乳, 低身長, ロリ, 美人"
                    value={profileTagsInput}
                    onChange={(e) => setProfileTagsInput(e.target.value)}
                  />
                </label>
              </div>
            </section>
          </fieldset>
        </section>
      ) : null}

      {!editorView && tab === 'intro' ? <IntroPage /> : null}

      {!editorView && tab === 'assets' && dashboardStats && assetChart ? (
        <AssetsOverview
          stats={dashboardStats}
          chart={assetChart}
          categories={assetCategoryCards}
          onOpenMetric={openAssetMetric}
          onOpenCategory={(id) => {
            const tier = tiers.find((row) => row.id === id);
            if (tier) void onOpenTierDetail(tier);
          }}
        />
      ) : null}

      {!editorView && tab === 'assets' && (!dashboardStats || !assetChart) ? <p>正在加载资产...</p> : null}

      {!editorView && tab === 'config' ? (
        <SettingsPage
          databasePath={selectedDatabasePath || databasePathFromUrl(databaseUrl)}
          themeMode={themeMode}
          embyServerUrl={embyServerUrl}
          embyApiKey={embyApiKey}
          saving={saving}
          submitting={submitting}
          tiers={tiers}
          tierStoragePaths={tierStoragePaths}
          onSelectDatabase={() => void onSelectDatabaseFile()}
          onThemeChange={(mode) => void onChangeThemeMode(mode)}
          onEmbyServerUrlChange={setEmbyServerUrl}
          onEmbyApiKeyChange={setEmbyApiKey}
          onSave={() => void onSaveRuntimeSettings()}
          onCreateTier={onCreateTier}
          onEditTier={onEditTier}
          onDeleteTier={(id) => void onDeleteTier(id)}
        />
      ) : null}

          {error ? <p role="alert" style={{ color: 'var(--red)' }}>{error}</p> : null}
        </div>
      </section>

      <div
        className={`workspace-splitter ${isLogPaneOpen ? '' : 'is-disabled'}`}
        role="separator"
        tabIndex={isLogPaneOpen ? 0 : -1}
        aria-label="调整功能区和日志区宽度"
        aria-orientation="vertical"
        aria-valuemin={minFunctionPaneWidth}
        aria-valuemax={maxFunctionPaneWidth}
        aria-valuenow={functionPaneWidth}
        onMouseDown={isLogPaneOpen ? onStartWorkspaceResize : undefined}
        onKeyDown={onWorkspaceSplitterKeyDown}
      >
        <span />
      </div>

      <ActivityLogPane
        open={isLogPaneOpen}
        running={hasRunningActivity}
        failed={hasFailedActivity}
        hasActivities={hasRunningActivity || activityHistory.length > 0}
        lines={terminalLines}
        pendingActressFields={editorView?.kind === 'actress' ? pendingActressFields : undefined}
        bodyRef={activityLogBodyRef}
        lastLineRef={activityLogLastLineRef}
        onCancel={activePollingTaskId ? () => void onCancelSyncTask() : undefined}
        retryFailureCount={retryableFailureCount}
        onRetry={retryableFailureCount > 0 ? () => void onRetryFailedTierSync() : undefined}
        onClose={() => setIsLogPaneOpen(false)}
      />
    </main>
  );
}
