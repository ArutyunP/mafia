interface RemoteNoticeProps {
  /** Текст подсказки приватности (§4.6.5, UI-12). */
  hint: string;
  /** Кнопка «Понятно»: подсказку можно закрыть. */
  onDismiss?: () => void;
}

/** Предупреждение удалённой игры: наушники, камера, стрим. */
export function RemoteNotice({ hint, onDismiss }: RemoteNoticeProps) {
  return (
    <div className="banner banner-notice remote-notice" role="note" aria-label="Удалённая игра">
      <span className="banner-text">{hint}</span>
      {onDismiss && (
        <button type="button" className="banner-close" onClick={onDismiss} aria-label="Понятно">
          ×
        </button>
      )}
    </div>
  );
}
