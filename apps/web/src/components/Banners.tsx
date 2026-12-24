import type { ErrorPayload } from '../api/protocol';
import { errorDetails, errorText } from '../lib/errors';

interface ErrorBannerProps {
  error: ErrorPayload | null;
  onDismiss?: () => void;
}

/** Понятное сообщение об ошибке с деталями и кнопкой закрытия. */
export function ErrorBanner({ error, onDismiss }: ErrorBannerProps) {
  if (!error) {
    return null;
  }
  const details = errorDetails(error);
  return (
    <div className="banner banner-error" role="alert">
      <div className="banner-text">
        <p>{errorText(error)}</p>
        {details.length > 0 && (
          <ul className="banner-details">
            {details.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        )}
      </div>
      {onDismiss && (
        <button type="button" className="banner-close" onClick={onDismiss} aria-label="Закрыть сообщение">
          ×
        </button>
      )}
    </div>
  );
}

interface NoticeBannerProps {
  notice: string | null;
  onDismiss?: () => void;
}

export function NoticeBanner({ notice, onDismiss }: NoticeBannerProps) {
  if (!notice) {
    return null;
  }
  return (
    <div className="banner banner-notice" role="status">
      <span className="banner-text">{notice}</span>
      {onDismiss && (
        <button type="button" className="banner-close" onClick={onDismiss} aria-label="Закрыть сообщение">
          ×
        </button>
      )}
    </div>
  );
}
