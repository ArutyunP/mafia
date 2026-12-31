import type {
  CardViewsPayload,
  DayTimerPayload,
  DayTurnPayload,
  DefensePayload,
  ErrorPayload,
  GreetingTurnPayload,
  HostActionRecommendation,
  HostActionsStatePayload,
  HostVoteBallot,
  LastWordPayload,
  MorningResultPayload,
  NightResultPayload,
  NominationsPayload,
  Phase,
  PhaseChangedPayload,
  Role,
  SpeechPayload,
  VoteResultPayload,
  VoteSpeechPayload,
  VoteStatePayload,
  VotingMode,
} from '../api/protocol';
import { ErrorBanner } from './Banners';
import { SpeechFeed } from './SpeechFeed';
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
  voteSpeech: VoteSpeechPayload | null;
  nominations?: NominationsPayload | null;
  defense?: DefensePayload | null;
  lastWord?: LastWordPayload | null;
  speeches?: SpeechPayload[];
  dayTimer: DayTimerPayload | null;
  dayTimerSec: number;
  /** Этап 1.3: очередь знакомства и очередь дневных ходов. */
  greetingTurn?: GreetingTurnPayload | null;
  dayTurn?: DayTurnPayload | null;
  turnMode?: boolean;
  onGreetingNext?: () => void;
  onDayNext?: () => void;
  seatNicks: Record<number, string>;
  timerBusy: boolean;
  abortBusy?: boolean;
  newRoomBusy?: boolean;
  onAbort?: () => void;
  onNewRoom?: () => void;
  advancing: boolean;
  /** Идёт применение действия за игрока (v0.17, Б-49). */
  actionBusy?: boolean;
  onOverrideAction?: (phaseId: string, playerId: string, targetSeat: number | null) => void;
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
  greeting: 'Знакомство',
  night_intro: 'Город засыпает',
  mafia_meet: 'Просыпается мафия — знакомство',
  mafia_shot: 'Просыпается мафия — выстрел',
  don_check: 'Просыпается дон',
  sheriff_check: 'Просыпается шериф',
  doctor_heal: 'Просыпается доктор',
  night_resolve: 'Ночь заканчивается',
  morning: 'Утро',
  day: 'День',
  defense: 'Оправдания выставленных',
  vote: 'Голосование',
  vote_speech: 'Оправдательные речи',
  last_word: 'Последнее слово',
  finished: 'Партия завершена',
};

function roleName(role: Role): string {
  return ROLE_NAMES[role];
}

function seatLabel(seat: number | null): string {
  return seat === null ? 'никого' : `№${seat}`;
}

interface HostAdviceRowProps {
  recommendation: HostActionRecommendation;
  aliveSeats: number[];
  seatNicks: Record<number, string>;
  busy: boolean;
  onApply: (targetSeat: number | null) => void;
}

/** Строка совета бота: текст рекомендации, выбор цели (по умолчанию — совет) и подтверждение (Б-49). */
function HostAdviceRow({
  recommendation,
  aliveSeats,
  seatNicks,
  busy,
  onApply,
}: HostAdviceRowProps) {
  const [target, setTarget] = useState<number | null>(recommendation.targetSeat);
  const value = target === null ? '' : String(target);
  return (
    <li className="host-advice-row">
      <span className="host-advice-text">{recommendation.text}</span>
      <label className="host-advice-target">
        <span className="visually-hidden">Цель для {recommendation.nick}</span>
        <select
          value={value}
          disabled={busy}
          onChange={(event) =>
            setTarget(event.target.value === '' ? null : Number(event.target.value))
          }
        >
          <option value="">никого</option>
          {aliveSeats.map((seat) => (
            <option key={seat} value={seat}>
              №{seat}
              {seatNicks[seat] ? ` — ${seatNicks[seat]}` : ''}
            </option>
          ))}
        </select>
      </label>
      <button type="button" className="secondary" disabled={busy} onClick={() => onApply(target)}>
        Подтвердить
      </button>
    </li>
  );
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
  voteSpeech,
  nominations = null,
  defense = null,
  lastWord = null,
  speeches = [],
  dayTimer,
  dayTimerSec,
  greetingTurn = null,
  dayTurn = null,
  turnMode = true,
  onGreetingNext,
  onDayNext,
  seatNicks,
  timerBusy,
  abortBusy = false,
  newRoomBusy = false,
  onAbort,
  onNewRoom,
  advancing,
  actionBusy = false,
  onOverrideAction,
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
  const [confirmingAbort, setConfirmingAbort] = useState(false);
  const deadlineAt =
    phase?.phase === 'greeting' && greetingTurn !== null
      ? greetingTurn.deadlineAt
      : phase?.phase === 'defense' && defense !== null
        ? defense.deadlineAt
        : phase?.phase === 'vote_speech' && voteSpeech !== null
          ? voteSpeech.deadlineAt
          : phase?.phase === 'last_word' && lastWord !== null
            ? lastWord.deadlineAt
            : (phase?.deadlineAt ?? null);
  const remaining = useCountdown(deadlineAt);
  const pending = cardViews?.views.filter((entry) => entry.pendingRequest) ?? [];
  const isActionPhase = phase !== null && ACTION_PHASES.includes(phase.phase);
  const showActions =
    isActionPhase && actions !== null && phase !== null && actions.phase === phase.phase;
  const recommendations = showActions && actions ? (actions.recommendations ?? []) : [];
  const aliveSeats =
    actions?.aliveSeats ??
    Object.keys(seatNicks)
      .map(Number)
      .sort((left, right) => left - right);
  const showNightResult = phase?.phase === 'night_resolve' && nightResult !== null;
  const title = phase ? (HOST_TITLES[phase.phase] ?? phaseLabel(phase.phase)) : 'Партия идёт';
  const voteReady =
    phase?.phase === 'vote' && voteState !== null && voteState.closed === true;
  const dayTurnNext =
    phase?.phase === 'day' && turnMode && dayTurn !== null && !dayTurn.isLast;
  const canAdvance =
    phase !== null &&
    (phase.phase === 'dealing' ||
      phase.phase === 'greeting' ||
      phase.phase === 'night_intro' ||
      phase.phase === 'mafia_meet' ||
      isActionPhase ||
      phase.phase === 'night_resolve' ||
      phase.phase === 'morning' ||
      phase.phase === 'day' ||
      phase.phase === 'defense' ||
      phase.phase === 'vote_speech' ||
      phase.phase === 'last_word' ||
      voteReady);

  return (
    <div className="stack">
      <ErrorBanner error={error} onDismiss={onDismissError} />

      <section className="panel host-game-panel" aria-labelledby="host-game-title">
        <p className="eyebrow">Комната {code}</p>
        <h1 id="host-game-title">Пульт ведущего</h1>
        <p className="phase-line">
          <span className="phase-name">{title}</span>
          {phase && deadlineAt !== null && (
            <span className="phase-timer" role="timer">
              {remaining} с
            </span>
          )}
        </p>

        {phase?.phase === 'dealing' && (
          <p className="hint">Роли у игроков. Когда все посмотрели карты, начните знакомство.</p>
        )}

        {phase?.phase === 'greeting' && (
          <div className="host-greeting" aria-live="polite">
            {greetingTurn ? (
              <>
                {greetingTurn.mode === 'intro' ? (
                  <>
                    <p className="day-speaker" role="status">
                      {greetingTurn.speakerSeat === null
                        ? 'Ожидаем выступающего'
                        : `Представляется игрок №${greetingTurn.speakerSeat}${
                            greetingTurn.speakerNick ? ` — ${greetingTurn.speakerNick}` : ''
                          }`}
                      {greetingTurn.total > 0
                        ? ` · ${greetingTurn.index + 1} из ${greetingTurn.total}`
                        : ''}
                    </p>
                    {greetingTurn.deadlineAt !== null && (
                      <p className="phase-line">
                        <span className="phase-timer" role="timer">
                          Осталось: {remaining} с
                        </span>
                      </p>
                    )}
                    <p className="hint">
                      Игрок называет свой номер и пару слов о себе. По истечении времени слово
                      перейдёт следующему; кнопка «Передать ход» делает это сразу. «Начать первую
                      ночь» можно нажать в любой момент.
                    </p>
                    {onGreetingNext && (
                      <button
                        type="button"
                        className="button button-secondary button-large"
                        onClick={onGreetingNext}
                        disabled={advancing}
                      >
                        Передать ход другому игроку
                      </button>
                    )}
                  </>
                ) : greetingTurn.mode === 'ready' ? (
                  <>
                    <p className="day-speaker" role="status">
                      Все представились — можно начинать общее обсуждение.
                    </p>
                    {onGreetingNext && (
                      <button
                        type="button"
                        className="button button-secondary button-large"
                        onClick={onGreetingNext}
                        disabled={advancing}
                      >
                        Общее обсуждение
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    <p className="day-speaker" role="status">
                      Общее обсуждение
                    </p>
                    <p className="hint">
                      Боты могут высказать подозрение по поводу речей других игроков. Когда
                      обсуждение закончится, нажмите «Начать первую ночь».
                    </p>
                  </>
                )}
              </>
            ) : (
              <p className="hint">
                Игроки представляются по порядку мест: называют номер, имя и пару слов о себе.
                Когда все представятся, начните первую ночь.
              </p>
            )}
            {Object.keys(seatNicks).length > 0 && (
              <ul className="views-list host-greeting-list">
                {Object.entries(seatNicks)
                  .map(([seat, nick]) => ({ seat: Number(seat), nick }))
                  .sort((left, right) => left.seat - right.seat)
                  .map((entry) => (
                    <li key={entry.seat} className="views-row">
                      <span className="views-seat">№{entry.seat}</span>
                      <span className="views-nick">{entry.nick}</span>
                      <span className="views-count">
                        {greetingTurn?.mode === 'intro'
                          ? greetingTurn.speakerSeat === entry.seat
                            ? 'говорит'
                            : (greetingTurn.speakers.indexOf(entry.seat) >= 0 &&
                                greetingTurn.speakers.indexOf(entry.seat) < greetingTurn.index)
                              ? 'выступил'
                              : 'ждёт'
                          : greetingTurn && greetingTurn.speakers.includes(entry.seat)
                            ? 'выступил'
                            : ''}
                      </span>
                    </li>
                  ))}
              </ul>
            )}
          </div>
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
            {recommendations.length > 0 && (
              <div className="host-action-advice" aria-live="polite">
                <h3>Советы ботов</h3>
                <p className="hint">
                  Боты не ходят сами — выберите цель и подтвердите ход. Можно выбрать другую
                  цель или никого.
                </p>
                <ul className="host-advice-list">
                  {recommendations.map((recommendation) => (
                    <HostAdviceRow
                      key={`${actions.phaseId}:${recommendation.playerId}`}
                      recommendation={recommendation}
                      aliveSeats={aliveSeats}
                      seatNicks={seatNicks}
                      busy={actionBusy || !onOverrideAction}
                      onApply={(targetSeat) =>
                        onOverrideAction?.(actions.phaseId, recommendation.playerId, targetSeat)
                      }
                    />
                  ))}
                </ul>
              </div>
            )}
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
            {dayTurn ? (
              <>
                <p className="day-speaker" role="status">
                  {dayTurn.speakerSeat === null
                    ? 'Ожидаем говорящего'
                    : `Говорит игрок №${dayTurn.speakerSeat}${
                        dayTurn.speakerNick ? ` — ${dayTurn.speakerNick}` : ''
                      }`}
                  {dayTurn.total > 0 ? ` · ход ${dayTurn.index + 1} из ${dayTurn.total}` : ''}
                </p>
                <p className="hint">
                  В свой ход игрок высказывается, бот произносит подозрение и анализ, затем игрок
                  выставляет кандидатов. Кнопка «Следующий» передаёт слово дальше. После
                  последнего живого игрока игра сама перейдёт к оправданиям выставленных.
                </p>
              </>
            ) : (
              <p className="hint">
                Идёт обсуждение. Игроки выставляют кандидатов на голосование. Когда город готов,
                нажмите «Начать оправдания» — выставленные скажут по 30 секунд, — или сразу
                «Начать голосование», если никто никого не выставил.
              </p>
            )}
            {nominations && nominations.candidates.length > 0 ? (
              <>
                <p>
                  Выставлены: {nominations.candidates.map((seat) => `№${seat}`).join(', ')}.
                </p>
                <ul className="views-list">
                  {nominations.nominations.map((item) => (
                    <li key={item.voterSeat} className="views-row">
                      <span className="views-seat">№{item.voterSeat}</span>
                      <span className="views-nick">{seatNicks[item.voterSeat] ?? ''}</span>
                      <span className="views-count">
                        {item.targetSeats.length === 0
                          ? 'воздержался'
                          : `выставил ${item.targetSeats.map((seat) => `№${seat}`).join(', ')}`}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="muted">Пока никто никого не выставил — голосование пройдёт по всем живым.</p>
            )}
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

        {phase?.phase === 'defense' && (
          <div className="host-vote-speech" aria-live="polite">
            <h2>Оправдания выставленных</h2>
            {defense ? (
              <>
                <p>
                  {defense.speakerSeat === null
                    ? 'Выступает выставленный'
                    : `Говорит игрок №${defense.speakerSeat}${
                        seatNicks[defense.speakerSeat]
                          ? ` — ${seatNicks[defense.speakerSeat]}`
                          : ''
                      }`}
                  . Выступающий {defense.speakerIndex + 1} из {defense.total}.
                </p>
                <p className="hint">
                  У выставленного {defense.durationSec} с на оправдание. Когда время выйдет или вы
                  нажмёте кнопку, слово перейдёт следующему, а после последнего начнётся
                  голосование только по выставленным.
                </p>
                <ul className="views-list">
                  {defense.candidates.map((seat, index) => (
                    <li key={seat} className="views-row">
                      <span className="views-seat">№{seat}</span>
                      <span className="views-nick">{seatNicks[seat] ?? ''}</span>
                      <span className="views-count">
                        {index < defense.speakerIndex
                          ? 'выступил'
                          : index === defense.speakerIndex
                            ? 'говорит'
                            : 'ждёт'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="hint">Готовим оправдания…</p>
            )}
          </div>
        )}

        {phase?.phase === 'vote_speech' && (
          <div className="host-vote-speech" aria-live="polite">
            <h2>Оправдательные речи</h2>
            {voteSpeech ? (
              <>
                <p>
                  {voteSpeech.speakerSeat === null
                    ? 'Выступает кандидат'
                    : `Говорит игрок №${voteSpeech.speakerSeat}${
                        seatNicks[voteSpeech.speakerSeat]
                          ? ` — ${seatNicks[voteSpeech.speakerSeat]}`
                          : ''
                      }`}
                  . Кандидат {voteSpeech.speakerIndex + 1} из {voteSpeech.total}.
                </p>
                <p className="hint">
                  У кандидата {voteSpeech.durationSec} с на оправдательную речь. Когда время
                  выйдет или вы нажмёте кнопку, слово перейдёт следующему, а после последнего
                  начнётся переголосование.
                </p>
                <ul className="views-list">
                  {voteSpeech.candidates.map((seat, index) => (
                    <li key={seat} className="views-row">
                      <span className="views-seat">№{seat}</span>
                      <span className="views-nick">{seatNicks[seat] ?? ''}</span>
                      <span className="views-count">
                        {index < voteSpeech.speakerIndex
                          ? 'выступил'
                          : index === voteSpeech.speakerIndex
                            ? 'говорит'
                            : 'ждёт'}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="hint">Готовим оправдательные речи…</p>
            )}
          </div>
        )}

        {phase?.phase === 'last_word' && (
          <div className="host-last-word" aria-live="polite">
            <h2>Последнее слово</h2>
            {lastWord ? (
              <>
                <p>
                  Говорит игрок №{lastWord.seat} — {lastWord.nick}. Осталось {remaining} с.
                </p>
                <p className="hint">
                  У изгнанного есть {lastWord.durationSec} с на последнее слово. Когда время
                  выйдет или вы нажмёте кнопку, партия продолжится.
                </p>
              </>
            ) : (
              <p className="hint">Готовим последнее слово…</p>
            )}
          </div>
        )}

        {phase &&
          speeches.length > 0 &&
          (phase.phase === 'greeting' ||
            phase.phase === 'day' ||
            phase.phase === 'defense' ||
            phase.phase === 'vote' ||
            phase.phase === 'vote_speech' ||
            phase.phase === 'last_word') && <SpeechFeed speeches={speeches} />}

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
            onClick={() => {
              if (dayTurnNext && onDayNext) {
                onDayNext();
              } else {
                onNext();
              }
            }}
            disabled={advancing}
          >
            {advancing
              ? 'Переходим…'
              : phase?.phase === 'dealing'
                ? 'Начать знакомство'
                : phase?.phase === 'greeting'
                  ? 'Начать первую ночь'
                  : isActionPhase
                  ? 'Закрыть подфазу'
                  : phase?.phase === 'night_resolve'
                    ? 'Перейти к утру'
                    : phase?.phase === 'morning'
                      ? 'Перейти к дню'
                      : phase?.phase === 'day'
                        ? turnMode && dayTurn !== null
                          ? dayTurn.isLast
                            ? 'Начать оправдание'
                            : 'Следующий'
                          : nominations !== null && nominations.candidates.length > 0
                            ? 'Начать оправдания'
                            : 'Начать голосование'
                        : phase?.phase === 'defense'
                          ? defense !== null && defense.speakerIndex + 1 < defense.total
                            ? 'Следующий выступающий'
                            : 'Начать голосование'
                          : phase?.phase === 'vote_speech'
                          ? voteSpeech !== null &&
                            voteSpeech.speakerIndex + 1 < voteSpeech.total
                            ? 'Следующий выступающий'
                            : 'Начать переголосование'
                          : phase?.phase === 'last_word'
                            ? 'Завершить последнее слово'
                          : phase?.phase === 'vote'
                            ? voteState?.doubleExile && voteState.ballotNo === 1 ? 'Начать второе голосование' : 'Перейти к ночи'
                            : 'Дальше'}
          </button>
        )}

        {!phase && <p className="hint">Ждём данные о фазах партии…</p>}

        {(onAbort || onNewRoom) && (
          <div className="host-danger-zone">
            {onNewRoom && (
              <button
                type="button"
                className="button button-secondary"
                onClick={onNewRoom}
                disabled={newRoomBusy}
              >
                {newRoomBusy ? 'Создаём…' : 'Создать новую комнату'}
              </button>
            )}
            {onAbort &&
              (confirmingAbort ? (
                <>
                  <button
                    type="button"
                    className="button button-danger"
                    onClick={() => {
                      setConfirmingAbort(false);
                      onAbort();
                    }}
                    disabled={abortBusy}
                  >
                    {abortBusy ? 'Завершаем…' : 'Да, завершить игру'}
                  </button>
                  <button
                    type="button"
                    className="button button-quiet"
                    onClick={() => setConfirmingAbort(false)}
                    disabled={abortBusy}
                  >
                    Отмена
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className="button button-danger"
                  onClick={() => setConfirmingAbort(true)}
                  disabled={abortBusy}
                >
                  Завершить игру
                </button>
              ))}
          </div>
        )}
      </section>

      <section className="panel" aria-labelledby="host-views-title">
        <h2 id="host-views-title">Просмотры карт</h2>
        {cardViews && cardViews.views.length > 0 ? (
          <ul className="views-list">
            {cardViews.views.map((entry) => (
              <li key={entry.playerId} className="views-row">
                <span className="views-seat">№{entry.seat}</span>
                <span className="views-nick">{entry.nick}</span>
                <span className="views-count">{entry.views}</span>
                <span className={entry.pendingRequest ? 'views-status is-pending' : 'views-status'}>
                  {entry.pendingRequest
                    ? 'просит повтор'
                    : entry.views === 0
                      ? 'не открывал'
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
