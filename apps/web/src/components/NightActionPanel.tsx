import type { ActionOptionsPayload } from '../api/protocol';
import { ACTION_TITLES, actionKindOfPhase } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';

interface NightActionPanelProps {
  options: ActionOptionsPayload;
  selectedSeat: number | null;
  acceptedSeat: number | null;
  highlight: boolean;
  busy: boolean;
  onSelect: (seat: number) => void;
  onSubmit: () => void;
}

/**
 * P-4…P-7: выбор цели ночью — только кнопки с номерами живых игроков.
 * Имена и ввод не показываем: ведущий объявляет вслух, кто есть кто.
 * Исключение — `remote`: номеров на столе нет, поэтому рядом с номером идёт ник
 * (`nickBySeat`, §4.4.3, UI-5); роли по-прежнему не раскрываются.
 */
export function NightActionPanel({
  options,
  selectedSeat,
  acceptedSeat,
  highlight,
  busy,
  onSelect,
  onSubmit,
}: NightActionPanelProps) {
  const kind = actionKindOfPhase(options.phase);
  const remaining = useCountdown(options.deadlineAt);
  if (!kind) {
    return null;
  }
  const { title, hint } = ACTION_TITLES[kind];
  const accepted = acceptedSeat !== null && acceptedSeat === selectedSeat;

  return (
    <section className="panel night-action-panel" aria-labelledby="night-action-title">
      <p className="eyebrow">Ваш ход</p>
      <h2 id="night-action-title">{title}</h2>
      <p className="hint">{hint}</p>
      {options.deadlineAt !== null && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}

      <div className="seat-grid" role="group" aria-label="Выберите номер игрока">
        {options.seats.map((seat) => {
          const disabled = options.disabledSeats.includes(seat);
          const reason = options.disabledReasons[String(seat)];
          const nick = options.nickBySeat?.[String(seat)] ?? null;
          const classes = ['seat-button'];
          if (highlight && !disabled) {
            classes.push('is-highlight');
          }
          if (selectedSeat === seat) {
            classes.push('is-selected');
          }
          const label = disabled && reason ? `Игрок №${seat} — ${reason}` : `Игрок №${seat}`;
          return (
            <button
              key={seat}
              type="button"
              className={classes.join(' ')}
              aria-label={nick !== null ? `${label} (${nick})` : label}
              aria-pressed={selectedSeat === seat}
              disabled={disabled || busy}
              title={reason}
              onClick={() => onSelect(seat)}
            >
              <span className="seat-number">{seat}</span>
              {nick !== null && <span className="seat-nick">{nick}</span>}
            </button>
          );
        })}
      </div>

      {options.disabledSeats.length > 0 && (
        <ul className="seat-disabled-list">
          {options.disabledSeats.map((seat) => (
            <li key={seat}>
              №{seat}: {options.disabledReasons[String(seat)] ?? 'недоступен'}
            </li>
          ))}
        </ul>
      )}

      {selectedSeat === null && <p className="hint">Нажмите номер игрока, чтобы выбрать цель.</p>}

      {accepted ? (
        <p className="action-accepted" role="status">
          Выбор принят: №{acceptedSeat}. Можно изменить до конца подфазы.
        </p>
      ) : (
        <button
          type="button"
          className="button button-primary button-large"
          onClick={onSubmit}
          disabled={selectedSeat === null || busy}
        >
          {busy ? 'Отправляем…' : 'Подтвердить'}
        </button>
      )}
    </section>
  );
}
