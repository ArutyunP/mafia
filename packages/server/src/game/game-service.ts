import {
  applyCommand,
  chatPhraseById,
  chatPhraseText,
  DEFAULT_DURATIONS_MS,
  isMafiaRole,
  isNightPhase,
  nightSequence,
  type CheckAnswer,
  type Command,
  type DomainEvent,
  type GameState,
  type NightPhase,
  type Phase,
  type SpeechKind,
  type VoteResult,
} from '@mafia/core';
import type { GameTimingSettings } from '../config.js';
import type { ActionRepository } from '../db/action-repo.js';
import type { GameRepository, GameRow } from '../db/game-repo.js';
import type { PhaseRepository } from '../db/phase-repo.js';
import type { VoteRepository } from '../db/vote-repo.js';
import { ServerError } from '../errors.js';
import type {
  ActionAcceptedPayload,
  ActionOptionsPayload,
  CheckResultPayload,
  GameFinishedPayload,
  HostActionEntry,
  HostActionsStatePayload,
  HostVoteBallot,
  LastWordPayload,
  MafiaHintPayload,
  MafiaTeamPayload,
  MorningResultPayload,
  NightResultPayload,
  PhaseChangedPayload,
  DayTimerPayload,
  DayTurnPayload,
  DefensePayload,
  GreetingTurnPayload,
  NominationsPayload,
  SpeechPayload,
  VoteCastPayload,
  VoteResultPayload,
  VoteSpeechPayload,
  VoteStatePayload,
} from '../protocol.js';
import {
  actionKindForPhase,
  actorsForPhase,
  canActInPhase,
  isNightActionPhase,
  type NightActionKind,
} from './night-actions.js';

type Timer = ReturnType<typeof setTimeout>;

/** События смены фазы: транспорт рассылает их по адресатам. */
export interface GamePhaseEvent {
  roomId: string;
  code: string;
  payload: PhaseChangedPayload;
  /**
   * false — состояние обновилось без смены фазы (принят голос с телефона):
   * `phase:changed` повторно не рассылается.
   */
  announce: boolean;
  /** Адресный список «свои»: только живой мафии и только при входе в `mafia_meet`. */
  mafiaTeam: Map<string, MafiaTeamPayload> | null;
  /** Публичные события перехода: выбывание, утро, итог голосования, финал. */
  publicEvents: DomainEvent[];
  /** `action:options` для акторов новой подфазы. */
  actionOptions: Map<string, ActionOptionsPayload>;
  /** Прогресс подфазы для ведущего. */
  hostActions: HostActionsStatePayload | null;
  /** Полная картина ночи — только ведущему. */
  nightResult: NightResultPayload | null;
  /** Прогресс голосования: полный — ведущему, счётчик — игрокам. */
  voteState: { host: VoteStatePayload; players: VoteStatePayload | null } | null;
  /** Оправдательная речь кандидата при равенстве; null — речи не идут. */
  voteSpeech: VoteSpeechPayload | null;
  /** Выставления кандидатов дня и их итоговый список; null — не фаза дня/оправданий. */
  nominations: NominationsPayload | null;
  /** Оправдательная речь выставленного в дне; null — не идёт. */
  defense: DefensePayload | null;
  /** Последнее слово изгнанного; null — не идёт. */
  lastWord: LastWordPayload | null;
  /** Таймер речи для ведущего; null — таймер не показывается. */
  dayTimer: DayTimerPayload | null;
  /** Очередь знакомства (этап 1.3); null — знакомство без очереди. */
  greeting: GreetingTurnPayload | null;
  /** Очередь дневных ходов (этап 1.3); null — день без очереди. */
  dayTurn: DayTurnPayload | null;
}

/** Снимок партии для серверного движка ботов. */
export interface BotContext {
  code: string;
  state: GameState;
  /** Принятые, но ещё не применённые ночные выборы: actorId → targetSeat. */
  pending: Map<string, number | null>;
}

export type PhaseListener = (event: GamePhaseEvent) => void;

/** Обратная связь по отправленному действию (§4.4.2). */
export interface NightActionEvent {
  roomId: string;
  code: string;
  hostActions: HostActionsStatePayload;
  accepted: { playerId: string; payload: ActionAcceptedPayload } | null;
  check: { playerId: string; payload: CheckResultPayload } | null;
}

export type NightActionListener = (event: NightActionEvent) => void;

export interface GameServiceOptions {
  gameRepo: GameRepository;
  phaseRepo: PhaseRepository;
  actionRepo: ActionRepository;
  voteRepo: VoteRepository;
  timing: GameTimingSettings;
  now?: () => number;
  setTimer?: (callback: () => void, ms: number) => Timer;
  clearTimer?: (timer: Timer) => void;
}

interface PendingAction {
  actorId: string;
  targetSeat: number | null;
  answer: CheckAnswer | null;
  at: number;
}

type TimerMode = 'timeout' | 'auto' | 'host';

/**
 * Ночной цикл шага 4: подфазы §4.1.3, сбор действий, таймеры и разрешение ночи.
 * Авторитетное состояние партии живёт здесь, в БД пишутся фазы, действия и события.
 */
export class GameService {
  private readonly now: () => number;
  private readonly setTimer: (callback: () => void, ms: number) => Timer;
  private readonly clearTimer: (timer: Timer) => void;
  private readonly states = new Map<string, GameState>();
  private readonly codes = new Map<string, string>();
  private readonly timers = new Map<string, Timer>();
  private readonly pending = new Map<string, Map<string, PendingAction>>();
  private readonly listeners = new Set<PhaseListener>();
  private readonly actionListeners = new Set<NightActionListener>();

  constructor(private readonly options: GameServiceOptions) {
    this.now = options.now ?? Date.now;
    this.setTimer =
      options.setTimer ??
      ((callback, ms) => {
        const timer = setTimeout(callback, ms);
        timer.unref();
        return timer;
      });
    this.clearTimer = options.clearTimer ?? ((timer) => clearTimeout(timer));
  }

  onPhase(listener: PhaseListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  onNightAction(listener: NightActionListener): () => void {
    this.actionListeners.add(listener);
    return () => {
      this.actionListeners.delete(listener);
    };
  }

  /** Регистрирует только что созданную партию и запускает таймер фазы. */
  start(roomId: string, code: string, state: GameState): void {
    this.states.set(state.gameId, state);
    this.codes.set(roomId, code);
    this.pending.set(state.gameId, this.loadPending(state));
    this.ensurePhaseRow(state);
    this.schedule(roomId, code, state);
  }

  /**
   * Восстанавливает партию после реконнекта или рестарта: поднимает состояние,
   * пересчитывает дедлайн и сразу закрывает просроченную подфазу (AC-14).
   */
  resume(roomId: string, code: string): PhaseChangedPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    this.codes.set(roomId, code);
    let state = this.stateFor(game);
    if (state.deadlineAt !== null && state.deadlineAt <= this.now()) {
      try {
        if (isNightPhase(state.phase)) {
          if (isNightActionPhase(state.phase)) {
            this.closePhase(roomId, code, 'timeout');
          } else {
            this.advance(roomId, code, 'auto');
          }
        } else if (state.phase === 'greeting' && state.greeting?.mode === 'intro') {
          this.greetingTimeout(roomId, code);
        } else if (
          state.phase === 'defense' ||
          state.phase === 'vote_speech' ||
          state.phase === 'last_word'
        ) {
          this.advance(roomId, code, 'auto');
        } else if (
          state.phase === 'vote' &&
          state.settings.votingMode === 'app' &&
          state.vote !== null &&
          !state.vote.closed
        ) {
          this.timeoutVote(roomId, code);
        }
      } catch {
        // Подфазу уже закрыли параллельно — состояние ниже читается заново.
      }
      state = this.stateFor(game);
    }
    if (
      state.phase === 'day' &&
      state.dayTimer !== null &&
      !state.dayTimer.paused &&
      !state.dayTimer.expired &&
      state.dayTimer.endsAt <= this.now()
    ) {
      this.expireDayTimer(roomId, code);
      state = this.stateFor(game);
    }
    this.schedule(roomId, code, state);
    return this.payloadFor(state);
  }

  currentPhase(roomId: string): PhaseChangedPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.payloadFor(this.stateFor(game));
  }

  /** Кнопка ведущего «Дальше»: закрывает подфазу досрочно либо переводит дальше. */
  next(roomId: string, code: string): PhaseChangedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (
      (state.phase === 'don_check' || state.phase === 'sheriff_check' || state.phase === 'doctor_heal') &&
      state.deadlineAt !== null &&
      this.now() < state.deadlineAt - this.durationFor(state.phase) * (1 - (this.options.timing.nightRoleMinFraction ?? 0.5))
    ) {
      throw new ServerError('E_STATE_INVALID', 'Дождитесь середины ночной подфазы');
    }
    if (isNightActionPhase(state.phase)) {
      this.closePhase(roomId, code, 'host');
    } else if (
      state.phase === 'dealing' ||
      state.phase === 'greeting' ||
      state.phase === 'defense' ||
      state.phase === 'vote_speech' ||
      state.phase === 'last_word' ||
      isNightPhase(state.phase) ||
      state.phase === 'morning' ||
      state.phase === 'day'
    ) {
      this.advance(roomId, code, 'host');
    } else if (state.phase === 'vote') {
      if (!state.vote || !state.vote.result || state.vote.revote) {
        throw new ServerError('E_STATE_INVALID', 'Сначала подведите итог голосования');
      }
      this.advance(roomId, code, 'host');
    } else {
      throw new ServerError(
        'E_NOT_YOUR_TURN',
        `Переход из фазы ${state.phase} недоступен`,
      );
    }
    return this.payloadFor(this.stateFor(game));
  }

  /**
   * Приём ночного действия. Повторная отправка в той же подфазе заменяет выбор;
   * после закрытия подфазы — `E_PHASE_CLOSED`.
   */
  submitNightAction(
    roomId: string,
    code: string,
    playerId: string,
    phaseIdHint: string | null,
    targetSeat: number | null,
  ): ActionAcceptedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (!isNightPhase(state.phase)) {
      throw new ServerError('E_PHASE_CLOSED', 'Ночная подфаза уже закрыта');
    }
    if (phaseIdHint !== null && phaseIdHint !== state.phaseId) {
      throw new ServerError('E_PHASE_CLOSED', 'Подфаза уже сменилась — действие не применено');
    }
    const kind = actionKindForPhase(state.phase);
    if (!kind) {
      throw new ServerError('E_NOT_YOUR_TURN', 'В этой подфазе нет действия игрока');
    }
    const actor = state.players.find((player) => player.id === playerId);
    if (!actor || !actor.alive) {
      throw new ServerError('E_FORBIDDEN', 'Выбывший игрок не действует ночью');
    }
    if (!canActInPhase(kind, actor.role)) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Сейчас не ваш ход');
    }

    const command = commandFor(kind, actor.id, targetSeat);
    const probe = applyCommand(state, command);
    if (probe.error) {
      throw new ServerError(probe.error.code, probe.error.message);
    }
    const checkEvent = probe.events.find((event) => event.type === 'check_result');
    const answer = readAnswer(checkEvent?.payload.answer);
    const now = this.now();

    this.pendingFor(state.gameId).set(actor.id, {
      actorId: actor.id,
      targetSeat,
      answer,
      at: now,
    });
    this.persistAction(state, actor.id, kind, targetSeat, answer, now);

    const hostActions = this.hostActionsFor(state);
    if (!hostActions) {
      throw new ServerError('E_STATE_INVALID', 'Подфаза не собирает действий');
    }
    const accepted: ActionAcceptedPayload = { phaseId: state.phaseId, targetSeat };
    const check: CheckResultPayload | null =
      answer !== null && targetSeat !== null
        ? { phaseId: state.phaseId, targetSeat, answer }
        : null;
    for (const listener of this.actionListeners) {
      listener({
        roomId,
        code,
        hostActions,
        accepted: { playerId: actor.id, payload: accepted },
        check: check ? { playerId: actor.id, payload: check } : null,
      });
    }
    return accepted;
  }

  /**
   * Действие за игрока по решению ведущего (v0.17, Б-48, `host:override_action`):
   * применяется в активной ночной подфазе действий; цель — живой игрок или
   * `null` (пропуск). Дальше действует та же проверка, что у `action:submit`.
   */
  hostOverrideAction(
    roomId: string,
    code: string,
    phaseId: string,
    playerId: string,
    targetSeat: number | null,
  ): ActionAcceptedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (!isNightActionPhase(state.phase)) {
      throw new ServerError('E_PHASE_CLOSED', 'Ночная подфаза уже закрыта');
    }
    if (phaseId !== state.phaseId) {
      throw new ServerError('E_PHASE_CLOSED', 'Подфаза уже сменилась — действие не применено');
    }
    if (targetSeat !== null) {
      const target = state.players.find((player) => player.seat === targetSeat);
      if (
        !target ||
        !target.alive ||
        !Number.isInteger(targetSeat)
      ) {
        throw new ServerError('E_TARGET_INVALID', 'Цель должна быть живым игроком');
      }
    }
    return this.submitNightAction(roomId, code, playerId, phaseId, targetSeat);
  }

  /**
   * Итог голосования ведущего (§4.1.7, H-6): бюллетени тура применяются
   * одной командой, равенство запускает переголосование среди лидеров.
   */
  submitHostVoteResult(
    roomId: string,
    code: string,
    roundNo: number,
    ballots: readonly HostVoteBallot[],
  ): VoteResultPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'vote' || !state.vote) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Сейчас не голосование');
    }
    if (state.settings.votingMode !== 'host') {
      throw new ServerError('E_MODE_INVALID', 'Голосование с телефонов включено');
    }
    if (state.vote.closed) {
      throw new ServerError('E_VOTE_CLOSED', 'Голосование уже закрыто');
    }
    if (!Number.isInteger(roundNo) || roundNo !== state.vote.roundNo) {
      throw new ServerError('E_VOTE_CLOSED', 'Тур голосования уже сменился');
    }

    const now = this.now();
    const command: Command = {
      type: 'host_vote_result',
      votes: ballots.map((ballot) => ({
        voterSeat: ballot.voterSeat,
        targetSeat: ballot.targetSeat,
      })),
      now,
    };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }

    const rowBySeat = new Map(this.options.gameRepo.playersOf(state.gameId).map((row) => [row.seat, row]));
    const savedRound = state.vote.roundNo;
    this.options.voteRepo.saveRound({
      gameId: state.gameId,
      gameRound: state.round,
      roundNo: savedRound,
      source: 'host',
      createdAt: now,
      ballots: ballots.flatMap((ballot) => {
        const voter = rowBySeat.get(ballot.voterSeat);
        if (!voter) {
          return [];
        }
        const target = ballot.targetSeat === null ? null : rowBySeat.get(ballot.targetSeat) ?? null;
        return [
          {
            voterId: voter.id,
            targetId: target?.id ?? null,
            abstain: ballot.targetSeat === null,
          },
        ];
      }),
    });

    this.applyTransition(roomId, code, state, command, now, applied);
    const result = applied.state.vote?.result;
    if (!result) {
      throw new ServerError('E_STATE_INVALID', 'Итог голосования не рассчитан');
    }
    return this.voteResultPayload(applied.state, result);
  }

  /**
   * Голос с телефона (§4.1.7, `votingMode='app'`). Один голос на тур,
   * повторная отправка отклоняется ядром (`E_ALREADY_VOTED`).
   */
  castVote(
    roomId: string,
    code: string,
    playerId: string,
    roundNo: number,
    targetSeat: number | null,
    abstain: boolean,
  ): VoteCastPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'vote' || !state.vote) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Сейчас не голосование');
    }
    if (state.settings.votingMode !== 'app') {
      throw new ServerError('E_MODE_INVALID', 'Голосование с телефонов выключено');
    }
    if (state.vote.closed) {
      throw new ServerError('E_VOTE_CLOSED', 'Голосование уже закрыто');
    }
    if (!Number.isInteger(roundNo) || roundNo !== state.vote.roundNo) {
      throw new ServerError('E_VOTE_CLOSED', 'Тур голосования уже сменился');
    }

    const now = this.now();
    const command: Command = {
      type: 'cast_vote',
      actorId: playerId,
      targetSeat: abstain ? null : targetSeat,
      abstain,
    };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }

    const voterRow = this.gamePlayerId(state.gameId, playerId);
    if (voterRow === null) {
      throw new ServerError('E_FORBIDDEN', 'Игрок не найден в партии');
    }
    const targetPlayer =
      abstain || targetSeat === null
        ? null
        : state.players.find((player) => player.seat === targetSeat) ?? null;
    const targetRow = targetPlayer ? this.gamePlayerId(state.gameId, targetPlayer.id) : null;
    this.options.voteRepo.add({
      gameId: state.gameId,
      gameRound: state.round,
      roundNo,
      voterId: voterRow,
      targetId: targetRow,
      abstain,
      createdAt: now,
    });

    this.applyTransition(roomId, code, state, command, now, applied, undefined, false);
    return { roundNo, targetSeat: abstain ? null : targetSeat, abstain };
  }

  /** Досрочное закрытие голосования с телефонов (Г-7, `vote:close`). */
  closeVote(roomId: string, code: string, roundNo: number): VoteResultPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'vote' || !state.vote) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Сейчас не голосование');
    }
    if (state.settings.votingMode !== 'app') {
      throw new ServerError('E_MODE_INVALID', 'Ручное закрытие доступно только в режиме телефонов');
    }
    if (state.vote.closed) {
      throw new ServerError('E_VOTE_CLOSED', 'Голосование уже закрыто');
    }
    if (!Number.isInteger(roundNo) || roundNo !== state.vote.roundNo) {
      throw new ServerError('E_VOTE_CLOSED', 'Тур голосования уже сменился');
    }
    const now = this.now();
    const command: Command = { type: 'close_vote', now };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, applied);
    const result = applied.state.vote?.result;
    if (!result) {
      throw new ServerError('E_STATE_INVALID', 'Итог голосования не рассчитан');
    }
    return this.voteResultPayload(applied.state, result);
  }

  /**
   * Выставление кандидатов в дне (`day:nominate`): до двух живых других игроков,
   * повторная отправка заменяет выбор, пустой список — «воздержался».
   */
  nominate(
    roomId: string,
    code: string,
    playerId: string,
    targetSeats: number[],
  ): NominationsPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'day') {
      throw new ServerError('E_NOT_YOUR_TURN', 'Выставлять кандидатов можно только днём');
    }
    const now = this.now();
    const command: Command = { type: 'nominate', actorId: playerId, targetSeats };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, applied, undefined, false);
    const payload = this.nominationsPayloadForState(applied.state, playerId);
    if (!payload) {
      throw new ServerError('E_STATE_INVALID', 'Выставления недоступны в этой фазе');
    }
    return payload;
  }

  /** Выставления дня для реконнекта: ведущему без личного выбора, игроку — с `you`. */
  nominationsFor(roomId: string, playerId: string | null): NominationsPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.nominationsPayloadForState(this.stateFor(game), playerId);
  }

  /** Оправдательная речь выставленного для реконнекта: кто говорит и до какого времени. */
  defenseFor(roomId: string): DefensePayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.defensePayload(this.stateFor(game));
  }

  private nominationsPayloadForState(
    state: GameState,
    playerId: string | null,
  ): NominationsPayload | null {
    if (state.phase !== 'day') {
      return null;
    }
    const seatOf = (playerIdValue: string): number | null =>
      state.players.find((player) => player.id === playerIdValue)?.seat ?? null;
    const candidateIds = new Set<string>();
    for (const nomination of state.nominations) {
      for (const targetId of nomination.targetIds) {
        const target = state.players.find((player) => player.id === targetId);
        if (target?.alive) {
          candidateIds.add(target.id);
        }
      }
    }
    const candidates = [...candidateIds]
      .map((id) => seatOf(id))
      .filter((seat): seat is number => seat !== null)
      .sort((left, right) => left - right);
    const nominations = state.nominations
      .map((nomination) => ({
        voterSeat: seatOf(nomination.voterId) ?? 0,
        targetSeats: nomination.targetIds
          .map((id) => seatOf(id))
          .filter((seat): seat is number => seat !== null)
          .sort((left, right) => left - right),
      }))
      .filter((item) => item.voterSeat > 0)
      .sort((left, right) => left.voterSeat - right.voterSeat);
    const aliveSeats = state.players
      .filter((player) => player.alive)
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const base: NominationsPayload = { candidates, aliveSeats, nominations };
    if (playerId === null) {
      return base;
    }
    const own = state.nominations.find((nomination) => nomination.voterId === playerId);
    const nickBySeat =
      state.settings.playMode === 'remote'
        ? Object.fromEntries(
            state.players
              .filter((player) => player.alive)
              .map((player) => [String(player.seat), player.nick]),
          )
        : null;
    return {
      ...base,
      you: own
        ? own.targetIds
            .map((id) => seatOf(id))
            .filter((seat): seat is number => seat !== null)
            .sort((left, right) => left - right)
        : null,
      nickBySeat,
    };
  }

  private defensePayload(state: GameState): DefensePayload | null {
    if (state.phase !== 'defense' || !state.defense) {
      return null;
    }
    const defense = state.defense;
    const seatOf = (playerIdValue: string): number | null =>
      state.players.find((player) => player.id === playerIdValue)?.seat ?? null;
    const candidates = defense.candidates
      .map((id) => seatOf(id))
      .filter((seat): seat is number => seat !== null)
      .sort((left, right) => left - right);
    const speakerSeat = seatOf(defense.candidates[defense.speakerIndex] ?? '');
    const nickBySeat =
      state.settings.playMode === 'remote'
        ? Object.fromEntries(
            defense.candidates.flatMap((playerIdValue) => {
              const player = state.players.find((item) => item.id === playerIdValue);
              return player ? [[String(player.seat), player.nick]] : [];
            }),
          )
        : null;
    return {
      candidates,
      speakerSeat,
      speakerIndex: defense.speakerIndex,
      total: defense.candidates.length,
      deadlineAt: state.deadlineAt,
      durationSec: Math.round(this.durationFor('defense') / 1000),
      nickBySeat,
    };
  }

  /** Принудительное завершение партии ведущим (`host:abort`, К-33). */
  abort(roomId: string, code: string): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const command: Command = { type: 'abort' };
    const result = applyCommand(state, command);
    if (result.error) {
      throw new ServerError(result.error.code, result.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, result);
  }

  /** Реплика бота: пишется в журнал и рассылается лентой (§4.11.3). */
  speak(
    roomId: string,
    code: string,
    actorId: string,
    kind: SpeechKind,
    targetSeat: number | null,
    text: string,
    phraseIds: string[],
  ): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const command: Command = {
      type: 'speech',
      actorId,
      kind,
      targetSeat,
      text,
      phraseIds,
      now,
    };
    const result = applyCommand(state, command);
    if (result.error) {
      throw new ServerError(result.error.code, result.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, result, undefined, false);
  }

  /**
   * Этап 1.3 (Д-2): кнопка ведущего «Передать ход другому игроку» /
   * «Общее обсуждение» в знакомстве. Таймер следующего игрока — из конфига.
   */
  greetingNext(roomId: string, code: string): PhaseChangedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const command: Command = {
      type: 'greeting_next',
      now,
      deadlineAt: now + this.durationFor('greeting'),
    };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }
    // applyTransition сам уведомляет слушателей (в т. ч. при той же фазе) и
    // рассылает `greeting:turn` через onPhase — повторно не эмитим.
    this.applyTransition(roomId, code, state, command, now, applied, undefined, false);
    return this.payloadFor(this.stateFor(game));
  }

  /**
   * Этап 1.3 (Д-6, Д-7): кнопка «Следующий» в дне. После последнего живого
   * игрока игра сама переходит к оправданиям (или голосованию).
   */
  dayNext(roomId: string, code: string): PhaseChangedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'day') {
      throw new ServerError('E_NOT_YOUR_TURN', 'Команда доступна только в фазе дня');
    }
    const now = this.now();
    const command: Command = { type: 'day_next', now };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, applied);
    return this.payloadFor(this.stateFor(game));
  }

  /**
   * Этап 1.3.1: игрок сам завершает свой ход в дне («Я выступил»), чтобы
   * очередь пошла дальше без ожидания кнопки ведущего. Чужой ход завершить нельзя.
   */
  dayPass(roomId: string, code: string, playerId: string): PhaseChangedPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (state.phase !== 'day') {
      throw new ServerError('E_NOT_YOUR_TURN', 'Команда доступна только в фазе дня');
    }
    if (state.dayTurn) {
      const speakerId = state.dayTurn.speakers[state.dayTurn.speakerIndex];
      if (!speakerId || speakerId !== playerId) {
        throw new ServerError('E_NOT_YOUR_TURN', 'Сейчас ход другого игрока');
      }
    }
    return this.dayNext(roomId, code);
  }

  /** Д-8/Д-9: фраза чата комнаты от игрока в его речь; боты получают её как реплику. */
  speakPhrase(
    roomId: string,
    code: string,
    playerId: string,
    phraseId: string,
    targetSeat: number | null,
  ): SpeechPayload {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const phrase = chatPhraseById(phraseId);
    if (!phrase) {
      throw new ServerError('E_TARGET_INVALID', 'Неизвестная фраза чата');
    }
    const state = this.stateFor(game);
    let target: number | null = null;
    if (phrase.target === 'required') {
      if (targetSeat === null) {
        throw new ServerError('E_TARGET_INVALID', 'Выберите игрока для этой фразы');
      }
      const player = state.players.find((item) => item.seat === targetSeat);
      if (!player || !player.alive) {
        throw new ServerError('E_TARGET_INVALID', 'Цель должна быть живым игроком');
      }
      if (player.id === playerId) {
        throw new ServerError('E_TARGET_INVALID', 'Нельзя выбрать себя');
      }
      target = targetSeat;
    }
    const text = chatPhraseText(phrase, target);
    const now = this.now();
    const command: Command = {
      type: 'speech',
      actorId: playerId,
      kind: phrase.kind,
      targetSeat: target,
      text,
      phraseIds: [],
      now,
    };
    const applied = applyCommand(state, command);
    if (applied.error) {
      throw new ServerError(applied.error.code, applied.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, applied, undefined, false);
    return {
      seat: state.players.find((player) => player.id === playerId)?.seat ?? 0,
      nick: state.players.find((player) => player.id === playerId)?.nick ?? '',
      kind: phrase.kind,
      targetSeat: target,
      text,
      phraseIds: [],
      at: now,
    };
  }

  /** Истёк таймер представления в знакомстве (Д-1): слово переходит дальше. */
  private greetingTimeout(roomId: string, code: string): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return;
    }
    const state = this.stateFor(game);
    if (state.phase !== 'greeting' || !state.greeting || state.greeting.mode !== 'intro') {
      return;
    }
    const now = Math.max(this.now(), state.deadlineAt ?? 0);
    const command: Command = { type: 'phase_timeout', now };
    const applied = applyCommand(state, command);
    if (applied.error) {
      return;
    }
    // Следующему игроку — полный таймер представления.
    if (applied.state.greeting?.mode === 'intro') {
      applied.state.greeting.deadlineAt = now + this.durationFor('greeting');
      applied.state.deadlineAt = applied.state.greeting.deadlineAt;
      for (const event of applied.events) {
        if (event.type === 'greeting_turn') {
          event.payload.deadlineAt = applied.state.greeting.deadlineAt;
        }
      }
    }
    this.applyTransition(roomId, code, state, command, now, applied);
  }

  /** Состояние и принятые ночные выборы для движка ботов. */
  botContext(roomId: string): BotContext | null {
    const game = this.options.gameRepo.findRunning(roomId);
    const code = this.codes.get(roomId);
    if (!game || !code) {
      return null;
    }
    const state = this.stateFor(game);
    const pending = new Map<string, number | null>();
    if (isNightActionPhase(state.phase)) {
      for (const [actorId, action] of this.pendingFor(state.gameId)) {
        pending.set(actorId, action.targetSeat);
      }
    }
    return { code, state, pending };
  }

  /** Подсказка мафии: последний найденный доном шериф, пока он жив (Б-12). */
  mafiaHint(roomId: string): MafiaHintPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    const event = [...state.log]
      .reverse()
      .find(
        (item) =>
          item.type === 'don_check' &&
          item.payload.answer === 'sheriff' &&
          typeof item.payload.targetSeat === 'number',
      );
    if (!event) {
      return null;
    }
    const target = state.players.find((player) => player.seat === event.payload.targetSeat);
    if (!target || !target.alive || target.role !== 'sheriff') {
      return null;
    }
    return {
      targetSeat: target.seat,
      text: `Дон считает: игрок ${target.seat} — шериф. Его нужно убить.`,
    };
  }

  /** Лента реплик ботов текущей партии для реконнекта (Л-3). */
  speechesFor(roomId: string): SpeechPayload[] {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return [];
    }
    const state = this.stateFor(game);
    return state.log
      .filter((event) => event.type === 'player_speech')
      .slice(-20)
      .map((event) => toSpeechPayload(event.payload));
  }

  /** Последнее слово для реконнекта (П-24). */
  lastWordFor(roomId: string): LastWordPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.lastWordPayload(this.stateFor(game));
  }

  /** Оправдательная речь для реконнекта: кто из кандидатов говорит и до какого времени. */
  voteSpeechFor(roomId: string): VoteSpeechPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.voteSpeechPayload(this.stateFor(game));
  }

  private lastWordPayload(state: GameState): LastWordPayload | null {
    if (state.phase !== 'last_word' || !state.lastWord) {
      return null;
    }
    const speaker = state.players.find((player) => player.id === state.lastWord!.playerId);
    if (!speaker) {
      return null;
    }
    return {
      seat: speaker.seat,
      nick: speaker.nick,
      deadlineAt: state.deadlineAt,
      durationSec: Math.round(this.durationFor('last_word') / 1000),
    };
  }

  private voteSpeechPayload(state: GameState): VoteSpeechPayload | null {
    if (state.phase !== 'vote_speech' || !state.voteSpeech) {
      return null;
    }
    const speech = state.voteSpeech;
    const seatOf = (playerId: string): number | null =>
      state.players.find((player) => player.id === playerId)?.seat ?? null;
    const candidates = speech.candidates
      .flatMap((playerId) => {
        const seat = seatOf(playerId);
        return seat === null ? [] : [seat];
      })
      .sort((left, right) => left - right);
    const speakerSeat = seatOf(speech.candidates[speech.speakerIndex] ?? '');
    const nickBySeat =
      state.settings.playMode === 'remote'
        ? Object.fromEntries(
            speech.candidates.flatMap((playerId) => {
              const player = state.players.find((item) => item.id === playerId);
              return player ? [[String(player.seat), player.nick]] : [];
            }),
          )
        : null;
    return {
      roundNo: speech.roundNo,
      candidates,
      speakerSeat,
      speakerIndex: speech.speakerIndex,
      total: speech.candidates.length,
      deadlineAt: state.deadlineAt,
      durationSec: Math.round(this.durationFor('vote_speech') / 1000),
      nickBySeat,
    };
  }

  /** Состояние голосования для реконнекта: ведущему полный, игроку счётчик. */
  voteStateFor(roomId: string, forHost: boolean, playerId: string | null = null): VoteStatePayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    const payloads = this.votePayloads(state);
    if (!payloads) {
      return null;
    }
    if (forHost) {
      return payloads.host;
    }
    if (!payloads.players) {
      return null;
    }
    const youVoted =
      playerId !== null && (state.vote?.votes.some((vote) => vote.voterId === playerId) ?? false);
    return { ...payloads.players, youVoted };
  }

  /** Финальный экран после реконнекта: последняя завершённая партия комнаты (H-8). */
  finalPayloadFor(roomId: string): GameFinishedPayload | null {
    const row = this.options.gameRepo.latestFinished(roomId);
    if (!row || (row.winner !== 'city' && row.winner !== 'mafia' && row.winner !== 'aborted')) {
      return null;
    }
    return {
      winner: row.winner,
      gameId: row.id,
      durationSec: row.duration_sec ?? 0,
      roles: this.options.gameRepo.playersOf(row.id).map((player) => ({
        seat: player.seat,
        nick: player.nick_snapshot,
        role: player.role,
        alive: player.alive === 1,
        eliminatedAtRound: player.eliminated_at_round,
      })),
    };
  }

  /** Опции выбора для актора текущей подфазы (реконнект и замена выбора). */  actionOptionsFor(roomId: string, playerId: string): ActionOptionsPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    const kind = actionKindForPhase(state.phase);
    if (!kind || !actorsForPhase(state, kind).includes(playerId)) {
      return null;
    }
    return this.buildActionOptions(state).get(playerId) ?? null;
  }

  /** Последний результат проверки актора — для восстановления экрана P-7. */
  checkStateFor(roomId: string, playerId: string): CheckResultPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    const kind = actionKindForPhase(state.phase);
    if (kind !== 'don_check' && kind !== 'sheriff_check') {
      return null;
    }
    if (!actorsForPhase(state, kind).includes(playerId)) {
      return null;
    }
    const pending = this.pendingFor(state.gameId).get(playerId);
    if (!pending || pending.answer === null || pending.targetSeat === null) {
      return null;
    }
    return { phaseId: state.phaseId, targetSeat: pending.targetSeat, answer: pending.answer };
  }

  /** Прогресс подфазы для пульта ведущего. */
  hostActions(roomId: string): HostActionsStatePayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.hostActionsFor(this.stateFor(game));
  }

  /** Полная картина ночи для ведущего (реконнект пульта). */
  nightResultFor(roomId: string): NightResultPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    return state.phase === 'night_resolve' ? this.buildNightResult(state) : null;
  }

  /** Итог прошедшей ночи для восстановления экрана «Утро» после реконнекта. */
  morningResultFor(roomId: string): MorningResultPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    if (state.phase !== 'morning') {
      return null;
    }
    const event = [...state.log]
      .reverse()
      .find((item) => item.type === 'morning_result' && item.round === state.round);
    if (!event) {
      return null;
    }
    return {
      killedSeat: typeof event.payload.killedSeat === 'number' ? event.payload.killedSeat : null,
      healed: event.payload.healed === true,
    };
  }

  /** Итог закрытого тура для восстановления экрана голосования после реконнекта (М-6). */
  voteResultFor(roomId: string): VoteResultPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    if (
      (state.phase !== 'vote' && state.phase !== 'last_word') ||
      !state.vote ||
      !state.vote.closed
    ) {
      return null;
    }
    if (!state.vote.result) {
      return null;
    }
    return this.voteResultPayload(state, state.vote.result);
  }

  /** Список «свои» для адресной отправки конкретному игроку. */
  mafiaTeamFor(roomId: string, playerId: string): MafiaTeamPayload | null {    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    const state = this.stateFor(game);
    if (state.phase !== 'mafia_meet') {
      return null;
    }
    const player = state.players.find((item) => item.id === playerId);
    if (!player || !player.alive || !isMafiaRole(player.role)) {
      return null;
    }
    return buildMafiaTeam(state).get(playerId) ?? null;
  }

  /** Текущий таймер речи для ведущего (H-7) или null. */
  dayTimerFor(roomId: string): DayTimerPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.dayTimerPayload(this.stateFor(game));
  }

  /** Очередь знакомства для реконнекта (этап 1.3, Д-1…Д-3). */
  greetingTurnFor(roomId: string): GreetingTurnPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.greetingPayload(this.stateFor(game));
  }

  /** Очередь дневных ходов для реконнекта (этап 1.3, Д-5…Д-7). */
  dayTurnFor(roomId: string): DayTurnPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return null;
    }
    return this.dayTurnPayload(this.stateFor(game));
  }

  /** H-7: «следующий» (playerId=null) или выбранный вручную говорящий. */
  startDayTimer(roomId: string, code: string, playerId: string | null): DayTimerPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const command: Command = { type: 'day_timer_start', playerId, now };
    const result = applyCommand(state, command);
    if (result.error) {
      throw new ServerError(result.error.code, result.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, result, undefined, false);
    return this.dayTimerPayload(result.state);
  }

  /** H-7: «стоп»; слово остаётся за последним говорящим для порядка Д-Т2. */
  stopDayTimer(roomId: string, code: string): DayTimerPayload | null {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const command: Command = { type: 'day_timer_stop' };
    const result = applyCommand(state, command);
    if (result.error) {
      throw new ServerError(result.error.code, result.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, result, undefined, false);
    return null;
  }

  private dayTimerPayload(state: GameState): DayTimerPayload | null {
    const timer = state.dayTimer;
    if (!timer) {
      return null;
    }
    const speaker = state.players.find((player) => player.id === timer.speakerId);
    if (!speaker) {
      return null;
    }
    return {
      speakerSeat: speaker.seat,
      endsAt: timer.endsAt,
      paused: timer.paused,
      expired: timer.expired,
      durationSec: state.settings.dayTimerSec,
    };
  }

  dispose(): void {
    for (const timer of this.timers.values()) {
      this.clearTimer(timer);
    }
    this.timers.clear();
    this.listeners.clear();
    this.actionListeners.clear();
  }

  /**
   * Снимает завершённую (или брошенную) партию с учёта в памяти (v0.18, Б-53):
   * симулятор прогоняет тысячи партий и не должен копить их состояния и таймеры.
   */
  release(roomId: string, gameId: string): void {
    this.clearScheduled(roomId);
    this.states.delete(gameId);
    this.pending.delete(gameId);
    this.codes.delete(roomId);
  }

  // ----- переходы -----

  /** Перевод без сбора действий: раздача → ночь, утро → день → голосование → ночь. */
  private advance(roomId: string, code: string, _mode: TimerMode): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    const now = this.now();
    const nextPhase = this.nextPhase(state);
    const deadlineAt = nextPhase ? this.nextDeadline(state, nextPhase, now) : null;
    this.applyTransition(roomId, code, state, { type: 'next', now, deadlineAt }, now);
  }

  /** Закрывает подфазу действий: сначала применяет принятые выборы, затем разрешает. */
  private closePhase(roomId: string, code: string, mode: TimerMode): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (!isNightActionPhase(state.phase)) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Подфаза не собирает действий');
    }
    const kind = actionKindForPhase(state.phase);
    if (!kind) {
      throw new ServerError('E_NOT_YOUR_TURN', 'Подфаза не собирает действий');
    }
    const now = this.now();
    let working = state;
    const events: DomainEvent[] = [];

    for (const action of this.pendingFor(state.gameId).values()) {
      const command = commandFor(kind, action.actorId, action.targetSeat);
      const applied = applyCommand(working, command);
      if (!applied.error) {
        working = applied.state;
        events.push(...applied.events);
      }
    }

    const nextPhase = this.nextNightPhase(working);
    const deadlineAt = nextPhase ? now + this.durationFor(nextPhase) : null;
    const closeCommand: Command =
      mode === 'timeout' ? { type: 'phase_timeout', now } : { type: 'next', now, deadlineAt };
    const closed = applyCommand(working, closeCommand);
    if (closed.error) {
      throw new ServerError(closed.error.code, closed.error.message);
    }
    events.push(...closed.events);
    this.applyTransition(roomId, code, state, closeCommand, now, closed, events);
  }

  /** Закрывает голосование с телефонов по дедлайну (§4.1.6, `vote_timeout`). */
  private expireDayTimer(roomId: string, code: string): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      return;
    }
    const state = this.stateFor(game);
    const timer = state.dayTimer;
    if (!timer || timer.paused || timer.expired) {
      return;
    }
    const now = Math.max(this.now(), timer.endsAt);
    const command: Command = { type: 'day_timer_expire', now };
    const result = applyCommand(state, command);
    if (result.error) {
      return;
    }
    this.applyTransition(roomId, code, state, command, now, result, undefined, false);
  }

  private timeoutVote(roomId: string, code: string): void {
    const game = this.options.gameRepo.findRunning(roomId);
    if (!game) {
      throw new ServerError('E_NOT_FOUND', 'Активная партия не найдена');
    }
    const state = this.stateFor(game);
    if (
      state.phase !== 'vote' ||
      !state.vote ||
      state.settings.votingMode !== 'app' ||
      state.vote.closed
    ) {
      return;
    }
    const now = Math.max(this.now(), state.deadlineAt ?? 0);
    const command: Command = { type: 'phase_timeout', now };
    const applied = applyCommand(state, command);
    if (applied.error) {
      if (applied.error.code === 'E_STATE_INVALID') {
        return;
      }
      throw new ServerError(applied.error.code, applied.error.message);
    }
    this.applyTransition(roomId, code, state, command, now, applied);
  }

  private applyTransition(
    roomId: string,
    code: string,
    previous: GameState,
    _command: Command,
    now: number,
    prepared?: { state: GameState; events: DomainEvent[] },
    preparedEvents?: DomainEvent[],
    announce = true,
  ): void {
    let next: GameState;
    let events: DomainEvent[];
    if (prepared) {
      next = prepared.state;
      events = preparedEvents ?? prepared.events;
    } else {
      const result = applyCommand(previous, _command);
      if (result.error) {
        throw new ServerError(result.error.code, result.error.message);
      }
      next = result.state;
      events = result.events;
    }

    this.normalizeDeadline(next, events, now, previous);
    if (next.phase === 'finished' && next.winner !== null) {
      this.options.gameRepo.finish(next.gameId, next.winner, now);
      const finished = this.options.gameRepo.findById(next.gameId);
      for (const event of events) {
        if (event.type === 'game_finished') {
          event.payload.durationSec = finished?.duration_sec ?? 0;
        }
      }
    }
    this.options.gameRepo.appendEvents(next.gameId, events, now);
    if (previous.phaseId !== next.phaseId) {
      this.options.phaseRepo.close(previous.phaseId, now);
      this.ensurePhaseRow(next);
    } else {
      this.options.phaseRepo.updateDeadline(next.phaseId, next.deadlineAt);
    }
    if (events.some((event) => event.type === 'night_resolved')) {
      this.options.gameRepo.updateDoctorLast(
        next.gameId,
        next.doctorLastTargetId,
        next.doctorLastRound,
      );
    }

    this.states.set(next.gameId, next);
    this.codes.set(roomId, code);
    this.pending.set(next.gameId, this.loadPending(next));
    this.schedule(roomId, code, next);

    const publicEvents = events.filter(
      (event) => event.visibility === 'all' && event.type !== 'phase_changed',
    );
    // Смена фазы с тем же phaseId (передача слова следующему кандидату)
    // не рассылает phase:changed: клиенты получают `vote:speech` с новым дедлайном.
    const phaseAnnounced =
      announce &&
      (previous.phaseId !== next.phaseId ||
        events.some((item) => item.type === 'phase_changed'));
    const event: GamePhaseEvent = {
      roomId,
      code,
      announce: phaseAnnounced,
      payload: this.payloadFor(next),
      mafiaTeam: buildMafiaTeam(next),
      publicEvents,
      actionOptions: this.buildActionOptions(next),
      hostActions: this.hostActionsFor(next),
      nightResult: next.phase === 'night_resolve' ? this.buildNightResult(next) : null,
      voteState: this.votePayloads(next),
      voteSpeech: this.voteSpeechPayload(next),
      nominations: this.nominationsPayloadForState(next, null),
      defense: this.defensePayload(next),
      lastWord: this.lastWordPayload(next),
      dayTimer: this.dayTimerPayload(next),
      greeting: this.greetingPayload(next),
      dayTurn: this.dayTurnPayload(next),
    };
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /**
   * Длительности подфаз задаёт конфиг, ядро получает `deadlineAt` в команде.
   * Для таймаута ядро считает дедлайн само — здесь он приводится к конфигу.
   * Голосование с телефонов сохраняет текущий дедлайн при каждом голосе и
   * получает новый только на входе в тур и на переголосовании.
   */
  private normalizeDeadline(
    state: GameState,
    events: readonly DomainEvent[],
    now: number,
    previous: GameState,
  ): void {
    let desired: number | null;
    if (isNightPhase(state.phase)) {
      desired = now + this.durationFor(state.phase);
    } else if (state.phase === 'greeting') {
      // Д-1: время идёт только на представление текущего игрока.
      desired =
        state.greeting?.mode === 'intro' ? now + this.durationFor('greeting') : null;
    } else if (state.phase === 'defense') {
      desired = state.deadlineAt === null ? null : now + this.durationFor('defense');
    } else if (state.phase === 'vote_speech') {
      desired = state.deadlineAt === null ? null : now + this.durationFor('vote_speech');
    } else if (state.phase === 'last_word') {
      desired = now + this.durationFor('last_word');
    } else if (state.phase === 'vote' && state.vote) {
      if (state.vote.closed) {
        desired = null;
      } else if (state.settings.votingMode === 'host') {
        desired = null;
      } else {
        const newRound = previous.vote === null || previous.vote.roundNo !== state.vote.roundNo;
        desired = newRound ? now + this.durationFor('vote') : state.deadlineAt;
      }
    } else {
      desired = null;
    }
    if (state.deadlineAt === desired) {
      return;
    }
    state.deadlineAt = desired;
    if (state.greeting) {
      state.greeting.deadlineAt = desired;
    }
    for (const event of events) {
      if (event.type === 'phase_changed' && event.payload.phaseId === state.phaseId) {
        event.payload.deadlineAt = desired;
      }
      if (event.type === 'greeting_turn') {
        event.payload.deadlineAt = desired;
      }
    }
  }

  // ----- таймеры -----

  private schedule(roomId: string, code: string, state: GameState): void {
    this.clearScheduled(roomId);
    // Д-1: идёт время представления — по истечении слово переходит следующему.
    if (state.phase === 'greeting' && state.greeting?.mode === 'intro' && state.deadlineAt !== null) {
      const delay = Math.max(0, state.deadlineAt - this.now());
      const timer = this.setTimer(() => {
        this.timers.delete(roomId);
        try {
          this.greetingTimeout(roomId, code);
        } catch {
          // Знакомство уже перевели вручную — автоматический переход не нужен.
        }
      }, delay);
      this.timers.set(roomId, timer);
      return;
    }
    // Таймер речи живёт по своему дедлайну и не связан с дедлайном фазы.
    if (state.phase === 'day' && state.dayTimer && !state.dayTimer.paused && !state.dayTimer.expired) {
      const delay = Math.max(0, state.dayTimer.endsAt - this.now());
      const timer = this.setTimer(() => {
        this.timers.delete(roomId);
        this.expireDayTimer(roomId, code);
      }, delay);
      this.timers.set(roomId, timer);
      return;
    }
    const voteOpen =
      state.phase === 'vote' &&
      state.settings.votingMode === 'app' &&
      state.vote !== null &&
      !state.vote.closed;
    const speechOpen =
      (state.phase === 'defense' ||
        state.phase === 'vote_speech' ||
        state.phase === 'last_word') &&
      state.deadlineAt !== null;
    if (
      state.deadlineAt === null ||
      (!isNightPhase(state.phase) && !voteOpen && !speechOpen)
    ) {
      return;
    }
    const delay = Math.max(0, state.deadlineAt - this.now());
    const timeoutMode = isNightActionPhase(state.phase);
    const timer = this.setTimer(() => {
      this.timers.delete(roomId);
      try {
        if (state.phase === 'vote') {
          this.timeoutVote(roomId, code);
        } else if (
          state.phase === 'defense' ||
          state.phase === 'vote_speech' ||
          state.phase === 'last_word'
        ) {
          this.advance(roomId, code, 'auto');
        } else if (timeoutMode) {
          this.closePhase(roomId, code, 'timeout');
        } else {
          this.advance(roomId, code, 'auto');
        }
      } catch {
        // Подфазу уже закрыл ведущий — автоматический переход не нужен.
      }
    }, delay);
    this.timers.set(roomId, timer);
  }

  private clearScheduled(roomId: string): void {
    const timer = this.timers.get(roomId);
    if (timer === undefined) {
      return;
    }
    this.clearTimer(timer);
    this.timers.delete(roomId);
  }

  // ----- состояние и данные -----

  private stateFor(game: GameRow): GameState {
    const cached = this.states.get(game.id);
    if (cached) {
      return cached;
    }
    const restored = this.options.gameRepo.restoreState(game);
    this.pending.set(restored.gameId, this.loadPending(restored));
    this.restoreResolved(restored);
    this.states.set(restored.gameId, restored);
    return restored;
  }

  /** Восстанавливает выбор акторов текущей подфазы из таблицы `action`. */
  private loadPending(state: GameState): Map<string, PendingAction> {
    const result = new Map<string, PendingAction>();
    if (!isNightActionPhase(state.phase) || state.phaseId === '') {
      return result;
    }
    const rows = this.options.actionRepo.listPhase(state.phaseId);
    if (rows.length === 0) {
      return result;
    }
    const gpToPlayer = new Map<string, string>();
    for (const row of this.options.gameRepo.playersOf(state.gameId)) {
      gpToPlayer.set(row.id, row.player_id ?? row.id);
    }
    for (const row of rows) {
      const actorId = gpToPlayer.get(row.actor_id);
      if (!actorId) {
        continue;
      }
      const targetId = row.target_id ? gpToPlayer.get(row.target_id) ?? null : null;
      const targetSeat =
        targetId === null
          ? null
          : state.players.find((player) => player.id === targetId)?.seat ?? null;
      const parsed = this.options.actionRepo.parseResult(row);
      result.set(actorId, {
        actorId,
        targetSeat,
        answer: readAnswer(parsed?.answer),
        at: row.created_at,
      });
    }
    return result;
  }

  /** После рестарта в `night_resolve`/`morning` поднимает итог ночи из журнала. */
  private restoreResolved(state: GameState): void {
    if (state.night.resolved !== null) {
      return;
    }
    if (state.phase !== 'night_resolve' && state.phase !== 'morning') {
      return;
    }
    const event = [...state.log]
      .reverse()
      .find((item) => item.type === 'night_resolved' && item.round === state.round);
    if (!event) {
      return;
    }
    const payload = event.payload;
    const seatToId = (value: unknown): string | null => {
      if (typeof value !== 'number') {
        return null;
      }
      return state.players.find((player) => player.seat === value)?.id ?? null;
    };
    state.night.resolved = {
      shotTargetId: seatToId(payload.shotSeat),
      killedId: seatToId(payload.killedSeat),
      healed: payload.healed === true,
      cancelled: payload.cancelled === true,
      tie: payload.tie === true,
      missed: payload.missed === true,
      donDecided: payload.donDecided === true,
    };
  }

  private pendingFor(gameId: string): Map<string, PendingAction> {
    const existing = this.pending.get(gameId);
    if (existing) {
      return existing;
    }
    const created = new Map<string, PendingAction>();
    this.pending.set(gameId, created);
    return created;
  }

  private persistAction(
    state: GameState,
    actorId: string,
    kind: NightActionKind,
    targetSeat: number | null,
    answer: CheckAnswer | null,
    now: number,
  ): void {
    const actorRow = this.gamePlayerId(state.gameId, actorId);
    if (actorRow === null) {
      return;
    }
    const targetPlayer =
      targetSeat === null
        ? null
        : state.players.find((player) => player.seat === targetSeat) ?? null;
    const targetRow = targetPlayer ? this.gamePlayerId(state.gameId, targetPlayer.id) : null;
    this.options.actionRepo.save({
      gameId: state.gameId,
      phaseId: state.phaseId,
      actorId: actorRow,
      targetId: targetRow,
      kind,
      roundNo: state.round,
      result: answer === null ? null : { answer, targetSeat },
      createdAt: now,
    });
  }

  private gamePlayerId(gameId: string, playerId: string): string | null {
    const row = this.options.gameRepo
      .playersOf(gameId)
      .find((item) => (item.player_id ?? item.id) === playerId);
    return row?.id ?? null;
  }

  private ensurePhaseRow(state: GameState): void {
    this.options.phaseRepo.ensure({
      id: state.phaseId,
      gameId: state.gameId,
      type: state.phase,
      roundNo: state.round,
      startedAt: this.now(),
      deadlineAt: state.deadlineAt,
    });
  }

  private nextNightPhase(state: GameState): Phase | null {
    if (state.phase === 'dealing') {
      return 'greeting';
    }
    if (state.phase === 'greeting') {
      return 'night_intro';
    }
    const sequence = nightSequence(state);
    const index = sequence.indexOf(state.phase as NightPhase);
    if (index < 0) {
      return null;
    }
    return sequence[index + 1] ?? null;
  }

  /** Следующая фаза по §4.1.2: ночь → утро → день → голосование → ночь. */
  private nextPhase(state: GameState): Phase | null {
    switch (state.phase) {
      case 'dealing':
        return 'greeting';
      case 'greeting':
        return 'night_intro';
      case 'morning':
        return 'day';
      case 'day':
        return state.nominations.some((nomination) => nomination.targetIds.length > 0)
          ? 'defense'
          : 'vote';
      case 'defense': {
        const defense = state.defense;
        return defense !== null && defense.speakerIndex + 1 < defense.candidates.length
          ? 'defense'
          : 'vote';
      }
      case 'vote_speech': {
        const speech = state.voteSpeech;
        return speech !== null && speech.speakerIndex + 1 < speech.candidates.length
          ? 'vote_speech'
          : 'vote';
      }
      case 'last_word': {
        const lastWord = state.lastWord;
        return lastWord !== null && lastWord.doubleExile && lastWord.ballotNo === 1
          ? 'vote'
          : 'night_intro';
      }
      case 'vote':
        return 'night_intro';
      case 'finished':
        return null;
      default: {
        const sequence = nightSequence(state);
        const index = sequence.indexOf(state.phase as NightPhase);
        if (index < 0) {
          return null;
        }
        return sequence[index + 1] ?? 'morning';
      }
    }
  }

  /** Дедлайн следующей фазы; у дня и голосования ведущего таймаута нет. */
  private nextDeadline(state: GameState, phase: Phase, now: number): number | null {
    if (phase === 'defense') {
      return now + this.durationFor('defense');
    }
    if (phase === 'vote_speech') {
      return now + this.durationFor('vote_speech');
    }
    if (phase === 'last_word') {
      return now + this.durationFor('last_word');
    }
    if (phase === 'greeting') {
      // Д-1: таймер знакомства ведёт очередь; без очереди (старый режим) — null.
      return state.settings.turnMode ? now + this.durationFor('greeting') : null;
    }
    if (phase === 'vote' && state.settings.votingMode === 'host') {
      return null;
    }
    const duration = this.durationFor(phase);
    return duration > 0 ? now + duration : null;
  }

  private payloadFor(state: GameState): PhaseChangedPayload {
    return {
      phaseId: state.phaseId,
      phase: state.phase,
      roundNo: state.round,
      deadlineAt: state.deadlineAt,
      durationMs: this.durationFor(state.phase),
      nextPhase: this.nextPhase(state),
    };
  }

  private durationFor(phase: Phase): number {
    switch (phase) {
      case 'night_intro':
        return this.options.timing.nightIntroMs;
      case 'mafia_meet':
        return this.options.timing.mafiaMeetMs;
      case 'mafia_shot':
        return this.options.timing.mafiaShotMs;
      case 'don_check':
        return this.options.timing.donCheckMs;
      case 'sheriff_check':
        return this.options.timing.sheriffCheckMs;
      case 'doctor_heal':
        return this.options.timing.doctorHealMs;
      case 'night_resolve':
        return this.options.timing.nightResolveMs;
      case 'vote':
        return this.options.timing.voteMs;
      case 'defense':
        return this.options.timing.defenseMs ?? DEFAULT_DURATIONS_MS.defense;
      case 'vote_speech':
        return this.options.timing.voteSpeechMs ?? DEFAULT_DURATIONS_MS.vote_speech;
      case 'last_word':
        return this.options.timing.lastWordMs ?? DEFAULT_DURATIONS_MS.last_word;
      case 'greeting':
        return this.options.timing.greetingMs ?? DEFAULT_DURATIONS_MS.greeting;
      default:
        return DEFAULT_DURATIONS_MS[phase];
    }
  }

  /** Очередь знакомства для рассылки и реконнекта (этап 1.3, Д-1…Д-3). */
  private greetingPayload(state: GameState): GreetingTurnPayload | null {
    const greeting = state.greeting;
    if (state.phase !== 'greeting' || !greeting) {
      return null;
    }
    const seatOf = (id: string | null): number | null =>
      id === null ? null : state.players.find((player) => player.id === id)?.seat ?? null;
    const speakerId = greeting.mode === 'intro' ? greeting.speakers[greeting.speakerIndex] ?? null : null;
    const speaker = speakerId ? state.players.find((player) => player.id === speakerId) : undefined;
    return {
      roundNo: state.round,
      mode: greeting.mode,
      speakers: greeting.speakers
        .map((id) => seatOf(id))
        .filter((seat): seat is number => seat !== null),
      speakerSeat: speaker?.seat ?? null,
      speakerNick: speaker?.nick ?? null,
      index: greeting.speakerIndex,
      total: greeting.speakers.length,
      deadlineAt: greeting.deadlineAt,
    };
  }

  /** Очередь дневных ходов для рассылки и реконнекта (этап 1.3, Д-5…Д-7). */
  private dayTurnPayload(state: GameState): DayTurnPayload | null {
    const turn = state.dayTurn;
    if (state.phase !== 'day' || !turn) {
      return null;
    }
    const seatOf = (id: string | null): number | null =>
      id === null ? null : state.players.find((player) => player.id === id)?.seat ?? null;
    const speakerId = turn.speakers[turn.speakerIndex] ?? null;
    const speaker = speakerId ? state.players.find((player) => player.id === speakerId) : undefined;
    return {
      roundNo: state.round,
      speakers: turn.speakers
        .map((id) => seatOf(id))
        .filter((seat): seat is number => seat !== null),
      speakerSeat: speaker?.seat ?? null,
      speakerNick: speaker?.nick ?? null,
      index: turn.speakerIndex,
      total: turn.speakers.length,
      isLast: turn.speakerIndex + 1 >= turn.speakers.length,
    };
  }

  // ----- сборка payload'ов -----

  /**
   * Прогресс голосования (§4.4.2): ведущему — места и ожидание, игрокам —
   * только счётчик (П-7). В режиме ведущего игрокам `vote:state` не уходит.
   */
  private votePayloads(
    state: GameState,
  ): { host: VoteStatePayload; players: VoteStatePayload | null } | null {
    if (state.phase !== 'vote' || !state.vote) {
      return null;
    }
    const vote = state.vote;
    const seatOf = (playerId: string): number | null =>
      state.players.find((player) => player.id === playerId)?.seat ?? null;
    const aliveSeats = state.players
      .filter((player) => player.alive)
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const eligibleIds = state.players.filter((player) => player.alive).map((player) => player.id);
    const voterSeats = eligibleIds
      .flatMap((playerId) => {
        const seat = seatOf(playerId);
        return seat === null ? [] : [seat];
      })
      .sort((left, right) => left - right);
    const votedSeats = vote.votes
      .flatMap((item) => {
        const seat = seatOf(item.voterId);
        return seat === null ? [] : [seat];
      })
      .sort((left, right) => left - right);
    const notVotedSeats = voterSeats.filter((seat) => !votedSeats.includes(seat));
    const candidateSeats = vote.candidates
      ? vote.candidates
          .flatMap((playerId) => {
            const seat = seatOf(playerId);
            return seat === null ? [] : [seat];
          })
          .sort((left, right) => left - right)
      : null;

    const base = {
      ballotNo: vote.ballotNo,
      doubleExile: vote.doubleExile,
      roundNo: vote.roundNo,
      candidates: candidateSeats,
      revote: vote.isRevote,
      seats: aliveSeats,
      voterSeats,
      total: voterSeats.length,
      deadlineAt: state.deadlineAt,
      closed: vote.closed,
    };

    const host: VoteStatePayload = {
      ...base,
      votedCount: votedSeats.length,
      votedSeats,
      notVotedSeats,
    };
    if (state.settings.votingMode === 'host') {
      return { host, players: null };
    }
    // В удалённой игре номеров на столе нет: рядом с номером показываем ник (UI-5).
    const nickBySeat =
      state.settings.playMode === 'remote'
        ? Object.fromEntries(
            state.players
              .filter((player) => player.alive)
              .map((player) => [String(player.seat), player.nick]),
          )
        : null;
    return { host, players: { ...base, votedCount: votedSeats.length, nickBySeat } };
  }

  private voteResultPayload(state: GameState, result: VoteResult): VoteResultPayload {
    const eliminatedSeat =
      result.eliminatedId === null
        ? null
        : state.players.find((player) => player.id === result.eliminatedId)?.seat ?? null;
    return {
      doubleExileQueued: result.tie && !result.revote,
      roundNo: result.roundNo,
      eliminatedSeat,
      tallies: result.tallies.map((row) => ({ seat: row.seat, count: row.count })),
      tie: result.tie,
      revote: result.revote,
      lastWord: state.lastWord !== null,
    };
  }

  private buildActionOptions(state: GameState): Map<string, ActionOptionsPayload> {
    const result = new Map<string, ActionOptionsPayload>();
    const kind = actionKindForPhase(state.phase);
    if (!kind) {
      return result;
    }
    const aliveSeats = state.players
      .filter((player) => player.alive)
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const pending = this.pendingFor(state.gameId);

    for (const actorId of actorsForPhase(state, kind)) {
      const actor = state.players.find((player) => player.id === actorId);
      if (!actor) {
        continue;
      }
      const seats = aliveSeats.filter((seat) => {
        if (kind === 'don_check' || kind === 'sheriff_check') {
          return seat !== actor.seat;
        }
        return true;
      });
      const disabledSeats: number[] = [];
      const disabledReasons: Record<string, string> = {};
      if (kind === 'doctor_heal') {
        const repeatSeat = this.doctorRepeatSeat(state);
        if (repeatSeat !== null && seats.includes(repeatSeat)) {
          disabledSeats.push(repeatSeat);
          disabledReasons[String(repeatSeat)] = 'нельзя лечить две ночи подряд';
        }
      }
      const nickBySeat: Record<string, string> | null =
        state.settings.playMode === 'remote'
          ? Object.fromEntries(
              seats.map((seat) => [
                String(seat),
                state.players.find((player) => player.seat === seat)?.nick ?? '',
              ]),
            )
          : null;
      const action = pending.get(actorId);
      result.set(actorId, {
        phaseId: state.phaseId,
        phase: state.phase,
        seats,
        disabledSeats,
        disabledReasons,
        nickBySeat,
        canSkip: false,
        deadlineAt: state.deadlineAt,
        selectedSeat: action?.targetSeat ?? null,
      });
    }
    return result;
  }

  /** Запрет Р-6: цель непосредственно предыдущей ночи, если раунды соседние. */
  private doctorRepeatSeat(state: GameState): number | null {
    if (state.doctorLastTargetId === null || state.doctorLastRound !== state.round - 1) {
      return null;
    }
    return state.players.find((player) => player.id === state.doctorLastTargetId)?.seat ?? null;
  }

  private hostActionsFor(state: GameState): HostActionsStatePayload | null {
    const kind = actionKindForPhase(state.phase);
    if (!kind) {
      return null;
    }
    const pending = this.pendingFor(state.gameId);
    const expected: HostActionEntry[] = [];
    for (const actorId of actorsForPhase(state, kind)) {
      const player = state.players.find((item) => item.id === actorId);
      if (!player) {
        continue;
      }
      const action = pending.get(actorId);
      expected.push({
        seat: player.seat,
        nick: player.nick,
        role: player.role,
        done: action !== undefined,
        targetSeat: action?.targetSeat ?? null,
        answer: action?.answer ?? null,
      });
    }
    const doneCount = expected.filter((entry) => entry.done).length;
    return {
      phaseId: state.phaseId,
      phase: state.phase,
      roundNo: state.round,
      deadlineAt: state.deadlineAt,
      expected,
      doneCount,
      waitingCount: expected.length - doneCount,
      aliveSeats: state.players
        .filter((player) => player.alive)
        .map((player) => player.seat)
        .sort((left, right) => left - right),
    };
  }

  private buildNightResult(state: GameState): NightResultPayload | null {
    const resolved = state.night.resolved;
    if (!resolved) {
      return null;
    }
    const seatOfId = (id: string | null): number | null =>
      id === null ? null : state.players.find((player) => player.id === id)?.seat ?? null;
    const votes = state.night.mafiaVotes.map((vote) => ({
      actorSeat: seatOfId(vote.actorId) ?? 0,
      targetSeat: vote.targetId === null ? null : seatOfId(vote.targetId),
    }));
    const checks: NightResultPayload['checks'] = [];
    const don = state.players.find((player) => player.role === 'don');
    const sheriff = state.players.find((player) => player.role === 'sheriff');
    if (state.night.donCheck) {
      checks.push({
        kind: 'don_check',
        actorSeat: don?.seat ?? 0,
        targetSeat: state.night.donCheck.targetSeat,
        answer: state.night.donCheck.answer,
      });
    }
    if (state.night.sheriffCheck) {
      checks.push({
        kind: 'sheriff_check',
        actorSeat: sheriff?.seat ?? 0,
        targetSeat: state.night.sheriffCheck.targetSeat,
        answer: state.night.sheriffCheck.answer,
      });
    }
    return {
      phaseId: state.phaseId,
      roundNo: state.round,
      shotSeat: seatOfId(resolved.shotTargetId),
      killedSeat: seatOfId(resolved.killedId),
      healedSeat: seatOfId(state.night.doctorHealTargetId),
      healed: resolved.healed,
      cancelled: resolved.cancelled,
      tie: resolved.tie,
      missed: resolved.missed,
      donDecided: resolved.donDecided,
      votes,
      checks,
    };
  }
}

function commandFor(
  kind: NightActionKind,
  actorId: string,
  targetSeat: number | null,
): Command {
  switch (kind) {
    case 'mafia_shot':
      return { type: 'mafia_shot', actorId, targetSeat };
    case 'don_check':
      if (targetSeat === null) {
        throw new ServerError('E_TARGET_INVALID', 'Дон выбирает живого игрока');
      }
      return { type: 'don_check', actorId, targetSeat };
    case 'sheriff_check':
      if (targetSeat === null) {
        throw new ServerError('E_TARGET_INVALID', 'Шериф выбирает живого игрока');
      }
      return { type: 'sheriff_check', actorId, targetSeat };
    case 'doctor_heal':
      return { type: 'doctor_heal', actorId, targetSeat };
  }
}

/** Payload события `player_speech` → `speech` протокола. */
export function toSpeechPayload(payload: Record<string, unknown>): SpeechPayload {
  return {
    seat: typeof payload.seat === 'number' ? payload.seat : 0,
    nick: typeof payload.nick === 'string' ? payload.nick : '',
    kind: (typeof payload.kind === 'string' ? payload.kind : 'lie_civilian') as SpeechKind,
    targetSeat: typeof payload.targetSeat === 'number' ? payload.targetSeat : null,
    text: typeof payload.text === 'string' ? payload.text : '',
    phraseIds: Array.isArray(payload.phraseIds)
      ? payload.phraseIds.filter((id): id is string => typeof id === 'string')
      : [],
    at: typeof payload.at === 'number' ? payload.at : 0,
  };
}

function readAnswer(value: unknown): CheckAnswer | null {
  return value === 'mafia' || value === 'civilian' || value === 'sheriff' || value === 'not_sheriff'
    ? value
    : null;
}

/** Живая мафия и дон видят себя и своих; список адресный для каждого. */
function buildMafiaTeam(state: GameState): Map<string, MafiaTeamPayload> {
  const result = new Map<string, MafiaTeamPayload>();
  if (state.phase !== 'mafia_meet') {
    return result;
  }
  const mafia = state.players.filter((player) => player.alive && isMafiaRole(player.role));
  if (mafia.length < 2) {
    return result;
  }
  const teammates = mafia.map((player) => ({
    seat: player.seat,
    nick: player.nick,
    isDon: player.role === 'don',
  }));
  const payload: MafiaTeamPayload = { teammates, deadlineAt: state.deadlineAt };
  for (const player of mafia) {
    result.set(player.id, payload);
  }
  return result;
}
