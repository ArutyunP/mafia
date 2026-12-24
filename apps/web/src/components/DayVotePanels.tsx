import { useEffect, useState } from 'react';
import type {
  MorningResultPayload,
  PlayerEliminatedPayload,
  Role,
  VoteCastPayload,
  VoteResultPayload,
} from '../api/protocol';
import { ROLE_HINTS, ROLE_NAMES } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';

interface DayPanelProps {
  roundNo: number;
  role: Role;
  morning: MorningResultPayload | null;
  /** Номер говорящего от `day:speaker`; отсчёта на телефоне нет (Д-Т7). */
  speakerSeat: number | null;
}

/** P-8: день, итог ночи по номеру и напоминание своей роли. */
export function DayPanel({ roundNo, role, morning, speakerSeat }: DayPanelProps) {
  return (
    <section className="panel day-panel" aria-labelledby="day-title">
      <p className="eyebrow">День {roundNo}</p>
      <h2 id="day-title">Обсуждение</h2>
      {morning !== null && (
        <p className="day-result">
          {morning.killedSeat === null
            ? 'Этой ночью никто не погиб.'
            : `Этой ночью погиб игрок №${morning.killedSeat}.`}
        </p>
      )}
      {speakerSeat !== null && (
        <p className="day-speaker" role="status">
          Говорит игрок №{speakerSeat}
        </p>
      )}
      <p className="day-role">
        Ваша роль: <strong>{ROLE_NAMES[role]}</strong>
      </p>
      <p className="hint">{ROLE_HINTS[role]}</p>
      <p className="hint">Голосование начнёт ведущий, когда обсуждение закончится.</p>
    </section>
  );
}

interface VoteWaitPanelProps {
  roundNo: number;
  /** В режиме телефонов игрок видит только счётчик (П-7). */
  progress?: { voted: number; total: number } | null;
  /** Пояснение, например «идёт переголосование среди лидеров». */
  note?: string | null;
}

/** P-9: голоса собирает ведущий или телефоны, игрок ждёт итог. */
export function VoteWaitPanel({ roundNo, progress = null, note = null }: VoteWaitPanelProps) {
  return (
    <section className="panel vote-wait-panel" aria-labelledby="vote-wait-title">
      <p className="eyebrow">Голосование, тур {roundNo}</p>
      <h2 id="vote-wait-title">Идёт голосование</h2>
      {progress ? (
        <p className="host-vote-progress">
          Проголосовали: <strong>{progress.voted}</strong> из {progress.total}
        </p>
      ) : (
        <p className="muted">
          Ведущий собирает голоса и объявит, кого город изгнал. Ничего нажимать не нужно.
        </p>
      )}
      {note && <p className="hint hint-warn">{note}</p>}
      <p className="hint">Итог появится на этом экране.</p>
    </section>
  );
}

type VoteChoice = number | 'abstain' | null;

interface VoteCastPanelProps {
  roundNo: number;
  ballotNo?: 1 | 2;
  doubleExile?: boolean;
  /** В переголосовании список мест ограничен лидерами предыдущего тура. */
  revote?: boolean;
  mySeat: number;
  /** Все живые места или только лидеры переголосования. */
  seats: number[];
  deadlineAt: number | null;
  highlight: boolean;
  busy: boolean;
  /** Голос уже учтён (ответ `vote:cast` или `youVoted` после реконнекта). */
  voted: boolean;
  accepted: VoteCastPayload | null;
  progress: { voted: number; total: number };
  /** Только в remote: ники по местам, иначе номеров на столе нет (UI-5). */
  nickBySeat?: Record<string, string> | null;
  onCast: (targetSeat: number | null, abstain: boolean) => void;
}

/**
 * P-9 в режиме телефонов: только кнопки с номерами живых, «воздержаться»
 * и второе касание «Подтвердить» (UI-5, UI-11). Имена и роли не показываются,
 * кроме удалённой игры, где рядом с номером идёт ник.
 */
export function VoteCastPanel({
  roundNo,
  ballotNo,
  doubleExile,
  revote = false,
  mySeat,
  seats,
  deadlineAt,
  highlight,
  busy,
  voted,
  accepted,
  progress,
  nickBySeat = null,
  onCast,
}: VoteCastPanelProps) {
  const [choice, setChoice] = useState<VoteChoice>(null);
  const remaining = useCountdown(deadlineAt);
  const roundKey = `${roundNo}:${seats.join(',')}`;

  // Смена тура или состава голосующих сбрасывает неотправленный выбор.
  useEffect(() => {
    setChoice(null);
  }, [roundKey]);

  const targets = seats.filter((seat) => seat !== mySeat);

  return (
    <section className="panel vote-cast-panel" aria-labelledby="vote-cast-title">
      <p className="eyebrow">
        {revote ? 'Переголосование' : 'Голосование'}, тур {roundNo}
      </p>
      <h2 id="vote-cast-title">{revote ? 'Переголосование' : 'Ваш голос'}</h2>
      {doubleExile && <p className="hint">Двойное изгнание, голосование {ballotNo} из 2.</p>}

      {deadlineAt !== null && !voted && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}

      <p className="host-vote-progress">
        Проголосовали: <strong>{progress.voted}</strong> из {progress.total}
      </p>

      {voted ? (
        <p className="action-accepted" role="status">
          {accepted === null
            ? 'Ваш голос принят.'
            : accepted.abstain
              ? 'Ваш голос принят: воздержаться.'
              : `Ваш голос принят: №${accepted.targetSeat}.`}
        </p>
      ) : (
        <>
          <p className="hint">
            {revote
              ? 'Голосуют все живые игроки. Выбрать можно только лидеров первого тура.'
              : 'Выберите номер живого игрока. Свой номер недоступен.'}
          </p>

          <div className="seat-grid" role="group" aria-label="Выберите номер игрока">
            {targets.map((seat) => {
              const classes = ['seat-button'];
              if (highlight) {
                classes.push('is-highlight');
              }
              if (choice === seat) {
                classes.push('is-selected');
              }
              const nick = nickBySeat?.[String(seat)] ?? null;
              return (
                <button
                  key={seat}
                  type="button"
                  className={classes.join(' ')}
                  aria-label={
                    nick === null
                      ? `Голосовать против игрока №${seat}`
                      : `Голосовать против игрока №${seat} (${nick})`
                  }
                  aria-pressed={choice === seat}
                  disabled={busy}
                  onClick={() => setChoice(seat)}
                >
                  <span className="seat-number">{seat}</span>
                  {nick !== null && <span className="seat-nick">{nick}</span>}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            className={
              choice === 'abstain'
                ? 'button button-secondary abstain-button is-selected'
                : 'button button-secondary abstain-button'
            }
            aria-pressed={choice === 'abstain'}
            disabled={busy}
            onClick={() => setChoice('abstain')}
          >
            Воздержаться
          </button>

          <button
            type="button"
            className="button button-primary button-large vote-cast-confirm"
            disabled={choice === null || busy}
            onClick={() => {
              if (choice === 'abstain') {
                onCast(null, true);
              } else if (typeof choice === 'number') {
                onCast(choice, false);
              }
            }}
          >
            {busy ? 'Отправляем…' : 'Подтвердить голос'}
          </button>
        </>
      )}

      <p className="hint">
        {voted
          ? 'Изменить голос нельзя — дождитесь итога тура.'
          : 'Голос отправляется только после второго касания «Подтвердить голос».'}
      </p>
    </section>
  );
}

interface VoteResultPanelProps {
  result: VoteResultPayload;
}

/** `vote:result` для всех: только итоги по местам, без «кто за кого» (Г-8). */
export function VoteResultPanel({ result }: VoteResultPanelProps) {
  const title = result.revote ? 'Равенство голосов' : 'Итог голосования';
  return (
    <section className="panel vote-result-panel" aria-labelledby="vote-result-title">
      <p className="eyebrow">Голосование, тур {result.roundNo}</p>
      <h2 id="vote-result-title">{title}</h2>
      {result.tallies.length > 0 ? (
        <ul className="vote-tallies">
          {result.tallies.map((row) => (
            <li key={row.seat}>
              <span className="views-seat">№{row.seat}</span>
              <span className="vote-tally-count">
                {row.count} {row.count === 1 ? 'голос' : 'голосов'}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="muted">Голосов не подано.</p>
      )}
      <p className="vote-outcome">
        {result.doubleExileQueued
          ? 'Повторное равенство. В следующем круге будут два голосования.'
          : result.revote
          ? 'Равенство максимумов — переголосование только среди лидеров.'
          : result.eliminatedSeat === null
            ? 'Никто не изгнан.'
            : `Изгнан игрок №${result.eliminatedSeat}.`}
      </p>
    </section>
  );
}

interface EliminatedPanelProps {
  eliminated: PlayerEliminatedPayload;
}

/** P-10: выбывший видит причину и только свою роль, без ролей живых (UI-8). */
export function EliminatedPanel({ eliminated }: EliminatedPanelProps) {
  const reason =
    eliminated.cause === 'night'
      ? 'Вас не стало этой ночью.'
      : 'Город изгнал вас голосованием.';
  return (
    <section className="panel eliminated-panel" aria-labelledby="eliminated-title">
      <p className="eyebrow">Вы выбыли</p>
      <h2 id="eliminated-title">Наблюдайте за партией</h2>
      <p>{reason}</p>
      {eliminated.role !== undefined && (
        <p className="day-role">
          Ваша роль: <strong>{ROLE_NAMES[eliminated.role]}</strong>
        </p>
      )}
      <p className="hint">Роли живых игроков и их ночные действия не показываются.</p>
    </section>
  );
}
