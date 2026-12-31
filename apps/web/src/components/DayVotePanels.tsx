import { useEffect, useState } from 'react';
import type {
  DayTurnPayload,
  DefensePayload,
  MorningResultPayload,
  NominationsPayload,
  PlayerEliminatedPayload,
  Role,
  VoteCastPayload,
  VoteResultPayload,
  VoteSpeechPayload,
} from '../api/protocol';
import { ROLE_HINTS, ROLE_NAMES } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';

interface DayPanelProps {
  roundNo: number;
  role: Role;
  morning: MorningResultPayload | null;
  /** Номер говорящего от `day:speaker`; отсчёта на телефоне нет (Д-Т7). */
  speakerSeat: number | null;
  /** Очередь дневных ходов (этап 1.3, Д-5…Д-7); null — день без очереди. */
  dayTurn?: DayTurnPayload | null;
  mySeat?: number | null;
  /** Этап 1.3.1: говорящий сам завершает свой ход и передаёт слово дальше. */
  onPass?: () => void;
}

/** P-8: день, итог ночи по номеру и напоминание своей роли. */
export function DayPanel({ roundNo, role, morning, speakerSeat, dayTurn = null, mySeat = null, onPass }: DayPanelProps) {
  const turnSeat = dayTurn?.speakerSeat ?? null;
  const isMyTurn = dayTurn !== null && mySeat !== null && turnSeat === mySeat;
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
      {dayTurn !== null ? (
        <p className="day-speaker" role="status">
          {isMyTurn
            ? `Ваш ход: представьтесь, выскажитесь и выставьте кандидатов · ${dayTurn.index + 1} из ${dayTurn.total}`
            : turnSeat !== null
              ? `Говорит игрок №${turnSeat}${dayTurn.speakerNick ? ` — ${dayTurn.speakerNick}` : ''} · ${dayTurn.index + 1} из ${dayTurn.total}`
              : 'Ожидаем говорящего'}
        </p>
      ) : (
        speakerSeat !== null && (
          <p className="day-speaker" role="status">
            Говорит игрок №{speakerSeat}
          </p>
        )
      )}
      {isMyTurn && onPass && (
        <button
          type="button"
          className="button button-primary button-large"
          onClick={onPass}
        >
          Я выступил — передать слово
        </button>
      )}
      <p className="day-role">
        Ваша роль: <strong>{ROLE_NAMES[role]}</strong>
      </p>
      <p className="hint">{ROLE_HINTS[role]}</p>
      <p className="hint">
        {dayTurn !== null
          ? 'Слово переходит по очереди. Когда выступят все живые игроки, начнутся оправдания выставленных.'
          : 'Голосование начнёт ведущий, когда обсуждение закончится.'}
      </p>
    </section>
  );
}

type NominationChoice = number[] | 'abstain' | null;

interface NominationPanelProps {
  nominations: NominationsPayload | null;
  mySeat: number;
  busy: boolean;
  /** Пустой список — «воздержался»; повторная отправка заменяет выбор. */
  onNominate: (targetSeats: number[]) => void;
}

/**
 * Выставление кандидатов на голосование в дне: до двух других живых игроков
 * или «воздержался». Выбор можно менять до конца обсуждения.
 */
export function NominationPanel({ nominations, mySeat, busy, onNominate }: NominationPanelProps) {
  const you = nominations?.you ?? null;
  const youKey = you === null ? 'none' : you.join(',');
  const [choice, setChoice] = useState<NominationChoice>(() =>
    you === null ? null : you.length === 0 ? 'abstain' : [...you],
  );

  useEffect(() => {
    setChoice(you === null ? null : you.length === 0 ? 'abstain' : [...you]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [youKey]);

  const aliveSeats = (nominations?.aliveSeats ?? []).filter((seat) => seat !== mySeat);
  const selected = Array.isArray(choice) ? choice : [];
  const nickBySeat = nominations?.nickBySeat ?? {};
  const candidates = nominations?.candidates ?? [];
  const toggle = (seat: number): void => {
    setChoice((current) => {
      const list = Array.isArray(current) ? current : [];
      if (list.includes(seat)) {
        const next = list.filter((item) => item !== seat);
        return next.length === 0 ? null : next;
      }
      if (list.length >= 2) {
        return list;
      }
      return [...list, seat].sort((left, right) => left - right);
    });
  };

  return (
    <section className="panel nomination-panel" aria-labelledby="nomination-title">
      <p className="eyebrow">Кандидаты на голосование</p>
      <h2 id="nomination-title">Кого выставить на голосование?</h2>
      <p className="hint">
        Выберите до двух других живых игроков или «воздержался». Выбор можно менять до конца
        обсуждения. Если никто никого не выставит, голосование пройдёт по всем живым.
      </p>
      {candidates.length > 0 ? (
        <p className="nomination-candidates" role="status">
          Выставлены: {candidates.map((seat) => `№${seat}`).join(', ')}.
        </p>
      ) : (
        <p className="muted">Пока никто никого не выставил.</p>
      )}
      <div className="seat-grid" role="group" aria-label="Выберите кандидатов">
        {aliveSeats.map((seat) => {
          const nick = nickBySeat[String(seat)] ?? null;
          const isSelected = selected.includes(seat);
          return (
            <button
              key={seat}
              type="button"
              className={
                isSelected ? 'seat-button is-highlight is-selected' : 'seat-button'
              }
              aria-label={
                nick === null
                  ? `Выставить игрока №${seat}`
                  : `Выставить игрока №${seat} (${nick})`
              }
              aria-pressed={isSelected}
              disabled={busy}
              onClick={() => toggle(seat)}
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
        Воздержался
      </button>
      <button
        type="button"
        className="button button-primary button-large"
        disabled={choice === null || busy}
        onClick={() => onNominate(choice === 'abstain' ? [] : [...(choice ?? [])])}
      >
        {busy ? 'Отправляем…' : 'Выставить на голосование'}
      </button>
      {you !== null && (
        <p className="hint">
          Ваш выбор: {you.length === 0 ? 'воздержались' : you.map((seat) => `№${seat}`).join(', ')}.
        </p>
      )}
    </section>
  );
}

interface DefensePanelProps {
  defense: DefensePayload | null;
  mySeat: number | null;
}

/**
 * Оправдательные речи выставленных в дне: по 30 секунд каждому, затем
 * голосование только по этим кандидатам. Автопереход по таймеру и кнопке ведущего.
 */
export function DefensePanel({ defense, mySeat }: DefensePanelProps) {
  const remaining = useCountdown(defense?.deadlineAt ?? null);
  if (!defense) {
    return (
      <section className="panel vote-speech-panel" aria-labelledby="defense-title">
        <p className="eyebrow">Оправдания выставленных</p>
        <h2 id="defense-title">Слово кандидатам</h2>
        <p className="muted">Готовим оправдания…</p>
      </section>
    );
  }
  const isSpeaker = mySeat !== null && mySeat === defense.speakerSeat;
  const nickBySeat = defense.nickBySeat ?? {};
  const speakerNick =
    defense.speakerSeat === null ? null : nickBySeat[String(defense.speakerSeat)] ?? null;
  return (
    <section className="panel vote-speech-panel" aria-labelledby="defense-title">
      <p className="eyebrow">
        Оправдания выставленных · {defense.speakerIndex + 1} из {defense.total}
      </p>
      <h2 id="defense-title">
        {isSpeaker ? 'Ваша оправдательная речь' : 'Слово выставленному'}
      </h2>
      <p className="vote-speech-speaker" role="status">
        {defense.speakerSeat === null
          ? 'Выступает выставленный'
          : `Говорит игрок №${defense.speakerSeat}`}
        {speakerNick !== null ? ` — ${speakerNick}` : ''}
      </p>
      {defense.deadlineAt !== null && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}
      <p>
        {isSpeaker
          ? 'У вас есть время, чтобы оправдаться перед городом. Когда время выйдет или ведущий передаст слово, выступит следующий выставленный, а затем начнётся голосование только по выставленным.'
          : 'Выслушайте выставленных. После их речей голосование пройдёт только по этим кандидатам.'}
      </p>
      <ul className="vote-tallies vote-speech-list">
        {defense.candidates.map((seat, index) => {
          const nick = nickBySeat[String(seat)] ?? null;
          return (
            <li key={seat}>
              <span className="views-seat">№{seat}</span>
              {nick !== null && <span className="views-nick">{nick}</span>}
              <span className="vote-tally-count">
                {index < defense.speakerIndex
                  ? 'выступил'
                  : index === defense.speakerIndex
                    ? 'говорит'
                    : 'ждёт'}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        Голосовать смогут все живые, но выбрать можно будет только выставленных кандидатов.
      </p>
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

interface VoteSpeechPanelProps {
  speech: VoteSpeechPayload | null;
  mySeat: number | null;
}

/**
 * P-9: оправдательные речи кандидатов после первого равенства голосов.
 * Говорит один кандидат; отсчёт — до конца его речи, затем слово переходит дальше
 * или начинается переголосование среди тех же кандидатов.
 */
export function VoteSpeechPanel({ speech, mySeat }: VoteSpeechPanelProps) {
  const remaining = useCountdown(speech?.deadlineAt ?? null);
  if (!speech) {
    return (
      <section className="panel vote-speech-panel" aria-labelledby="vote-speech-title">
        <p className="eyebrow">Оправдательные речи</p>
        <h2 id="vote-speech-title">Слово кандидатам</h2>
        <p className="muted">Готовим оправдательные речи…</p>
      </section>
    );
  }
  const isSpeaker = mySeat !== null && mySeat === speech.speakerSeat;
  const nickBySeat = speech.nickBySeat ?? {};
  const speakerNick =
    speech.speakerSeat === null ? null : nickBySeat[String(speech.speakerSeat)] ?? null;
  return (
    <section className="panel vote-speech-panel" aria-labelledby="vote-speech-title">
      <p className="eyebrow">
        Оправдательные речи · {speech.speakerIndex + 1} из {speech.total}
      </p>
      <h2 id="vote-speech-title">
        {isSpeaker ? 'Ваша оправдательная речь' : 'Слово кандидату'}
      </h2>
      <p className="vote-speech-speaker" role="status">
        {speech.speakerSeat === null
          ? 'Выступает кандидат'
          : `Говорит игрок №${speech.speakerSeat}`}
        {speakerNick !== null ? ` — ${speakerNick}` : ''}
      </p>
      {speech.deadlineAt !== null && (
        <p className="phase-line">
          <span className="phase-timer" role="timer">
            Осталось: {remaining} с
          </span>
        </p>
      )}
      <p>
        {isSpeaker
          ? 'У вас есть время, чтобы оправдаться перед городом. Когда время выйдет или ведущий передаст слово, начнётся переголосование.'
          : 'Выслушайте кандидатов. После речей состоится переголосование только среди них.'}
      </p>
      <ul className="vote-tallies vote-speech-list">
        {speech.candidates.map((seat, index) => {
          const nick = nickBySeat[String(seat)] ?? null;
          return (
            <li key={seat}>
              <span className="views-seat">№{seat}</span>
              {nick !== null && <span className="views-nick">{nick}</span>}
              <span className="vote-tally-count">
                {index < speech.speakerIndex
                  ? 'выступил'
                  : index === speech.speakerIndex
                    ? 'говорит'
                    : 'ждёт'}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="hint">
        После равенства на переголосовании выбрать можно только этих кандидатов; голосуют
        все живые игроки.
      </p>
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
  /** Цель — только выставленные в дне кандидаты (не переголосование). */
  nominated?: boolean;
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
  nominated = false,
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
        {revote ? 'Переголосование' : nominated ? 'Голосование по выставленным' : 'Голосование'}, тур {roundNo}
      </p>
      <h2 id="vote-cast-title">
        {revote ? 'Переголосование' : nominated ? 'Голосование по выставленным' : 'Ваш голос'}
      </h2>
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
              : nominated
                ? 'Голосуют все живые игроки. Выбрать можно только выставленных кандидатов.'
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

          <div className="mobile-action-bar">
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
          </div>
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
          ? 'Повторное голосование: голоса снова разделились. В следующем туре будем выгонять сразу двух игроков.'
          : result.revote
          ? 'Равенство максимумов — переголосование только среди лидеров. Сначала кандидаты говорят по 30 секунд.'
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
      <h2 id="eliminated-title" className="eliminated-title">
        Вы выбыли и наблюдайте за игрой
      </h2>
      <p className="eliminated-reason">{reason}</p>
      {eliminated.role !== undefined && (
        <p className="day-role">
          Ваша роль: <strong>{ROLE_NAMES[eliminated.role]}</strong>
        </p>
      )}
      <p className="hint">Роли живых игроков и их ночные действия не показываются.</p>
    </section>
  );
}
