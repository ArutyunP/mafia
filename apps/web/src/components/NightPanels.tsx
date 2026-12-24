import type {
  MorningResultPayload,
  Phase,
  PlayerEliminatedPayload,
} from '../api/protocol';
import { ROLE_NAMES } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';

interface CitySleepPanelProps {
  phase: Phase;
  deadlineAt: number | null;
}

/**
 * Экран всех, кто не действует в текущей подфазе. Ничего не раскрывает:
 * ни роль, ни то, кто именно проснулся.
 */
export function CitySleepPanel({ deadlineAt }: CitySleepPanelProps) {
  const remaining = useCountdown(deadlineAt);
  return (
    <section className="panel night-sleep-panel" aria-labelledby="night-sleep-title">
      <p className="eyebrow">Ночь</p>
      <h2 id="night-sleep-title">Город спит</h2>
      <p className="muted">Ведущий объявит, когда придёт ваш ход. Пока просто ждите.</p>
      {deadlineAt !== null && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}
    </section>
  );
}

interface MorningPanelProps {
  result: MorningResultPayload | null;
  eliminated: PlayerEliminatedPayload | null;
  roundNo: number;
}

/** P-9: утренний итог без ролей; роль — только если ведущий включил раскрытие. */
export function MorningPanel({ result, eliminated, roundNo }: MorningPanelProps) {
  const killedSeat = result?.killedSeat ?? null;
  const role =
    eliminated && eliminated.seat === killedSeat && eliminated.cause === 'night'
      ? eliminated.role
      : undefined;

  return (
    <section className="panel morning-panel" aria-labelledby="morning-title">
      <p className="eyebrow">Ночь {roundNo} закончилась</p>
      <h2 id="morning-title">Утро</h2>
      {result === null ? (
        <p className="muted">Ведущий объявляет итоги ночи…</p>
      ) : killedSeat === null ? (
        <p className="morning-result">Этой ночью никто не погиб.</p>
      ) : (
        <p className="morning-result">
          Этой ночью погиб игрок №{killedSeat}
          {role ? ` — ${ROLE_NAMES[role]}` : ''}.
        </p>
      )}
      <p className="hint">День и голосование начнутся, когда ведущий продолжит партию.</p>
    </section>
  );
}
