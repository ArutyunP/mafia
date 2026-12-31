import type { ConnectionStatus as Status } from '../lib/socket';
import { navigate } from '../lib/router';
import { ConnectionStatus } from './ConnectionStatus';
import { useBackdrop, type Backdrop } from '../lib/backdrop';

/** Верхняя полоса: возврат на развилку и индикатор связи. */
export function TopBar({ status }: { status?: Status }) {
  const { backdrop, setBackdrop } = useBackdrop();
  return (
    <header className="topbar">
      <button type="button" className="brand" onClick={() => navigate('/')} aria-label="На главную">
        Мафия
      </button>
      <div className="topbar-actions">
        <label className="backdrop-select">
          <span>Фон</span>
          <select aria-label="Фон сайта" value={backdrop} onChange={(event) => setBackdrop(event.target.value as Backdrop)}>
            <option value="classic">Классический</option>
            <option value="city">Ночной город</option>
            <option value="table">Карточный стол</option>
          </select>
        </label>
        {status && <ConnectionStatus status={status} />}
      </div>
    </header>
  );
}
