import {
  applyCommand,
  createGame,
  isVisibleTo,
} from '../src/index';
import type {
  Command,
  Composition,
  DomainEventType,
  GamePlayer,
  GameState,
  Phase,
  Player,
  Role,
  Settings,
} from '../src/index';

export interface TestGameOptions {
  n?: number;
  settings?: Partial<Settings>;
  composition?: Composition;
  seed?: number;
}

export interface Timing {
  now?: number;
  deadlineAt?: number | null;
}

export function testPlayers(n: number): Player[] {
  return Array.from({ length: n }, (_, index) => ({
    id: `p${index + 1}`,
    nick: `Игрок ${index + 1}`,
  }));
}

export function newGame(options: TestGameOptions = {}): GameState {
  return createGame({
    players: testPlayers(options.n ?? 8),
    // Исторические сценарии ядра написаны под голосование ведущего; тесты app задают режим явно.
    settings: { votingMode: 'host', ...options.settings },
    // Старые сценарии голосования и ночи используют два места обычной мафии.
    composition: options.composition ?? (
      (options.n ?? 8) === 8
        ? { mafia: 2, don: 0, sheriff: 1, doctor: 1, civilian: 4 }
        : options.n === 9
          ? { mafia: 3, don: 1, sheriff: 1, doctor: 1, civilian: 4 }
          : undefined
    ),
    seed: options.seed ?? 7,
  });
}

export function applyRaw(state: GameState, command: Command) {
  return applyCommand(state, command);
}

export function applyOk(state: GameState, command: Command): GameState {
  const result = applyCommand(state, command);
  if (result.error) {
    throw new Error(`Команда ${command.type} отклонена: ${result.error.code} ${result.error.message}`);
  }
  return result.state;
}

export function next(state: GameState, timing: Timing = {}): GameState {
  return applyOk(state, { type: 'next', ...timing });
}

export function advanceTo(state: GameState, phase: Phase, timing: Timing = {}): GameState {
  let current = state;
  for (let step = 0; step < 60; step += 1) {
    if (current.phase === phase) {
      return current;
    }
    if (current.phase === 'finished') {
      throw new Error(`Партия завершилась раньше, чем наступила фаза ${phase}`);
    }
    current = next(current, timing);
  }
  throw new Error(`Не удалось дойти до фазы ${phase}, текущая ${current.phase}`);
}

/** Доводит ночь до разрешения; возвращает и состояние `night_resolve`, и завершённую партию. */
export function advanceNightCompletely(state: GameState, timing: Timing = {}): GameState {
  let current = state;
  for (let step = 0; step < 30; step += 1) {
    if (current.phase === 'night_resolve' || current.phase === 'finished') {
      return current;
    }
    current = next(current, timing);
  }
  throw new Error(`Не удалось разрешить ночь, текущая фаза ${current.phase}`);
}

export function playerAtSeat(state: GameState, seat: number): GamePlayer {
  const player = state.players.find((item) => item.seat === seat);
  if (!player) {
    throw new Error(`Нет игрока на месте ${seat}`);
  }
  return player;
}

export function seatOfId(state: GameState, id: string): number {
  const player = state.players.find((item) => item.id === id);
  if (!player) {
    throw new Error(`Нет игрока ${id}`);
  }
  return player.seat;
}

export function idsByRole(state: GameState, role: Role, aliveOnly = true): string[] {
  return state.players
    .filter((player) => player.role === role && (!aliveOnly || player.alive))
    .map((player) => player.id);
}

export function idByRole(state: GameState, role: Role): string {
  const ids = idsByRole(state, role);
  if (ids.length === 0) {
    throw new Error(`В партии нет живой роли ${role}`);
  }
  return ids[0]!;
}

export function aliveSeats(state: GameState): number[] {
  return state.players.filter((player) => player.alive).map((player) => player.seat);
}

export function aliveIds(state: GameState): string[] {
  return state.players.filter((player) => player.alive).map((player) => player.id);
}

export function eventsOfType(state: GameState, type: DomainEventType) {
  return state.log.filter((event) => event.type === type);
}

export function eventsFor(state: GameState, playerId: string) {
  return state.log.filter((event) => isVisibleTo(event, playerId));
}

/** Партия без ночных действий: ночь разрешается промахом, затем утро, день и голосование. */
export function startVotingGame(options: TestGameOptions & { votingMode?: 'host' | 'app' } = {}): GameState {
  const votingMode = options.votingMode ?? 'app';
  let state = newGame({ ...options, settings: { ...options.settings, votingMode } });
  state = advanceTo(state, 'night_resolve');
  state = next(state);
  state = next(state);
  state = next(state);
  return state;
}

/** Все воздерживаются: день закрывается без изгнания. */
export function closeDayWithoutElimination(state: GameState): GameState {
  let current = advanceTo(state, 'vote');
  if (current.settings.votingMode === 'app') {
    current = applyOk(current, { type: 'close_vote' });
  } else {
    current = applyOk(current, {
      type: 'host_vote_result',
      votes: aliveSeats(current).map((voterSeat) => ({ voterSeat, targetSeat: null })),
    });
  }
  return current;
}

/** Из состояния после ночи доводит партию до следующей ночи (раунд + 1). */
export function nextNight(state: GameState): GameState {
  let current = state;
  if (!(current.phase === 'vote' && current.vote?.closed)) {
    current = closeDayWithoutElimination(current);
  }
  return next(current);
}

/** Ночь №1: дойти до подфазы, не выполняя действий, и вернуть состояние. */
export function reachNightPhase(round: number, phase: Phase, options: TestGameOptions = {}): GameState {
  let state = newGame(options);
  if (round > 1) {
    for (let index = 1; index < round; index += 1) {
      state = advanceTo(state, 'night_resolve');
      state = nextNight(state);
    }
  }
  return advanceTo(state, phase);
}
