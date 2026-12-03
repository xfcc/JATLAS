import { useEffect, useRef, useState } from 'react';
import type { DesktopActressSearchResult } from '../../../core/desktopDataService';

type Props = {
  open: boolean;
  onClose: () => void;
  onSelect: (result: DesktopActressSearchResult, action: 'locate' | 'edit') => Promise<void>;
};

export function GlobalActressSearch({ open, onClose, onSelect }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState('');
  const term = query.trim();
  const [response, setResponse] = useState<{ term: string; rows: DesktopActressSearchResult[]; failed?: boolean } | null>(null);
  const [selected, setSelected] = useState(0);
  const [busy, setBusy] = useState(false);
  const [actionError, setActionError] = useState('');
  const rows = response?.term === term ? response.rows : [];
  const selectedIndex = Math.min(selected, rows.length - 1);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      searchInputRef.current?.focus();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!open || !term) return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void window.desktopApi.searchActresses(term).then(
        (rows) => { if (!cancelled) setResponse({ term, rows }); },
        () => { if (!cancelled) setResponse({ term, rows: [], failed: true }); },
      );
    }, 160);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, term]);

  useEffect(() => {
    if (open && selectedIndex >= 0) {
      dialogRef.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
    }
  }, [open, selectedIndex]);

  async function select(result: DesktopActressSearchResult, action: 'locate' | 'edit') {
    if (busy) return;
    setBusy(true);
    setActionError('');
    try {
      await onSelect(result, action);
    } catch (error) {
      setActionError(error instanceof Error ? error.message : '无法打开演员记录。');
    } finally {
      setBusy(false);
    }
  }

  let status = '';
  if (term && response?.term !== term) status = '正在搜索…';
  else if (term && response?.failed) status = '搜索失败，请关闭后重新打开搜索。';
  else if (term && !rows.length) status = '没有找到匹配的演员。';
  else if (rows.length === 30) status = '显示前 30 条结果，可继续缩小搜索范围。';

  return (
    <dialog
      className="global-actress-search"
      ref={dialogRef}
      aria-labelledby="global-actress-search-title"
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onClose();
      }}
    >
      <div className="global-actress-search-header">
        <h2 id="global-actress-search-title">全局演员搜索</h2>
        <button type="button" onClick={onClose} disabled={busy} aria-label="关闭全局演员搜索">关闭</button>
      </div>
      <input
        ref={searchInputRef}
        aria-label="搜索姓名、别名或英文名"
        placeholder="搜索姓名、别名或英文名"
        value={query}
        readOnly={busy}
        onChange={(event) => {
          setQuery(event.target.value);
          setSelected(0);
          setResponse(null);
          setActionError('');
        }}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || busy || selectedIndex < 0) return;
          if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
            event.preventDefault();
            setSelected(Math.max(0, Math.min(rows.length - 1, selectedIndex + (event.key === 'ArrowDown' ? 1 : -1))));
          }
          if (event.key === 'Enter') {
            event.preventDefault();
            void select(rows[selectedIndex], event.ctrlKey || event.metaKey ? 'edit' : 'locate');
          }
        }}
      />
      {status ? <p role="status">{status}</p> : null}
      {actionError ? <p role="alert">{actionError}</p> : null}
      {rows.length ? (
        <ul className="global-actress-search-results" aria-label="全局搜索结果">
          {rows.map((result, index) => (
            <li key={result.id} data-selected={index === selectedIndex} aria-current={index === selectedIndex ? 'true' : undefined}>
              <div><strong>{result.name}</strong><small>{result.tierName}{result.status === 'retired' ? ' · 引退' : ''}</small></div>
              <button type="button" aria-label={`定位演员 ${result.name}`} disabled={busy} onClick={() => void select(result, 'locate')}>定位</button>
              <button type="button" aria-label={`打开演员详情 ${result.name}`} disabled={busy} onClick={() => void select(result, 'edit')}>详情</button>
            </li>
          ))}
        </ul>
      ) : null}
    </dialog>
  );
}
