import type { ConnectionStatus as Status } from '../lib/socket';
import { navigate } from '../lib/router';
import { ConnectionStatus } from './ConnectionStatus';

/** Верхняя полоса: возврат на развилку и индикатор связи. */
export function TopBar({ status }: { status?: Status }) {
  return (
    <header className="topbar">
      <button type="button" className="brand" onClick={() => navigate('/')} aria-label="На главную">
        Мафия
      </button>
      {status && <ConnectionStatus status={status} />}
    </header>
  );
}
