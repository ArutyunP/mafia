import type { GameFinishedPayload } from '../api/protocol';
import { formatDuration } from '../lib/format';
import { ROLE_NAMES, WINNER_LABELS } from '../lib/phases';

interface RoleTableProps {
  roles: GameFinishedPayload['roles'];
  mySeat: number | null;
}

/** Таблица ролей финала: место, ник, роль, исход партии (§4.4.2). */
function RoleTable({ roles, mySeat }: RoleTableProps) {
  return (
    <ul className="final-roles" aria-label="Все роли партии">
      {roles.map((row) => (
        <li key={row.seat} className={row.seat === mySeat ? 'final-role is-me' : 'final-role'}>
          <span className="views-seat">№{row.seat}</span>
          <span className="final-nick">{row.nick}</span>
          <span className="final-role-name">{ROLE_NAMES[row.role]}</span>
          <span className="final-status">
            {row.alive
              ? 'выжил'
              : row.eliminatedAtRound === null
                ? 'выбыл'
                : `выбыл в раунде ${row.eliminatedAtRound}`}
          </span>
        </li>
      ))}
    </ul>
  );
}

interface HostFinalPanelProps {
  finished: GameFinishedPayload;
  /** H-8, шаг 9: подтвердить итоги и вернуться в лобби. */
  onNewGame?: () => void;
  newGameBusy?: boolean;
}

/** H-8: победитель, таблица ролей, длительность и возврат в лобби. */
export function HostFinalPanel({ finished, onNewGame, newGameBusy = false }: HostFinalPanelProps) {
  return (
    <section className="panel final-panel" aria-labelledby="host-final-title">
      <p className="eyebrow">Партия завершена</p>
      <h1 id="host-final-title">{WINNER_LABELS[finished.winner]}</h1>
      <p className="final-duration">
        Длительность: {formatDuration(finished.durationSec)}
      </p>
      <RoleTable roles={finished.roles} mySeat={null} />
      <p className="hint">
        Игроки и места сохранятся — можно сразу начинать следующую партию в этой же
        комнате.
      </p>
      {onNewGame && (
        <button
          type="button"
          className="button button-primary button-large"
          onClick={onNewGame}
          disabled={newGameBusy}
        >
          {newGameBusy ? 'Возвращаемся в лобби…' : 'Новая партия'}
        </button>
      )}
    </section>
  );
}

interface PlayerFinalPanelProps {
  finished: GameFinishedPayload;
  mySeat: number | null;
}

/** P-11: победитель, все роли партии и своя роль крупно. */
export function PlayerFinalPanel({ finished, mySeat }: PlayerFinalPanelProps) {
  const mine = finished.roles.find((row) => row.seat === mySeat) ?? null;
  return (
    <section className="panel final-panel" aria-labelledby="player-final-title">
      <p className="eyebrow">Партия завершена</p>
      <h1 id="player-final-title">{WINNER_LABELS[finished.winner]}</h1>
      {mine && (
        <p className="day-role">
          Вы были: <strong>{ROLE_NAMES[mine.role]}</strong>
        </p>
      )}
      <RoleTable roles={finished.roles} mySeat={mySeat} />
    </section>
  );
}
