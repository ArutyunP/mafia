import { useEffect, useState } from 'react';
import type { PlayerView } from '../api/protocol';
import { formatSeat } from '../lib/format';

export interface HostSeatControls {
  busy: boolean;
  onKick: (playerId: string) => void;
  onMove: (playerId: string, direction: -1 | 1) => void;
}

interface SeatListProps {
  players: PlayerView[];
  hostControls?: HostSeatControls;
}

/** Список мест в едином формате `1. Ник` (Н-3) с управлением ведущего. */
export function SeatList({ players, hostControls }: SeatListProps) {
  const [pendingKick, setPendingKick] = useState<string | null>(null);

  useEffect(() => {
    if (pendingKick && !players.some((player) => player.id === pendingKick)) {
      setPendingKick(null);
    }
  }, [players, pendingKick]);

  if (players.length === 0) {
    return <p className="muted">Пока никого нет. Отправьте игрокам ссылку или QR-код.</p>;
  }

  return (
    <ol className="seat-list">
      {players.map((player, index) => {
        const isFirst = index === 0;
        const isLast = index === players.length - 1;
        const confirming = pendingKick === player.id;
        return (
          <li key={player.id} className="seat-row">
            <span className="seat-line">
              {formatSeat(player.seat, player.nick)}
              {player.isBot && <span aria-label="бот"> 🤖</span>}
            </span>
            <span
              className={`seat-connection ${
                player.isBot || player.connected ? 'is-online' : 'is-offline'
              }`}
            >
              <span className="dot" aria-hidden="true" />
              {player.isBot ? 'бот' : player.connected ? 'на связи' : 'отключён'}
            </span>
            {hostControls && (
              <div className="seat-actions">
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Переставить ${formatSeat(player.seat, player.nick)} выше`}
                  disabled={hostControls.busy || isFirst}
                  onClick={() => hostControls.onMove(player.id, -1)}
                >
                  ↑
                </button>
                <button
                  type="button"
                  className="icon-button"
                  aria-label={`Переставить ${formatSeat(player.seat, player.nick)} ниже`}
                  disabled={hostControls.busy || isLast}
                  onClick={() => hostControls.onMove(player.id, 1)}
                >
                  ↓
                </button>
                {confirming ? (
                  <>
                    <button
                      type="button"
                      className="button button-danger button-small"
                      disabled={hostControls.busy}
                      onClick={() => {
                        setPendingKick(null);
                        hostControls.onKick(player.id);
                      }}
                    >
                      Точно убрать
                    </button>
                    <button
                      type="button"
                      className="button button-quiet button-small"
                      onClick={() => setPendingKick(null)}
                    >
                      Отмена
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="button button-quiet button-small"
                    aria-label={`Убрать игрока ${formatSeat(player.seat, player.nick)}`}
                    disabled={hostControls.busy}
                    onClick={() => setPendingKick(player.id)}
                  >
                    Убрать
                  </button>
                )}
              </div>
            )}
          </li>
        );
      })}
    </ol>
  );
}
