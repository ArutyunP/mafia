import type { Composition } from '../api/protocol';
import { startBlockReason } from '../lib/settings';

interface StartBarProps {
  playerCount: number;
  composition: Composition;
  connected: boolean;
  starting: boolean;
  onStart: () => void;
}

/** Кнопка старта с текстовой причиной блокировки (§4.5.1, H-2). */
export function StartBar({ playerCount, composition, connected, starting, onStart }: StartBarProps) {
  const reason = startBlockReason({ playerCount, composition, connected });
  const disabled = reason !== null || starting;

  return (
    <div className="start-bar">
      {reason && <p className="start-reason">{reason}</p>}
      <button
        type="button"
        className="button button-primary button-large"
        disabled={disabled}
        onClick={onStart}
      >
        {starting ? 'Начинаем…' : 'Начать игру'}
      </button>
      {!reason && !starting && (
        <p className="start-hint">Игроки получат роли сразу после нажатия.</p>
      )}
    </div>
  );
}
