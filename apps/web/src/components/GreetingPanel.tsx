import type { GreetingTurnPayload } from '../api/protocol';
import { useCountdown } from '../lib/useCountdown';

interface GreetingPanelProps {
  seat: number | null;
  nick: string;
  /** Очередь знакомства (этап 1.3, Д-1…Д-3); null — старый режим без очереди. */
  turn?: GreetingTurnPayload | null;
}

/** P-12: знакомство после раздачи карт и до первой ночи. */
export function GreetingPanel({ seat, nick, turn = null }: GreetingPanelProps) {
  const remaining = useCountdown(turn?.deadlineAt ?? null);
  const isSpeaker =
    turn !== null && turn.mode === 'intro' && seat !== null && turn.speakerSeat === seat;
  if (!turn) {
    return (
      <section className="panel greeting-panel" aria-labelledby="greeting-title">
        <p className="eyebrow">Знакомство</p>
        <h2 id="greeting-title">Давайте познакомимся</h2>
        <p>
          Представьтесь: назовите свой номер
          {seat !== null ? ` — №${seat}` : ''}
          {nick ? `, ${nick}` : ''}, и расскажите пару слов о себе.
        </p>
        <p className="hint">
          Когда все представятся, ведущий начнёт первую ночь. Пока просто слушайте других
          игроков.
        </p>
      </section>
    );
  }
  return (
    <section className="panel greeting-panel" aria-labelledby="greeting-title">
      <p className="eyebrow">Знакомство</p>
      {turn.mode === 'intro' ? (
        <>
          <h2 id="greeting-title">
            {isSpeaker ? 'Ваше представление' : 'Представляется игрок'}
          </h2>
          <p className="day-speaker" role="status">
            {turn.speakerSeat === null
              ? 'Ожидаем выступающего'
              : `Говорит игрок №${turn.speakerSeat}${
                  turn.speakerNick ? ` — ${turn.speakerNick}` : ''
                }`}
            {turn.total > 0 ? ` · ${turn.index + 1} из ${turn.total}` : ''}
          </p>
          {turn.deadlineAt !== null && (
            <p className="phase-line">
              <span className="phase-timer" role="timer">
                Осталось: {remaining} с
              </span>
            </p>
          )}
          <p>
            {isSpeaker
              ? `Представьтесь: назовите свой номер — №${seat}${nick ? `, ${nick}` : ''} — и расскажите пару слов о себе.`
              : 'Выслушайте игрока. Ведущий передаст слово следующему.'}
          </p>
        </>
      ) : turn.mode === 'ready' ? (
        <>
          <h2 id="greeting-title">Все представились</h2>
          <p className="muted">Ожидаем общее обсуждение — его начнёт ведущий.</p>
        </>
      ) : (
        <>
          <h2 id="greeting-title">Общее обсуждение</h2>
          <p>
            Можно высказать подозрение по поводу речей других игроков. Когда обсуждение
            закончится, ведущий начнёт первую ночь.
          </p>
        </>
      )}
    </section>
  );
}
