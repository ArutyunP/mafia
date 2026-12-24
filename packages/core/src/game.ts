import { defaultComposition, validateComposition } from './composition.js';
import {
  checkResult,
  emitEvent,
  gameFinished,
  hostEvent,
  morningResult,
  phaseChanged,
  playerEliminated,
  playerEvent,
  publicEvent,
  roleAssigned,
  teammates,
  voteResult,
} from './events.js';
import {
  DEFAULT_DURATIONS_MS,
  checkTarget,
  isNightPhase,
  nightSequence,
  resolveNight,
} from './night.js';
import { isMafiaRole, playerById, playerBySeat, roleLabel, seatOf } from './players.js';
import { mulberry32, shuffle } from './rng.js';
import {
  DomainError,
  type Command,
  type CommandResult,
  type Composition,
  type CreateGameInput,
  type DayTimer,
  type DomainEvent,
  type ErrorCode,
  type GamePlayer,
  type GameState,
  type NightPhase,
  type NightState,
  type Phase,
  type Player,
  type Role,
  type Settings,
  type Vote,
  type Winner,
} from './types.js';
import { canVote, isVoteTargetAllowed, tallyVotes } from './vote.js';
import { determineWinner } from './victory.js';

export const DEFAULT_SETTINGS: Settings = {
  playMode: 'local',
  votingMode: 'host',
  dayTimerSec: 0,
  revealEliminatedRole: false,
  highlightAction: true,
  vibration: false,
};

interface PhaseTiming {
  now?: number;
  deadlineAt?: number | null;
}

function emptyNight(): NightState {
  return {
    mafiaVotes: [],
    donCheck: null,
    sheriffCheck: null,
    doctorHealTargetId: null,
    doctorActed: false,
    resolved: null,
  };
}

function cloneState(state: GameState): GameState {
  return JSON.parse(JSON.stringify(state)) as GameState;
}

function phaseIdFor(gameId: string, round: number, phase: Phase): string {
  return `${gameId}:${round}:${phase}`;
}

function buildRoleDeck(composition: Composition): Role[] {
  const deck: Role[] = [];
  if (composition.don === 1) {
    deck.push('don');
  }
  for (let index = 0; index < composition.mafia - composition.don; index += 1) {
    deck.push('mafia');
  }
  for (let index = 0; index < composition.sheriff; index += 1) {
    deck.push('sheriff');
  }
  for (let index = 0; index < composition.doctor; index += 1) {
    deck.push('doctor');
  }
  for (let index = 0; index < composition.civilian; index += 1) {
    deck.push('civilian');
  }
  return deck;
}

function validateSettings(settings: Settings): void {
  if (!Number.isInteger(settings.dayTimerSec) || settings.dayTimerSec < 0 || settings.dayTimerSec > 300) {
    throw new DomainError('E_SETTINGS_INVALID', 'Таймер речи должен быть целым числом от 0 до 300 секунд');
  }
  if (settings.playMode === 'remote' && settings.votingMode !== 'app') {
    throw new DomainError('E_MODE_INVALID', 'В удалённой игре голосование только с телефонов');
  }
}

function validatePlayers(players: readonly Player[]): void {
  if (players.length < 5 || players.length > 20) {
    throw new DomainError('E_PLAYER_COUNT', `Нужно от 5 до 20 игроков, получено ${players.length}`);
  }
  const ids = new Set<string>();
  for (const player of players) {
    if (ids.has(player.id)) {
      throw new DomainError('E_STATE_INVALID', `Игрок с идентификатором ${player.id} указан дважды`);
    }
    ids.add(player.id);
    const nick = player.nick.trim();
    if (nick.length < 1 || nick.length > 16) {
      throw new DomainError('E_NICK_INVALID', 'Ник должен быть от 1 до 16 символов');
    }
  }
}

/**
 * Старт партии: валидация входа, места 1..N, раздача ролей, состояние `dealing`.
 * Все случайности детерминированы сидом (Я-4).
 */
export function createGame(input: CreateGameInput): GameState {
  validatePlayers(input.players);
  const composition = input.composition ?? defaultComposition(input.players.length);
  const validation = validateComposition(composition, input.players.length);
  if (!validation.valid) {
    throw new DomainError('E_COMPOSITION_INVALID', validation.errors.join('; '));
  }
  const settings: Settings = { ...DEFAULT_SETTINGS, ...input.settings };
  validateSettings(settings);

  const random = mulberry32(input.seed ?? 1);
  const deck = shuffle(buildRoleDeck(composition), random);
  const players: GamePlayer[] = input.players.map((player, index) => ({
    id: player.id,
    nick: player.nick.trim(),
    seat: index + 1,
    role: deck[index]!,
    alive: true,
    eliminatedAtRound: null,
    eliminatedCause: null,
  }));

  const gameId = input.gameId ?? `game-${input.seed ?? 1}`;
  const state: GameState = {
    gameId,
    phase: 'dealing',
    phaseId: phaseIdFor(gameId, 0, 'dealing'),
    round: 0,
    players,
    settings,
    composition,
    compositionWarnings: validation.warnings,
    seq: 0,
    winner: null,
    paused: false,
    deadlineAt: null,
    startedAt: input.now ?? 0,
    night: emptyNight(),
    vote: null,
    doubleExilePending: false,
    dayTimer: null,
    dayLastSpeakerId: null,
    doctorLastTargetId: null,
    doctorLastRound: null,
    log: [],
  };

  const out: DomainEvent[] = [];
  emitEvent(state, out, publicEvent('game_started', { gameId, composition }));
  for (const player of players) {
    emitEvent(state, out, roleAssigned(player.id, player.role, roleLabel(player.role)));
  }
  const mafiaPlayers = players.filter((player) => isMafiaRole(player.role));
  const team = mafiaPlayers.map((player) => ({
    seat: player.seat,
    nick: player.nick,
    isDon: player.role === 'don',
  }));
  for (const player of mafiaPlayers) {
    emitEvent(state, out, teammates(player.id, team));
  }
  const deadlineAt =
    input.now === undefined ? null : input.now + DEFAULT_DURATIONS_MS.dealing;
  state.deadlineAt = deadlineAt;
  emitEvent(
    state,
    out,
    phaseChanged({
      phase: 'dealing',
      phaseId: state.phaseId,
      roundNo: 0,
      deadlineAt,
      durationMs: DEFAULT_DURATIONS_MS.dealing,
    }),
  );
  if (validation.warnings.length > 0) {
    emitEvent(state, out, hostEvent('composition_warning', { warnings: validation.warnings }));
  }
  return state;
}

function computeDeadline(phase: Phase, timing: PhaseTiming): number | null {
  if (timing.deadlineAt !== undefined) {
    return timing.deadlineAt;
  }
  const duration = DEFAULT_DURATIONS_MS[phase];
  if (timing.now === undefined || duration <= 0) {
    return null;
  }
  return timing.now + duration;
}

function enterPhase(
  state: GameState,
  out: DomainEvent[],
  phase: Phase,
  timing: PhaseTiming,
  extra: Record<string, unknown> = {},
): void {
  state.phase = phase;
  state.phaseId = phaseIdFor(state.gameId, state.round, phase);
  state.deadlineAt = computeDeadline(phase, timing);
  state.dayTimer = null;
  emitEvent(
    state,
    out,
    phaseChanged({
      phase,
      phaseId: state.phaseId,
      roundNo: state.round,
      deadlineAt: state.deadlineAt,
      durationMs: DEFAULT_DURATIONS_MS[phase],
      ...extra,
    }),
  );
}

function finishGame(state: GameState, out: DomainEvent[], winner: Winner): void {
  state.winner = winner;
  state.phase = 'finished';
  state.phaseId = phaseIdFor(state.gameId, state.round, 'finished');
  state.deadlineAt = null;
  state.dayTimer = null;
  emitEvent(
    state,
    out,
    gameFinished({
      winner,
      gameId: state.gameId,
      roles: state.players.map((player) => ({
        seat: player.seat,
        nick: player.nick,
        role: player.role,
        alive: player.alive,
        eliminatedAtRound: player.eliminatedAtRound,
      })),
    }),
  );
}

function startNight(state: GameState, out: DomainEvent[], round: number, timing: PhaseTiming): void {
  state.round = round;
  state.night = emptyNight();
  state.vote = null;
  enterPhase(state, out, 'night_intro', timing);
}

function enterMorning(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  enterPhase(state, out, 'morning', timing);
  const resolved = state.night.resolved;
  const killedSeat =
    resolved && resolved.killedId ? playerById(state, resolved.killedId)?.seat ?? null : null;
  emitEvent(state, out, morningResult(killedSeat, resolved?.healed ?? false));
}

function enterDay(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  enterPhase(state, out, 'day', timing);
}

function enterVote(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  const doubleExile = state.doubleExilePending;
  state.doubleExilePending = false;
  state.vote = {
    ballotNo: 1,
    doubleExile,
    roundNo: 1,
    candidates: null,
    votes: [],
    result: null,
    revote: false,
    closed: false,
  };
  enterPhase(state, out, 'vote', timing, { voteRoundNo: 1, ballotNo: 1, doubleExile });
}

function enterSecondBallot(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  const roundNo = state.vote!.roundNo + 1;
  state.vote = { roundNo, ballotNo: 2, doubleExile: true, candidates: null, votes: [], result: null, revote: false, closed: false };
  enterPhase(state, out, 'vote', timing, { voteRoundNo: roundNo, ballotNo: 2, doubleExile: true });
  state.phaseId = `${state.gameId}:${state.round}:vote:${roundNo}`;
  const event = out.at(-1);
  if (event?.type === 'phase_changed') event.payload.phaseId = state.phaseId;
}

function finalizeVote(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  const vote = state.vote;
  if (!vote) {
    return;
  }
  const roundNo = vote.roundNo;
  const isRevote = vote.candidates !== null;
  const result = tallyVotes(state, vote.votes, roundNo);
  if (isRevote) {
    result.revote = false;
  }
  vote.result = result;

  if (!isRevote && result.revote) {
    const maxCount = result.tallies[0]?.count ?? 0;
    const leaderIds = result.tallies
      .filter((row) => row.count === maxCount)
      .flatMap((row) => {
        const leader = playerBySeat(state, row.seat);
        return leader ? [leader.id] : [];
      });
    vote.candidates = leaderIds;
    vote.roundNo = roundNo + 1;
    vote.votes = [];
    vote.closed = false;
    vote.revote = true;
    state.deadlineAt =
      timing.now === undefined ? null : timing.now + DEFAULT_DURATIONS_MS.vote;
    emitEvent(
      state,
      out,
      voteResult({
        eliminatedSeat: null,
        tallies: result.tallies,
        tie: true,
        roundNo,
        revote: true,
      }),
    );
    return;
  }

  vote.closed = true;
  vote.revote = false;
  if (isRevote && result.tie) {
    state.doubleExilePending = true;
    emitEvent(state, out, publicEvent('double_exile_queued', { nextRound: state.round + 1 }));
  }
  const eliminatedId = result.eliminatedId;
  emitEvent(
    state,
    out,
    voteResult({
      eliminatedSeat: eliminatedId ? seatOf(state, eliminatedId) : null,
      tallies: result.tallies,
      tie: result.tie,
      roundNo,
      revote: false,
      doubleExileQueued: isRevote && result.tie,
    }),
  );

  if (eliminatedId) {
    const eliminated = playerById(state, eliminatedId);
    if (eliminated) {
      eliminated.alive = false;
      eliminated.eliminatedAtRound = state.round;
      eliminated.eliminatedCause = 'vote';
      const payload: Record<string, unknown> = {
        seat: eliminated.seat,
        cause: 'vote',
        roundNo: state.round,
      };
      if (state.settings.revealEliminatedRole) {
        payload.role = eliminated.role;
      }
      emitEvent(state, out, playerEliminated(payload));
      const winner = determineWinner(state);
      if (winner) {
        finishGame(state, out, winner);
      }
    }
  }
}

function reject(original: GameState, code: ErrorCode, message: string): CommandResult {
  return { state: original, events: [], error: { code, message } };
}

function wrongPhase(
  original: GameState,
  state: GameState,
  expected: Phase,
): CommandResult {
  const code: ErrorCode =
    isNightPhase(state.phase) || state.phase === 'vote' ? 'E_PHASE_CLOSED' : 'E_NOT_YOUR_TURN';
  return reject(original, code, `Команда недоступна в фазе ${state.phase}, ожидается ${expected}`);
}

function advanceNight(state: GameState, out: DomainEvent[], timing: PhaseTiming): void {
  if (state.phase === 'night_resolve') {
    enterMorning(state, out, timing);
    return;
  }
  const sequence = nightSequence(state);
  const currentIndex = sequence.indexOf(state.phase as NightPhase);
  if (currentIndex < 0) {
    return;
  }
  const nextPhase = sequence[currentIndex + 1];
  if (!nextPhase) {
    return;
  }
  if (nextPhase === 'night_resolve') {
    enterPhase(state, out, 'night_resolve', timing);
    resolveNight(state, out);
    const winner = determineWinner(state);
    if (winner) {
      finishGame(state, out, winner);
    }
    return;
  }
  enterPhase(state, out, nextPhase, timing);
}

function handleNext(state: GameState, out: DomainEvent[], command: Extract<Command, { type: 'next' }>): CommandResult {
  if (state.paused) {
    return reject(state, 'E_STATE_INVALID', 'Партия на паузе');
  }
  const timing: PhaseTiming = { now: command.now, deadlineAt: command.deadlineAt };
  switch (state.phase) {
    case 'dealing':
      startNight(state, out, 1, timing);
      return { state, events: out };
    case 'morning':
      enterDay(state, out, timing);
      return { state, events: out };
    case 'day':
      enterVote(state, out, timing);
      return { state, events: out };
    case 'vote':
      if (!state.vote || !state.vote.result || state.vote.revote) {
        return reject(state, 'E_STATE_INVALID', 'Голосование ещё не завершено');
      }
      if (state.vote.doubleExile && state.vote.ballotNo === 1) {
        enterSecondBallot(state, out, timing);
        return { state, events: out };
      }
      startNight(state, out, state.round + 1, timing);
      return { state, events: out };
    case 'night_intro':
    case 'mafia_meet':
    case 'mafia_shot':
    case 'don_check':
    case 'sheriff_check':
    case 'doctor_heal':
    case 'night_resolve':
      advanceNight(state, out, timing);
      return { state, events: out };
    default:
      return reject(state, 'E_STATE_INVALID', `Переход недоступен в фазе ${state.phase}`);
  }
}

function handleMafiaShot(
  state: GameState,
  command: Extract<Command, { type: 'mafia_shot' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'mafia_shot') {
    return wrongPhase(original, state, 'mafia_shot');
  }
  const actor = playerById(state, command.actorId);
  if (!actor || !actor.alive || !isMafiaRole(actor.role)) {
    return reject(original, 'E_FORBIDDEN', 'Жертву выбирает только живая мафия');
  }
  if (state.night.mafiaVotes.some((vote) => vote.actorId === actor.id)) {
    return reject(original, 'E_ALREADY_ACTED', 'Выстрел уже отправлен');
  }
  let targetId: string | null = null;
  if (command.targetSeat !== null) {
    const target = playerBySeat(state, command.targetSeat);
    if (!target || !target.alive) {
      return reject(original, 'E_TARGET_INVALID', 'Цель должна быть живым игроком');
    }
    targetId = target.id;
  }
  state.night.mafiaVotes.push({ actorId: actor.id, targetId });
  return { state, events: [] };
}

function handleDonCheck(
  state: GameState,
  command: Extract<Command, { type: 'don_check' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'don_check') {
    return wrongPhase(original, state, 'don_check');
  }
  const actor = playerById(state, command.actorId);
  if (!actor || !actor.alive || actor.role !== 'don') {
    return reject(original, 'E_FORBIDDEN', 'Проверку выполняет только живой дон');
  }
  if (state.night.donCheck) {
    return reject(original, 'E_ALREADY_ACTED', 'Проверка дона уже выполнена');
  }
  const target = checkTarget(state, actor.id, command.targetSeat);
  if (!target) {
    return reject(original, 'E_TARGET_INVALID', 'Нельзя проверить себя или выбывшего');
  }
  const answer = target.role === 'sheriff' ? 'sheriff' : 'not_sheriff';
  state.night.donCheck = { targetId: target.id, targetSeat: target.seat, answer };
  const out: DomainEvent[] = [];
  emitEvent(state, out, checkResult(actor.id, target.seat, answer));
  emitEvent(state, out, hostEvent('don_check', { actorSeat: actor.seat, targetSeat: target.seat, answer }));
  return { state, events: out };
}

function handleSheriffCheck(
  state: GameState,
  command: Extract<Command, { type: 'sheriff_check' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'sheriff_check') {
    return wrongPhase(original, state, 'sheriff_check');
  }
  const actor = playerById(state, command.actorId);
  if (!actor || !actor.alive || actor.role !== 'sheriff') {
    return reject(original, 'E_FORBIDDEN', 'Проверку выполняет только живой шериф');
  }
  if (state.night.sheriffCheck) {
    return reject(original, 'E_ALREADY_ACTED', 'Проверка шерифа уже выполнена');
  }
  const target = checkTarget(state, actor.id, command.targetSeat);
  if (!target) {
    return reject(original, 'E_TARGET_INVALID', 'Нельзя проверить себя или выбывшего');
  }
  const answer = isMafiaRole(target.role) ? 'mafia' : 'civilian';
  state.night.sheriffCheck = { targetId: target.id, targetSeat: target.seat, answer };
  const out: DomainEvent[] = [];
  emitEvent(state, out, checkResult(actor.id, target.seat, answer));
  emitEvent(state, out, hostEvent('sheriff_check', { actorSeat: actor.seat, targetSeat: target.seat, answer }));
  return { state, events: out };
}

function handleDoctorHeal(
  state: GameState,
  command: Extract<Command, { type: 'doctor_heal' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'doctor_heal') {
    return wrongPhase(original, state, 'doctor_heal');
  }
  const actor = playerById(state, command.actorId);
  if (!actor || !actor.alive || actor.role !== 'doctor') {
    return reject(original, 'E_FORBIDDEN', 'Лечит только живой доктор');
  }
  if (state.night.doctorActed) {
    return reject(original, 'E_ALREADY_ACTED', 'Ход доктора уже отправлен');
  }
  if (command.targetSeat === null) {
    state.night.doctorActed = true;
    state.night.doctorHealTargetId = null;
    return { state, events: [] };
  }
  const target = playerBySeat(state, command.targetSeat);
  if (!target || !target.alive) {
    return reject(original, 'E_TARGET_INVALID', 'Цель должна быть живым игроком');
  }
  const repeated =
    state.doctorLastTargetId !== null &&
    state.doctorLastTargetId === target.id &&
    state.doctorLastRound === state.round - 1;
  if (repeated) {
    const out: DomainEvent[] = [];
    emitEvent(
      state,
      out,
      hostEvent('doctor_repeat_blocked', {
        doctorSeat: actor.seat,
        targetSeat: target.seat,
        previousRound: state.doctorLastRound,
      }),
    );
    return {
      state,
      events: out,
      error: {
        code: 'E_TARGET_INVALID',
        message: 'Этого игрока доктор лечил в предыдущую ночь',
      },
    };
  }
  state.night.doctorActed = true;
  state.night.doctorHealTargetId = target.id;
  const out: DomainEvent[] = [];
  emitEvent(state, out, hostEvent('doctor_heal', { doctorSeat: actor.seat, targetSeat: target.seat }));
  return { state, events: out };
}

function handleCastVote(
  state: GameState,
  command: Extract<Command, { type: 'cast_vote' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'vote' || !state.vote) {
    return wrongPhase(original, state, 'vote');
  }
  if (state.settings.votingMode !== 'app') {
    return reject(original, 'E_MODE_INVALID', 'Голосование с телефонов выключено');
  }
  if (state.vote.closed) {
    return reject(original, 'E_VOTE_CLOSED', 'Голосование закрыто');
  }
  const vote = state.vote;
  const voter = playerById(state, command.actorId);
  if (!voter || !voter.alive) {
    return reject(original, 'E_FORBIDDEN', 'Голосуют только живые игроки');
  }
  if (!canVote(state, voter.id, vote.candidates)) {
    return reject(original, 'E_FORBIDDEN', 'Голосуют только живые игроки');
  }
  if (vote.votes.some((item) => item.voterId === voter.id)) {
    return reject(original, 'E_ALREADY_VOTED', 'Голос уже учтён');
  }
  const abstain = command.abstain === true || command.targetSeat === null;
  let targetId: string | null = null;
  if (!abstain) {
    const target = playerBySeat(state, command.targetSeat!);
    if (!target || !isVoteTargetAllowed(state, voter.id, target.id, vote.candidates)) {
      return reject(original, 'E_TARGET_INVALID', 'Цель голоса недоступна');
    }
    targetId = target.id;
  }
  vote.votes.push({ voterId: voter.id, targetId, abstain });
  const out: DomainEvent[] = [];
  emitEvent(
    state,
    out,
    playerEvent(voter.id, 'vote_accepted', {
      roundNo: vote.roundNo,
      abstain,
      targetSeat: targetId ? seatOf(state, targetId) : null,
    }),
  );
  return { state, events: out };
}

function handleHostVoteResult(
  state: GameState,
  command: Extract<Command, { type: 'host_vote_result' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'vote' || !state.vote) {
    return wrongPhase(original, state, 'vote');
  }
  if (state.settings.votingMode !== 'host') {
    return reject(original, 'E_MODE_INVALID', 'Ввод голосов доступен только в режиме ведущего');
  }
  if (state.vote.closed) {
    return reject(original, 'E_VOTE_CLOSED', 'Голосование закрыто');
  }
  const vote = state.vote;
  const seen = new Set<number>();
  const votes: Vote[] = [];
  for (const item of command.votes) {
    const voter = playerBySeat(state, item.voterSeat);
    if (!voter || !voter.alive) {
      return reject(original, 'E_FORBIDDEN', `Место ${item.voterSeat} не может голосовать`);
    }
    if (!canVote(state, voter.id, vote.candidates)) {
      return reject(original, 'E_FORBIDDEN', 'Голосуют только живые игроки');
    }
    if (seen.has(item.voterSeat)) {
      return reject(original, 'E_ALREADY_VOTED', `Место ${item.voterSeat} указано дважды`);
    }
    seen.add(item.voterSeat);
    let targetId: string | null = null;
    if (item.targetSeat !== null) {
      const target = playerBySeat(state, item.targetSeat);
      if (!target || !isVoteTargetAllowed(state, voter.id, target.id, vote.candidates)) {
        return reject(original, 'E_TARGET_INVALID', `Цель места ${item.targetSeat} недоступна`);
      }
      targetId = target.id;
    }
    votes.push({ voterId: voter.id, targetId, abstain: targetId === null });
  }
  vote.votes = votes;
  const out: DomainEvent[] = [];
  finalizeVote(state, out, { now: command.now });
  return { state, events: out };
}

function handleCloseVote(
  state: GameState,
  command: Extract<Command, { type: 'close_vote' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'vote' || !state.vote) {
    return wrongPhase(original, state, 'vote');
  }
  if (state.settings.votingMode !== 'app') {
    return reject(original, 'E_MODE_INVALID', 'Ручное закрытие доступно только в режиме телефонов');
  }
  if (state.vote.closed) {
    return reject(original, 'E_VOTE_CLOSED', 'Голосование закрыто');
  }
  const out: DomainEvent[] = [];
  emitEvent(state, out, hostEvent('vote_closed_by_host', { roundNo: state.vote.roundNo }));
  finalizeVote(state, out, { now: command.now });
  return { state, events: out };
}

function handlePhaseTimeout(
  state: GameState,
  command: Extract<Command, { type: 'phase_timeout' }>,
  original: GameState,
): CommandResult {
  if (state.deadlineAt === null || command.now < state.deadlineAt) {
    return reject(original, 'E_STATE_INVALID', 'Дедлайн подфазы ещё не наступил');
  }
  const out: DomainEvent[] = [];
  emitEvent(
    state,
    out,
    hostEvent('phase_timeout', { phase: state.phase, phaseId: state.phaseId, deadlineAt: state.deadlineAt }),
  );
  if (state.phase === 'vote') {
    if (!state.vote || state.settings.votingMode !== 'app') {
      return reject(original, 'E_STATE_INVALID', 'В режиме ведущего таймаута голосования нет');
    }
    emitEvent(state, out, hostEvent('vote_timeout', { roundNo: state.vote.roundNo }));
    finalizeVote(state, out, { now: command.now });
    return { state, events: out };
  }
  if (!isNightPhase(state.phase)) {
    return reject(original, 'E_STATE_INVALID', 'Таймаут доступен только в подфазе ночи или голосования');
  }
  advanceNight(state, out, { now: command.now });
  return { state, events: out };
}

function handleSkip(
  state: GameState,
  command: Extract<Command, { type: 'skip' }>,
  original: GameState,
): CommandResult {
  if (!isNightPhase(state.phase)) {
    return reject(original, 'E_STATE_INVALID', 'Пропустить можно только ночную подфазу');
  }
  const out: DomainEvent[] = [];
  emitEvent(state, out, hostEvent('host_skip', { phase: state.phase, phaseId: state.phaseId }));
  advanceNight(state, out, { now: command.now });
  return { state, events: out };
}

function handleDayTimerStart(
  state: GameState,
  command: Extract<Command, { type: 'day_timer_start' }>,
  original: GameState,
): CommandResult {
  if (state.phase !== 'day') {
    return reject(original, 'E_STATE_INVALID', 'Таймер речи доступен только в фазе дня');
  }
  if (state.settings.dayTimerSec <= 0) {
    return reject(original, 'E_SETTINGS_INVALID', 'Таймер речи выключен в настройках комнаты');
  }
  const alive = state.players
    .filter((player) => player.alive)
    .sort((a, b) => a.seat - b.seat);
  if (alive.length === 0) {
    return reject(original, 'E_STATE_INVALID', 'Нет живых игроков');
  }

  let speaker: GamePlayer | undefined;
  if (command.playerId !== null) {
    const selected = playerById(state, command.playerId);
    if (!selected || !selected.alive) {
      return reject(original, 'E_TARGET_INVALID', 'Говорящий должен быть живым игроком');
    }
    speaker = selected;
  } else if (state.dayTimer?.paused) {
    // Д-Т5: после паузы повторный запуск продолжает того же говорящего.
    speaker = alive.find((player) => player.id === state.dayTimer?.speakerId);
  }
  if (!speaker) {
    // Д-Т2: следующий за предыдущим говорящим по возрастанию мест, по кругу.
    const baseId = state.dayTimer?.speakerId ?? state.dayLastSpeakerId;
    const baseIndex = baseId ? alive.findIndex((player) => player.id === baseId) : -1;
    speaker = alive[(baseIndex + 1) % alive.length]!;
  }

  const out: DomainEvent[] = [];
  const endsAt = command.now + state.settings.dayTimerSec * 1000;
  const timer: DayTimer = { speakerId: speaker.id, endsAt, paused: false, expired: false };
  state.dayTimer = timer;
  state.dayLastSpeakerId = speaker.id;
  emitEvent(
    state,
    out,
    hostEvent('day_timer_started', {
      speakerSeat: speaker.seat,
      endsAt,
      durationSec: state.settings.dayTimerSec,
    }),
  );
  return { state, events: out };
}

function handleDayTimerStop(
  state: GameState,
  original: GameState,
): CommandResult {
  if (state.phase !== 'day' || !state.dayTimer) {
    return reject(original, 'E_STATE_INVALID', 'Таймер речи не запущен');
  }
  const out: DomainEvent[] = [];
  state.dayTimer = null;
  emitEvent(state, out, hostEvent('day_timer_stopped', {}));
  return { state, events: out };
}

function handleDayTimerExpire(
  state: GameState,
  command: Extract<Command, { type: 'day_timer_expire' }>,
  original: GameState,
): CommandResult {
  const timer = state.dayTimer;
  if (state.phase !== 'day' || !timer) {
    return reject(original, 'E_STATE_INVALID', 'Таймер речи не запущен');
  }
  if (timer.paused || timer.expired) {
    return reject(original, 'E_STATE_INVALID', 'Таймер речи уже остановлен');
  }
  if (command.now < timer.endsAt) {
    return reject(original, 'E_STATE_INVALID', 'Время речи ещё не истекло');
  }
  const out: DomainEvent[] = [];
  timer.expired = true;
  emitEvent(
    state,
    out,
    hostEvent('day_timer_expired', {
      speakerSeat: playerById(state, timer.speakerId)?.seat ?? null,
    }),
  );
  return { state, events: out };
}

/**
 * Чистая функция: вход не мутируется, возвращается новое состояние и новые события.
 * При ошибке игровые поля не меняются; журнал может получить служебное событие
 * (`doctor_repeat_blocked` по К-12).
 */
export function applyCommand(state: GameState, command: Command): CommandResult {
  if (state.phase === 'finished') {
    return reject(state, 'E_STATE_INVALID', 'Партия уже завершена');
  }
  if (state.paused && command.type !== 'pause' && command.type !== 'finish' && command.type !== 'abort') {
    return reject(state, 'E_STATE_INVALID', 'Партия на паузе');
  }

  const next = cloneState(state);
  const out: DomainEvent[] = [];

  switch (command.type) {
    case 'next':
      return handleNext(next, out, command);
    case 'mafia_shot':
      return handleMafiaShot(next, command, state);
    case 'don_check':
      return handleDonCheck(next, command, state);
    case 'sheriff_check':
      return handleSheriffCheck(next, command, state);
    case 'doctor_heal':
      return handleDoctorHeal(next, command, state);
    case 'cast_vote':
      return handleCastVote(next, command, state);
    case 'host_vote_result':
      return handleHostVoteResult(next, command, state);
    case 'close_vote':
      return handleCloseVote(next, command, state);
    case 'phase_timeout':
      return handlePhaseTimeout(next, command, state);
    case 'skip':
      return handleSkip(next, command, state);
    case 'day_timer_start':
      return handleDayTimerStart(next, command, state);
    case 'day_timer_stop':
      return handleDayTimerStop(next, state);
    case 'day_timer_expire':
      return handleDayTimerExpire(next, command, state);
    case 'pause': {
      next.paused = command.paused;
      if (command.paused && next.dayTimer && !next.dayTimer.expired) {
        next.dayTimer.paused = true;
      }
      emitEvent(next, out, publicEvent(command.paused ? 'host_pause' : 'host_resume', {}));
      return { state: next, events: out };
    }
    case 'finish': {
      const winner = command.winner ?? determineWinner(next);
      if (!winner) {
        return reject(state, 'E_STATE_INVALID', 'Победа ещё не определена');
      }
      finishGame(next, out, winner);
      return { state: next, events: out };
    }
    case 'abort': {
      next.winner = 'aborted';
      next.phase = 'finished';
      next.phaseId = phaseIdFor(next.gameId, next.round, 'finished');
      next.deadlineAt = null;
      next.dayTimer = null;
      emitEvent(next, out, publicEvent('game_aborted', { reason: 'host_aborted' }));
      return { state: next, events: out };
    }
    default:
      return reject(state, 'E_STATE_INVALID', 'Неизвестная команда');
  }
}
