import { memo, useState, type MutableRefObject } from 'react';
import type { ActivityTerminalLine } from '../activityTerminalFormatting';

type ActivityLogPaneProps = {
  open: boolean;
  running: boolean;
  failed: boolean;
  hasActivities: boolean;
  lines: ActivityTerminalLine[];
  pendingActressFields?: number;
  bodyRef: MutableRefObject<HTMLDivElement | null>;
  lastLineRef: MutableRefObject<HTMLDivElement | null>;
  onCancel?: () => void;
  retryFailureCount?: number;
  onRetry?: () => void;
  onClose: () => void;
};

// Keep all archived events available without mounting an unbounded DOM during a batch.
const TerminalOutput = memo(function TerminalOutput({ lines, lastLineRef }: Pick<ActivityLogPaneProps, 'lines' | 'lastLineRef'>) {
  const [limit, setLimit] = useState(500);
  const hidden = Math.max(0, lines.length - limit);
  return (
    <div className="activity-terminal-output" aria-label="终端日志输出">
      {hidden > 0 ? (
        <button type="button" onClick={() => setLimit((count) => count + 500)}>
          查看更早的日志（还有 {hidden} 行）
        </button>
      ) : null}
      {lines.slice(hidden).map((line, index) => (
        <div className={`activity-terminal-line is-${line.kind}${line.tone ? ` tone-${line.tone}` : ''}`}
          key={line.id} ref={hidden + index === lines.length - 1 ? lastLineRef : undefined}>
          {line.text}
        </div>
      ))}
    </div>
  );
});

export function ActivityLogPane(props: ActivityLogPaneProps) {
  return (
    <aside className={`activity-log-pane ${props.open ? 'is-open' : 'is-collapsed'} ${props.running ? 'is-running' : ''} ${props.failed ? 'has-failure' : ''}`} aria-label="操作日志">
      <header className="activity-panel-header activity-log-header">
        <div><h2>操作日志</h2><p>{props.running ? '有任务正在执行' : props.failed ? '最近操作中存在失败项' : '最近的数据库操作与批量任务'}</p></div>
        {props.open ? (
          <div className="activity-log-actions">
            {props.onCancel ? <button type="button" onClick={props.onCancel}>取消任务</button> : null}
            {props.onRetry && props.retryFailureCount ? (
              <button type="button" onClick={props.onRetry}>重试失败项 ({props.retryFailureCount})</button>
            ) : null}
            <button type="button" className="activity-log-title-toggle is-in-log-pane" onClick={props.onClose} aria-expanded="true" aria-label="折叠操作日志">⇤</button>
          </div>
        ) : null}
      </header>
      {props.open ? (
        <div className="activity-panel-body activity-log-body" ref={props.bodyRef}>
          {!props.hasActivities ? <div className="activity-empty">暂无操作日志。</div> : (
            <TerminalOutput lines={props.lines} lastLineRef={props.lastLineRef} />
          )}
        </div>
      ) : null}
      {props.open && props.pendingActressFields !== undefined ? (
        <p className="activity-log-draft-status" role="status">
          {props.pendingActressFields > 0 ? `有 ${props.pendingActressFields} 项更改待保存` : '暂无待保存的更改'}
        </p>
      ) : null}
    </aside>
  );
}
