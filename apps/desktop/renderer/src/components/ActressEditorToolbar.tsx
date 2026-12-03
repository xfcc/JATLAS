import { useRef } from 'react';

type Props = {
  pendingFields: number;
  loadingProfile: boolean;
  saving: boolean;
  hasName: boolean;
  onBack: () => void;
  onFetch: () => void;
  onSave: () => void;
};

export function ActressEditorToolbar({
  pendingFields, loadingProfile, saving, hasName, onBack, onFetch, onSave,
}: Props) {
  const discardDialog = useRef<HTMLDialogElement>(null);
  const busy = loadingProfile || saving;

  return (
    <div className="actress-editor-toolbar" role="group" aria-label="演员详情操作">
      <button
        type="button"
        disabled={saving}
        onClick={() => {
          if (!pendingFields) {
            onBack();
            return;
          }
          const dialog = discardDialog.current;
          if (!dialog) return;
          dialog.returnValue = '';
          dialog.showModal();
        }}
      >
        返回演员列表
      </button>
      <div className="actress-editor-actions">
        <button type="button" onClick={onFetch} disabled={busy || !hasName} aria-busy={loadingProfile}>从 Minnano 获取</button>
        <button
          type="button"
          className="actress-editor-save"
          onClick={onSave}
          disabled={busy || !hasName || pendingFields === 0}
          aria-busy={saving}
        >
          保存演员
        </button>
      </div>
      <dialog
        className="actress-discard-dialog"
        ref={discardDialog}
        aria-labelledby="discard-actress-heading"
        onClose={(event) => {
          if (event.currentTarget.returnValue === 'discard') onBack();
        }}
      >
        <h2 id="discard-actress-heading">有未保存的更改</h2>
        <p>放弃更改后将返回演员列表。</p>
        <form method="dialog">
          <button value="keep" autoFocus>继续编辑</button>
          <button value="discard">放弃更改并返回</button>
        </form>
      </dialog>
    </div>
  );
}
