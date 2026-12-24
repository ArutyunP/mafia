import type { ConnectionStatus as Status } from '../lib/socket';

const LABELS: Record<Status, string> = {
  connected: 'На связи',
  connecting: 'Подключаемся…',
  disconnected: 'Нет связи — переподключаемся',
};

/** Индикатор соединения; изменения объявляются скринридером. */
export function ConnectionStatus({ status }: { status: Status }) {
  return (
    <span className={`connection connection-${status}`} role="status" aria-live="polite">
      <span className="connection-dot" aria-hidden="true" />
      {LABELS[status]}
    </span>
  );
}
