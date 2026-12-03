type ActressNameCellProps = {
  name: string;
  avatarSrc?: string;
  retired: boolean;
  missingEmbyId: boolean;
};

export function ActressNameCell({ name, avatarSrc, retired, missingEmbyId }: ActressNameCellProps) {
  const [initial] = name.trim();
  return (
    <span className="actress-name-cell">
      <span className="actress-avatar" aria-hidden="true">
        {initial ?? '?'}
        {avatarSrc ? (
          <img
            key={avatarSrc}
            className="actress-avatar-thumb"
            src={avatarSrc}
            alt=""
            loading="lazy"
            decoding="async"
            onError={(event) => { event.currentTarget.hidden = true; }}
          />
        ) : null}
      </span>
      <span className="actress-name-content">
        <span className="actress-name-text">
          {name}
          {retired ? <span className="actress-retired-marker" role="img" aria-label="引退" title="引退" /> : null}
        </span>
        {missingEmbyId ? (
          <span className="actress-name-markers">
            <span className="missing-emby-marker" title="未绑定 Emby ID" aria-label="未绑定 Emby ID">
              [!]
            </span>
          </span>
        ) : null}
      </span>
    </span>
  );
}
