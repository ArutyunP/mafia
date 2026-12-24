import type { DayTimerPayload } from '../api/protocol';
import { useCountdown } from '../lib/useCountdown';

interface HostDayTimerPanelProps {
  timer: DayTimerPayload | null;
  dayTimerSec: number;
  /** Ник говорящего для H-7; номер приходит в timer. */
  speakerNick: string | null;
  paused: boolean;
  busy: boolean;
  onStart: () => void;
  onStop: () => void;
}

function formatClock(seconds: number): string {
  const safe = Math.max(0, seconds);
  const minutes = Math.floor(safe / 60);
  const rest = safe % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}

/** H-7: таймер речи одного игрока (§4.1.8, Д-Т1…Д-Т7). */
export function HostDayTimerPanel({
  timer,
  dayTimerSec,
  speakerNick,
  paused,
  busy,
  onStart,
  onStop,
}: HostDayTimerPanelProps) {
  const running = timer !== null && !timer.paused && !timer.expired;
  const remaining = useCountdown(running ? timer.endsAt : null);

  if (dayTimerSec <= 0) {
    return (
      <div className="host-day-timer" aria-live="polite">
        <h2>Таймер речи</h2>
        <p className="hint">
          Таймер выключен. Слово передаёт ведущий; включить таймер можно в настройках комнаты
          до начала партии.
        </p>
      </div>
    );
  }

  return (
    <div className="host-day-timer" aria-live="polite">
      <h2>Таймер речи</h2>
      {timer === null && <p className="hint">Слово никому не передано. Нажмите «Следующий».</p>}
      {timer !== null && (
        <>
          <p className="day-speaker">
            Говорит <strong>№{timer.speakerSeat}</strong>
            {speakerNick ? ` — ${speakerNick}` : ''}
          </p>
          {running && (
            <p className="phase-timer" role="timer">
              {formatClock(remaining)}
            </p>
          )}
          {timer.paused && !timer.expired && (
            <p className="hint hint-warn">
              {paused ? 'Партия на паузе — таймер остановлен.' : 'Таймер на паузе.'}
            </p>
          )}
          {timer.expired && <p className="hint hint-warn">Время вышло. Передайте слово дальше.</p>}
        </>
      )}
      <div className="button-row">
        <button
          type="button"
          className="button button-secondary"
          onClick={onStart}
          disabled={busy}
        >
          Следующий        </button>
        <button
          type="button"
          className="button button-secondary"
          onClick={onStop}
          disabled={busy || timer === null}
        >
          Стоп
        </button>
      </div>
      <p className="hint">
        По истечении звучит «Время вышло». Следующего запускает ведущий — автопередачи нет.
      </p>
    </div>
  );
}
