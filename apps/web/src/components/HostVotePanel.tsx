import { useEffect, useState } from 'react';
import type {
  HostVoteBallot,
  VoteResultPayload,
  VoteStatePayload,
  VotingMode,
} from '../api/protocol';
import { useCountdown } from '../lib/useCountdown';

type Choice = 'abstain' | number;

interface HostVotePanelProps {
  votingMode: VotingMode;
  state: VoteStatePayload | null;
  result: VoteResultPayload | null;
  busy: boolean;
  onHostVote: (roundNo: number, ballots: HostVoteBallot[]) => void;
  onCloseVote: (roundNo: number) => void;
}

/** Итоги тура по местам — без «кто за кого» (Г-8). */
function ResultBlock({ result }: { result: VoteResultPayload }) {
  return (
    <div className="host-vote-result" aria-live="polite">
      <h3>Итог тура {result.roundNo}</h3>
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
          ? 'Равенство — переголосование только среди лидеров (сначала речи кандидатов по 30 секунд).'
          : result.eliminatedSeat === null
            ? 'Никто не изгнан.'
            : `Изгнан игрок №${result.eliminatedSeat}.`}
      </p>
    </div>
  );
}

/**
 * H-6: ввод голосов ведущим (`host`) или прогресс и закрытие (`app`).
 * Ведущий вводит только номера мест; имена и роли в голосовании не участвуют.
 */
export function HostVotePanel({
  votingMode,
  state,
  result,
  busy,
  onHostVote,
  onCloseVote,
}: HostVotePanelProps) {
  const [choices, setChoices] = useState<Record<number, Choice>>({});
  const voterKey = state ? `${state.roundNo}:${state.voterSeats.join(',')}` : '';
  const remaining = useCountdown(state?.deadlineAt ?? null);

  useEffect(() => {
    if (!state) {
      setChoices({});
      return;
    }
    const next: Record<number, Choice> = {};
    for (const seat of state.voterSeats) {
      next[seat] = 'abstain';
    }
    setChoices(next);
    // Сбрасываем ввод при смене тура и состава голосующих.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voterKey]);

  if (!state) {
    return (
      <div className="host-vote">
        <h2>Голосование</h2>
        <p className="hint">Ждём данные голосования…</p>
      </div>
    );
  }

  const targets = state.candidates ?? state.seats;
  const revote = state.revote ?? state.candidates !== null;
  const nominated = !revote && state.candidates !== null;

  if (votingMode === 'app') {
    return (
      <div className="host-vote" aria-live="polite">
        <h2>{state.closed ? 'Голосование завершено' : 'Голосование с телефонов'}</h2>
        {!state.closed && (
          <>
            {state.doubleExile && <p className="hint">Двойное изгнание, голосование {state.ballotNo} из 2.</p>}
            <p className="host-vote-progress">
              Проголосовали: <strong>{state.votedCount}</strong> из {state.total}
            </p>
            {state.deadlineAt !== null && (
              <p className="phase-line">
                <span className="phase-timer" role="timer">
                  {remaining > 0 ? `Осталось: ${remaining} с` : 'Время вышло — закрываем…'}
                </span>
              </p>
            )}
            {state.notVotedSeats && state.notVotedSeats.length > 0 ? (
              <p className="hint hint-warn">
                Ещё не голосовали: {state.notVotedSeats.map((seat) => `№${seat}`).join(', ')}
              </p>
            ) : (
              <p className="hint hint-good">Все живые проголосовали.</p>
            )}
            {revote && state.candidates && (
              <p className="hint">
                Переголосование среди лидеров: {state.candidates.map((seat) => `№${seat}`).join(', ')}.
              </p>
            )}
            {nominated && state.candidates && (
              <p className="hint">
                Голосование по выставленным: {state.candidates.map((seat) => `№${seat}`).join(', ')}.
              </p>
            )}
            <button
              type="button"
              className="button button-primary"
              onClick={() => onCloseVote(state.roundNo)}
              disabled={busy}
            >
              {busy ? 'Закрываем…' : 'Закрыть голосование'}
            </button>
          </>
        )}
        {state.closed &&
          (result && result.roundNo === state.roundNo ? (
            <ResultBlock result={result} />
          ) : (
            <p className="hint">Итог тура зафиксирован.</p>
          ))}
      </div>
    );
  }

  if (state.closed) {
    return (
      <div className="host-vote" aria-live="polite">
        <h2>Голосование завершено</h2>
        {result && result.roundNo === state.roundNo ? (
          <ResultBlock result={result} />
        ) : (
          <p className="hint">Итог тура зафиксирован.</p>
        )}
      </div>
    );
  }

  const submit = (): void => {
    const ballots: HostVoteBallot[] = state.voterSeats.map((seat) => {
      const choice = choices[seat] ?? 'abstain';
      return { voterSeat: seat, targetSeat: choice === 'abstain' ? null : choice };
    });
    onHostVote(state.roundNo, ballots);
  };

  return (
    <div className="host-vote">
      {state.doubleExile && <p className="hint">Двойное изгнание, голосование {state.ballotNo} из 2.</p>}
      <h2>{revote ? 'Переголосование' : nominated ? 'Голосование по выставленным' : 'Ввод голосов'}</h2>
      {revote && state.candidates && (
        <p className="hint">
          Все живые голосуют; целями могут быть только лидеры первого тура:{' '}
          {state.candidates.map((seat) => `№${seat}`).join(', ')}.
        </p>
      )}
      {nominated && state.candidates && (
        <p className="hint">
          Все живые голосуют; целями могут быть только выставленные кандидаты:{' '}
          {state.candidates.map((seat) => `№${seat}`).join(', ')}.
        </p>
      )}
      {result?.revote && !revote && (
        <p className="hint hint-warn">Первый тур дал равенство — идёт переголосование.</p>
      )}
      <p className="hint">
        Отметьте голос каждого живого игрока. «Воздержаться» не учитывается при подсчёте.
      </p>
      <ul className="host-vote-list">
        {state.voterSeats.map((seat) => {
          const choice = choices[seat] ?? 'abstain';
          return (
            <li key={seat}>
              <span className="views-seat">№{seat}</span>
              <label className="host-vote-choice">
                <span className="visually-hidden">Голос игрока №{seat}</span>
                <select
                  value={choice === 'abstain' ? 'abstain' : String(choice)}
                  onChange={(event) => {
                    const raw = event.target.value;
                    setChoices((current) => ({
                      ...current,
                      [seat]: raw === 'abstain' ? 'abstain' : Number(raw),
                    }));
                  }}
                >
                  <option value="abstain">воздержаться</option>
                  {targets
                    .filter((target) => target !== seat)
                    .map((target) => (
                      <option key={target} value={target}>
                        №{target}
                      </option>
                    ))}
                </select>
              </label>
            </li>
          );
        })}
      </ul>
      <button type="button" className="button button-primary" onClick={submit} disabled={busy}>
        {busy ? 'Считаем…' : revote ? 'Итог переголосования' : 'Подвести итог'}
      </button>
    </div>
  );
}
