import { useEffect, useMemo, useState } from 'react';
import type { GameSummary, RoomSummaryPayload } from '../api/protocol';
import { formatDuration } from '../lib/format';
import { ROLE_NAMES, WINNER_LABELS } from '../lib/phases';
import { fetchRoomSummary, formatGameDate } from '../lib/stats';

interface HistoryPanelProps {
  code: string;
  /** Меняется после завершения партии — история перезагружается. */
  refreshKey?: string | number | null;
  /** Подмена загрузчика в тестах; по умолчанию HTTP `/api/games/:code/summary`. */
  loadSummary?: (code: string) => Promise<RoomSummaryPayload>;
}

function outcomeOf(game: GameSummary, seat: number): string {
  const player = game.roles.find((row) => row.seat === seat);
  if (!player) {
    return '—';
  }
  if (player.alive) {
    return player.win ? 'выжил · победа' : 'выжил';
  }
  if (player.eliminatedAtRound === null) {
    return player.win ? 'выбыл · победа' : 'выбыл';
  }
  return player.win
    ? `выбыл в раунде ${player.eliminatedAtRound} · победа`
    : `выбыл в раунде ${player.eliminatedAtRound}`;
}

/** H-9: история партий комнаты, итоги выбранной и агрегат по никам. */
export function HistoryPanel({ code, refreshKey = null, loadSummary }: HistoryPanelProps) {
  const [summary, setSummary] = useState<RoomSummaryPayload | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!code) {
      setSummary(null);
      return;
    }
    let cancelled = false;
    const load = loadSummary ?? fetchRoomSummary;
    setLoading(true);
    setError(null);

    load(code)
      .then((payload) => {
        if (cancelled) {
          return;
        }
        setSummary(payload);
        setSelectedId((current) => {
          if (current !== null && payload.games.some((game) => game.gameId === current)) {
            return current;
          }
          return payload.games[0]?.gameId ?? null;
        });
      })
      .catch((reason: unknown) => {
        if (cancelled) {
          return;
        }
        setError(
          reason instanceof Error && reason.message
            ? reason.message
            : 'Не удалось загрузить историю партий.',
        );
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [code, refreshKey, loadSummary, attempt]);

  const games = summary?.games ?? [];
  const selected = useMemo(
    () => games.find((game) => game.gameId === selectedId) ?? games[0] ?? null,
    [games, selectedId],
  );

  return (
    <section className="panel history-panel" aria-labelledby="history-title">
      <div className="panel-head">
        <h2 id="history-title">История комнаты</h2>
        {games.length > 0 && (
          <span className="muted">
            {games.length} {games.length === 1 ? 'партия' : 'партий'}
          </span>
        )}
      </div>

      {loading && games.length === 0 && <p className="muted">Загружаем историю партий…</p>}

      {error && (
        <div className="banner banner-error" role="alert">
          {error}
          <button
            type="button"
            className="button button-secondary history-retry"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Повторить
          </button>
        </div>
      )}

      {!loading && !error && games.length === 0 && (
        <p className="muted">
          Партий пока нет. Завершите первую партию — итоги появятся здесь и сохранятся
          после перезапуска сервера.
        </p>
      )}

      {games.length > 0 && (
        <>
          <ul className="history-games" aria-label="Партии комнаты">
            {games.map((game) => {
              const active = game.gameId === selected?.gameId;
              return (
                <li key={game.gameId || game.number}>
                  <button
                    type="button"
                    className={active ? 'history-game is-active' : 'history-game'}
                    aria-pressed={active}
                    onClick={() => setSelectedId(game.gameId)}
                  >
                    <span className="history-game-title">Партия №{game.number}</span>
                    <span className="history-game-winner">{WINNER_LABELS[game.winner]}</span>
                    <span className="history-game-meta">
                      {formatDuration(game.durationSec)}
                      {formatGameDate(game.startedAt)
                        ? ` · ${formatGameDate(game.startedAt)}`
                        : ''}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>

          {selected && (
            <div className="history-details">
              <h3>
                Партия №{selected.number} · {WINNER_LABELS[selected.winner]}
              </h3>
              <p className="muted">
                Длительность: {formatDuration(selected.durationSec)}
                {formatGameDate(selected.startedAt)
                  ? ` · старт ${formatGameDate(selected.startedAt)}`
                  : ''}
              </p>
              <ul className="final-roles" aria-label={`Роли партии №${selected.number}`}>
                {selected.roles.map((row) => (
                  <li key={row.seat} className={row.win ? 'final-role is-win' : 'final-role'}>
                    <span className="views-seat">№{row.seat}</span>
                    <span className="final-nick">{row.nick}</span>
                    <span className="final-role-name">{ROLE_NAMES[row.role]}</span>
                    <span className="final-status">{outcomeOf(selected, row.seat)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {summary && summary.nicks.length > 0 && (
            <div className="history-nicks">
              <h3>Игроки комнаты за всё время</h3>
              <div className="history-table-wrap">
                <table className="history-table">
                  <thead>
                    <tr>
                      <th scope="col">Ник</th>
                      <th scope="col">Партий</th>
                      <th scope="col">Побед</th>
                      <th scope="col">Мафия</th>
                      <th scope="col">Город</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.nicks.map((nick) => (
                      <tr key={nick.nick}>
                        <th scope="row">{nick.nick}</th>
                        <td>{nick.games}</td>
                        <td>{nick.wins}</td>
                        <td>{nick.asMafia}</td>
                        <td>{nick.asCity}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="hint">
                Ники сравниваются без учёта регистра и пробелов по краям.
              </p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
