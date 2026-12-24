import type {
  CardViewsPayload,
  DayTimerPayload,
  ErrorPayload,
  HostActionsStatePayload,
  HostVoteBallot,
  MorningResultPayload,
  NightResultPayload,
  Phase,
  PhaseChangedPayload,
  Role,
  VoteResultPayload,
  VoteStatePayload,
  VotingMode,
} from '../api/protocol';
import { ErrorBanner } from './Banners';
import { HostVotePanel } from './HostVotePanel';
import { HostDayTimerPanel } from './HostDayTimerPanel';
import { checkAnswerLabel, phaseLabel, ROLE_NAMES } from '../lib/phases';
import { useCountdown } from '../lib/useCountdown';
import { audioEngine } from '../lib/audio';
import { PHRASE_CATALOG } from '../lib/phrase-catalog';
import { useState } from 'react';

interface HostGamePanelProps {
  code: string;
  phase: PhaseChangedPayload | null;
  votingMode: VotingMode;
  cardViews: CardViewsPayload | null;
  actions: HostActionsStatePayload | null;
  nightResult: NightResultPayload | null;
  morning: MorningResultPayload | null;
  voteState: VoteStatePayload | null;
  voteResult: VoteResultPayload | null;
  dayTimer: DayTimerPayload | null;
  dayTimerSec: number;
  seatNicks: Record<number, string>;
  timerBusy: boolean;
  advancing: boolean;
  cardBusy: boolean;
  voteBusy: boolean;
  error: ErrorPayload | null;
  onDismissError: () => void;
  onNext: () => void;
  onHostVote: (roundNo: number, ballots: HostVoteBallot[]) => void;
  onCloseVote: (roundNo: number) => void;
  onDayTimerStart: () => void;
  onDayTimerStop: () => void;
  onGrant: (playerId: string) => void;
  onDeny: (playerId: string) => void;
}

const ACTION_PHASES: Phase[] = ['mafia_shot', 'don_check', 'sheriff_check', 'doctor_heal'];

const HOST_TITLES: Partial<Record<Phase, string>> = {
  dealing: 'Роли разосланы',
  night_intro: 'Город засыпает',
  mafia_meet: 'Просыпается мафия — знакомство',
  mafia_shot: 'Просыпается мафия — выстрел',
  don_check: 'Просыпается дон',
  sheriff_check: 'Просыпается шериф',
  doctor_heal: 'Просыпается доктор',
  night_resolve: 'Ночь заканчивается',
  morning: 'Утро',
  day: 'День',
  vote: 'Голосование',
  finished: 'Партия завершена',
};

function roleName(role: Role): string {
  return ROLE_NAMES[role];
}

function seatLabel(seat: number | null): string {
  return seat === null ? 'никого' : `№${seat}`;
}

/** Пульт ведущего H-4…H-7: подфазы ночи, прогресс действий и итог. */
export function HostGamePanel({
  code,
  phase,
  votingMode,
  cardViews,
  actions,
  nightResult,
  morning,
  voteState,
  voteResult,
  dayTimer,
  dayTimerSec,
  seatNicks,
  timerBusy,
  advancing,
  cardBusy,
  voteBusy,
  error,
  onDismissError,
  onNext,
  onHostVote,
  onCloseVote,
  onDayTimerStart,
  onDayTimerStop,
  onGrant,
  onDeny,
}: HostGamePanelProps) {
  const [phraseId, setPhraseId] = useState('P12');
  const remaining = useCountdown(phase?.deadlineAt ?? null);
  const pending = cardViews?.views.filter((entry) => entry.pendingRequest) ?? [];
  const isActionPhase = phase !== null && ACTION_PHASES.includes(phase.phase);
  const showActions =
    isActionPhase && actions !== null && phase !== null && actions.phase === phase.phase;
  const showNightResult = phase?.phase === 'night_resolve' && nightResult !== null;
  const title = phase ? (HOST_TITLES[phase.phase] ?? phaseLabel(phase.phase)) : 'Партия идёт';
  const voteReady =
    phase?.phase === 'vote' && voteState !== null && voteState.closed === true;
  const canAdvance =
    phase !== null &&
    (phase.phase === 'dealing' ||
      phase.phase === 'night_intro' ||
      phase.phase === 'mafia_meet' ||
      isActionPhase ||
      phase.phase === 'night_resolve' ||
      phase.phase === 'morning' ||
      phase.phase === 'day' ||
      voteReady);

  return (
    <div className="stack">
      <ErrorBanner error={error} onDismiss={onDismissError} />

      <section className="panel host-game-panel" aria-labelledby="host-game-title">
        <p className="eyebrow">Комната {code}</p>
        <h1 id="host-game-title">Пульт ведущего</h1>
        <p className="phase-line">
          <span className="phase-name">{title}</span>
          {phase && phase.deadlineAt !== null && (
            <span className="phase-timer" role="timer">
              {remaining} с
            </span>
          )}
        </p>

        {phase?.phase === 'dealing' && (
          <p className="hint">Роли у игроков. Начните ночь, когда все готовы.</p>
        )}

        {phase?.phase === 'night_intro' && (
          <p className="hint">Объявите: «Город засыпает». Затем просыпается мафия.</p>
        )}

        {phase?.phase === 'mafia_meet' && (
          <p className="hint">
            Мафия видит своих на телефонах. Через {remaining} с экран скроется сам.
          </p>
        )}

        {showActions && actions && (
          <div className="host-actions" aria-live="polite">
            <h2>Ходы</h2>
            <ul className="host-action-list">
              {actions.expected.map((entry) => (
                <li key={entry.seat} className={entry.done ? 'is-done' : 'is-waiting'}>
                  <span className="views-seat">№{entry.seat}</span>
                  <span className="views-nick">{entry.nick}</span>
                  <span className="host-action-role">{roleName(entry.role)}</span>
                  <span className="host-action-value">
                    {entry.done
                      ? entry.answer !== null
                        ? `№${entry.targetSeat} — ${checkAnswerLabel(entry.answer)}`
                        : `выбрал ${seatLabel(entry.targetSeat)}`
                      : 'ждём'}
                  </span>
                </li>
              ))}
            </ul>
            <p className={actions.waitingCount > 0 ? 'hint hint-warn' : 'hint'}>
              Сделали выбор: {actions.doneCount} из {actions.expected.length}.
              {actions.waitingCount > 0
                ? ` Ждём ${actions.waitingCount}.`
                : ' Можно закрывать подфазу.'}
            </p>
          </div>
        )}

        {showActions && !actions && <p className="hint">Ждём данные о ходах ночи…</p>}

        {showNightResult && nightResult && (
          <div className="host-night-result" aria-live="polite">
            <h2>Итог ночи</h2>
            {nightResult.tie ? (
              <p className="hint hint-warn">Раскол мафии — промах.</p>
            ) : nightResult.missed ? (
              <p className="hint">Мафия не выстрелила.</p>
            ) : (
              <p>
                Выстрел: {seatLabel(nightResult.shotSeat)}
                {nightResult.donDecided ? ' (решил дон)' : ''}.
              </p>
            )}
            {nightResult.healed && (
              <p className="hint hint-good">
                Лечение {seatLabel(nightResult.healedSeat)} — выстрел отменён.
              </p>
            )}
            <p>
              {nightResult.killedSeat === null
                ? 'Этой ночью никто не погиб.'
                : `Погиб ${seatLabel(nightResult.killedSeat)}.`}
            </p>
            {nightResult.votes.length > 0 && (
              <ul className="night-summary-list">
                {nightResult.votes.map((vote) => (
                  <li key={vote.actorSeat}>
                    Мафия №{vote.actorSeat} → {seatLabel(vote.targetSeat)}
                  </li>
                ))}
              </ul>
            )}
            {nightResult.checks.length > 0 && (
              <ul className="night-summary-list">
                {nightResult.checks.map((check) => (
                  <li key={check.kind}>
                    {check.kind === 'don_check' ? 'Дон' : 'Шериф'} №{check.actorSeat} проверил
                    №{check.targetSeat}: {checkAnswerLabel(check.answer)}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}

        {phase?.phase === 'morning' && (
          <div className="host-morning" aria-live="polite">
            <h2>Итог</h2>
            <p>
              {morning === null
                ? 'Ведущий объявляет итоги ночи…'
                : morning.killedSeat === null
                  ? 'Этой ночью никто не погиб.'
                  : `Этой ночью погиб игрок №${morning.killedSeat}.`}
            </p>
            <p className="hint">
              Объявите итог городу и нажмите «Перейти к дню».
            </p>
          </div>
        )}

        {phase?.phase === 'day' && (
          <div className="host-day" aria-live="polite">
            <h2>День</h2>
            <p className="hint">
              Идёт обсуждение. Когда город готов голосовать, нажмите «Начать голосование».
            </p>
            <HostDayTimerPanel
              timer={dayTimer}
              dayTimerSec={dayTimerSec}
              speakerNick={
                dayTimer?.speakerSeat != null ? seatNicks[dayTimer.speakerSeat] ?? null : null
              }
              paused={false}
              busy={timerBusy}
              onStart={onDayTimerStart}
              onStop={onDayTimerStop}
            />
          </div>
        )}

        {phase?.phase === 'vote' && (
          <HostVotePanel
            votingMode={votingMode}
            state={voteState}
            result={voteResult}
            busy={voteBusy}
            onHostVote={onHostVote}
            onCloseVote={onCloseVote}
          />
        )}

        <div className="host-phrases">
          <h2>Объявления</h2>
          <div className="phrase-row">
            <select
              aria-label="Фраза"
              value={phraseId}
              onChange={(event) => setPhraseId(event.target.value)}
            >
              {PHRASE_CATALOG.map((phrase) => (
                <option key={phrase.id} value={phrase.id}>
                  {phrase.id} — {phrase.label}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => audioEngine.playPhrase(phraseId, { duck: true })}
            >
              Повторить
            </button>
            <button
              type="button"
              className="button button-secondary"
              onClick={() => audioEngine.playPhrase('P21', { duck: true })}
            >
              Перебить
            </button>
          </div>
          <p className="hint">
            Если звук не разблокирован, нажмите «Включить звук» в блоке «Звук».
          </p>
        </div>

        {canAdvance && (
          <button
            type="button"
            className="button button-primary button-large"
            onClick={onNext}
            disabled={advancing}
          >
            {advancing
              ? 'Переходим…'
              : phase?.phase === 'dealing'
                ? 'Начать ночь'
                : isActionPhase
                  ? 'Закрыть подфазу'
                  : phase?.phase === 'night_resolve'
                    ? 'Перейти к утру'
                    : phase?.phase === 'morning'
                      ? 'Перейти к дню'
                      : phase?.phase === 'day'
                        ? 'Начать голосование'
                        : phase?.phase === 'vote'
                          ? voteState?.doubleExile && voteState.ballotNo === 1 ? 'Начать второе голосование' : 'Перейти к ночи'
                          : 'Дальше'}
          </button>
        )}

        {!phase && <p className="hint">Ждём данные о фазах партии…</p>}
      </section>

      <section className="panel" aria-labelledby="host-views-title">
        <h2 id="host-views-title">Просмотры карт</h2>
        {cardViews && cardViews.views.length > 0 ? (
          <ul className="views-list">
            {cardViews.views.map((entry) => (
              <li key={entry.playerId} className="views-row">
                <span className="views-seat">№{entry.seat}</span>
                <span className="views-nick">{entry.nick}</span>
                <span className="views-count">
                  {entry.views} из {cardViews.limit}
                </span>
                <span className={entry.pendingRequest ? 'views-status is-pending' : 'views-status'}>
                  {entry.pendingRequest
                    ? 'просит повтор'
                    : entry.views === 0
                      ? 'не открывал'
                      : entry.views >= cardViews.limit
                        ? 'лимит'
                        : 'просмотрел(а)'}
                </span>
                {entry.pendingRequest && (
                  <span className="views-actions">
                    <button
                      type="button"
                      className="button button-small button-primary"
                      onClick={() => onGrant(entry.playerId)}
                      disabled={cardBusy}
                    >
                      Разрешить
                    </button>
                    <button
                      type="button"
                      className="button button-small button-secondary"
                      onClick={() => onDeny(entry.playerId)}
                      disabled={cardBusy}
                    >
                      Отказать
                    </button>
                  </span>
                )}
              </li>
            ))}
          </ul>
        ) : (
          <p className="muted">Пока никто не открывал карту.</p>
        )}
        {pending.length > 0 && (
          <p className="hint hint-warn" role="status">
            Запросов на повтор: {pending.length}
          </p>
        )}
      </section>
    </div>
  );
}
