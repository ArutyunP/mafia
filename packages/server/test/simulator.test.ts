import { describe, expect, it } from 'vitest';
import { createGame, defaultComposition, type DomainEvent, type GameState } from '@mafia/core';
import { projectBotKnowledge, suspicionScores } from '../src/game/bot-service.js';
import {
  DEFAULT_HOST_DELAY_MS,
  GameSimulator,
  VirtualClock,
  runSimulation,
  summarize,
  type SimulationGameResult,
} from '../src/game/simulator.js';

/** Партия на N ботов для проверки проекции знаний. */
function shortGame(n: number, seed = 7): GameState {
  const players = Array.from({ length: n }, (_, index) => ({
    id: `p${index + 1}`,
    nick: `Бот ${index + 1}`,
    isBot: true,
    botProfile: 'analyst' as const,
  }));
  return createGame({
    players,
    settings: { votingMode: 'app' },
    composition: defaultComposition(n),
    seed,
    gameId: `sim-proj-${seed}`,
  });
}

describe('VirtualClock: виртуальные часы симулятора', () => {
  it('таймеры срабатывают по времени, при равенстве — в порядке постановки', () => {
    const clock = new VirtualClock(1_000);
    const fired: string[] = [];
    clock.setTimer(() => fired.push('b'), 50);
    clock.setTimer(() => fired.push('a'), 10);
    clock.setTimer(() => fired.push('c'), 50);
    expect(clock.pendingCount()).toBe(3);

    expect(clock.runNext()).toBe(true);
    expect(fired).toEqual(['a']);
    expect(clock.now()).toBe(1_010);

    expect(clock.runNext()).toBe(true);
    expect(clock.runNext()).toBe(true);
    expect(fired).toEqual(['a', 'b', 'c']);
    expect(clock.now()).toBe(1_050);
    expect(clock.runNext()).toBe(false);
  });

  it('отменённый таймер не срабатывает и не выполняется повторно', () => {
    const clock = new VirtualClock();
    const fired: string[] = [];
    const cancelled = clock.setTimer(() => fired.push('нет'), 20);
    clock.setTimer(() => fired.push('да'), 30);
    clock.clearTimer(cancelled);
    expect(clock.pendingCount()).toBe(1);

    expect(clock.runNext()).toBe(true);
    expect(fired).toEqual(['да']);
    expect(clock.runNext()).toBe(false);
  });

  it('dropPending снимает очередь, но не откатывает время', () => {
    const clock = new VirtualClock(5_000);
    clock.setTimer(() => {}, 100);
    expect(clock.runNext()).toBe(true);
    clock.setTimer(() => {}, 100);
    clock.dropPending();
    expect(clock.pendingCount()).toBe(0);
    expect(clock.runNext()).toBe(false);
    expect(clock.now()).toBe(5_100);
  });
});

describe('Симулятор партий «бот против бота» (v0.18)', () => {
  it('одна партия: победитель, круги, журнал и проекция знаний заполнены', () => {
    const simulator = new GameSimulator();
    try {
      const result = simulator.simulateGame({ players: 8, seed: 7 });
      expect(result.hung).toBe(false);
      expect(result.error).toBeNull();
      expect(['mafia', 'city']).toContain(result.winner);
      expect(result.rounds).toBeGreaterThanOrEqual(1);
      expect(result.durationMs).toBeGreaterThan(0);
      expect(result.ticks).toBeGreaterThan(0);
      expect(result.knowledge).not.toBeNull();
      expect(result.knowledge!.seats).toHaveLength(8);
      expect(result.knowledge!.size).toBe(2 + 8 * 5);
      expect(result.knowledge!.sourceEvents).toBeGreaterThan(10);
    } finally {
      simulator.close();
    }
  });

  it('повторный прогон на том же симуляторе даёт тот же итог (БД и таймеры очищаются)', () => {
    const simulator = new GameSimulator();
    try {
      const first = simulator.simulateGame({ players: 8, seed: 7 });
      const second = simulator.simulateGame({ players: 8, seed: 7 });
      expect(second).toEqual(first);
    } finally {
      simulator.close();
    }
  });

  it('одинаковое зерно даёт одинаковую серию, другое — другую', () => {
    const one = runSimulation({ games: 4, players: 8, seed: 42 });
    const two = runSimulation({ games: 4, players: 8, seed: 42 });
    expect(two).toEqual(one);
    expect(one.hangs).toBe(0);

    const other = runSimulation({ games: 4, players: 8, seed: 43 });
    expect(other.results).not.toEqual(one.results);
  });

  it(
    'серия 24 партии на 6–10 игроков без зависаний; метрики и прогресс сходятся',
    () => {
      const progress: Array<[number, number]> = [];
      const summary = runSimulation({
        games: 24,
        players: [6, 8, 9, 10],
        profiles: 'mixed',
        seed: 5,
        onProgress: (done, total) => progress.push([done, total]),
      });
      expect(summary.games).toBe(24);
      expect(summary.hangs).toBe(0);
      expect(summary.wins.mafia + summary.wins.city).toBe(24);
      expect(summary.mafiaWinRate + summary.cityWinRate).toBeCloseTo(1, 9);
      expect(summary.averageDurationMs).toBeGreaterThan(0);
      expect(summary.averageRounds).toBeGreaterThan(0);
      expect(summary.averageLogEvents).toBeGreaterThan(0);
      expect(summary.maxLogEvents).toBeGreaterThanOrEqual(summary.averageLogEvents);
      expect(summary.maxKnowledgeSize).toBeLessThanOrEqual(2 + 10 * 5);
      expect(summary.byPlayers.map((row) => row.players)).toEqual([6, 8, 9, 10]);
      const totalByPlayers = summary.byPlayers.reduce((sum, row) => sum + row.games, 0);
      expect(totalByPlayers).toBe(24);
      for (const row of summary.byPlayers) {
        expect(row.mafiaWins + row.cityWins).toBe(row.games);
        expect(row.mafiaWinRate).toBeCloseTo(row.mafiaWins / row.games, 9);
      }
      expect(progress).toHaveLength(24);
      expect(progress[0]).toEqual([1, 24]);
      expect(progress.at(-1)).toEqual([24, 24]);
    },
    60_000,
  );

  it('зависание фиксируется лимитом шагов, не роняя серию', () => {
    const summary = runSimulation({
      games: 3,
      players: 8,
      seed: 11,
      maxTicks: 5,
      profiles: 'analyst',
    });
    expect(summary.games).toBe(3);
    expect(summary.hangs).toBe(3);
    expect(summary.wins).toEqual({ mafia: 0, city: 0, aborted: 0 });
    expect(summary.mafiaWinRate).toBe(0);
    expect(summary.cityWinRate).toBe(0);
    for (const result of summary.results) {
      expect(result.hung).toBe(true);
      expect(result.ticks).toBe(5);
      expect(result.winner).toBeNull();
      expect(result.knowledge).not.toBeNull();
    }
  });

  it('summarize считает метрики и по пустой серии не делит на ноль', () => {
    const empty = summarize([]);
    expect(empty.games).toBe(0);
    expect(empty.mafiaWinRate).toBe(0);
    expect(empty.averageDurationMs).toBe(0);
    expect(empty.byPlayers).toEqual([]);

    const result: SimulationGameResult = {
      gameId: 'sim-1-0',
      players: 8,
      composition: defaultComposition(8),
      winner: 'mafia',
      rounds: 4,
      durationMs: 120_000,
      ticks: 50,
      hung: false,
      endPhase: 'finished',
      error: null,
      knowledge: {
        round: 4,
        phase: 'finished',
        sourceEvents: 200,
        size: 42,
        seats: [],
      },
    };
    const summary = summarize([result, { ...result, winner: 'city', rounds: 2, durationMs: 60_000, ticks: 30 }]);
    expect(summary.wins).toEqual({ mafia: 1, city: 1, aborted: 0 });
    expect(summary.mafiaWinRate).toBe(0.5);
    expect(summary.cityWinRate).toBe(0.5);
    expect(summary.averageRounds).toBe(3);
    expect(summary.averageDurationMs).toBe(90_000);
    expect(summary.averageLogEvents).toBe(200);
    expect(summary.maxLogEvents).toBe(200);
    expect(summary.maxKnowledgeSize).toBe(42);
    expect(summary.totalTicks).toBe(80);
  });

  it('параметры по умолчанию: реакция ведущего положительна, состав по формуле', () => {
    expect(DEFAULT_HOST_DELAY_MS).toBeGreaterThan(0);
    const summary = runSimulation({ games: 1, players: 9, seed: 3 });
    expect(summary.results[0]!.composition).toEqual(defaultComposition(9));
  });
});

describe('Компактная проекция знаний ботов (Б-54)', () => {
  it('размер проекции не растёт с длиной журнала, а показатели обновляются', () => {
    const original = shortGame(8, 7);
    const base = projectBotKnowledge(original);
    expect(base.size).toBe(2 + 8 * 5);
    expect(base.seats).toHaveLength(8);
    expect(base.sourceEvents).toBe(original.log.length);
    expect(base.seats.every((seat) => seat.alive)).toBe(true);

    const long: GameState = JSON.parse(JSON.stringify(original)) as GameState;
    const targetSeat = 3;
    for (let index = 0; index < 500; index += 1) {
      const event: DomainEvent = {
        seq: long.seq + 1,
        round: long.round,
        phase: long.phase,
        type: 'player_speech',
        visibility: 'all',
        payload: {
          seat: 1,
          kind: 'accuse_suspicious',
          targetSeat,
        },
      };
      long.seq += 1;
      long.log.push(event);
    }
    const projected = projectBotKnowledge(long);
    expect(projected.sourceEvents).toBe(base.sourceEvents + 500);
    expect(projected.size).toBe(base.size);
    expect(projected.seats).toHaveLength(8);
    const target = projected.seats.find((seat) => seat.seat === targetSeat)!;
    expect(target.pressure).toBe(500);
    expect(typeof target.suspicion).toBe('number');

    const baseTarget = base.seats.find((seat) => seat.seat === targetSeat)!;
    expect(baseTarget.pressure).toBe(0);
  });

  it('публичные заявления и проверки шерифа попадают в проекцию', () => {
    const state = shortGame(8, 7);
    const sheriff = state.players.find((player) => player.role === 'sheriff')!;
    const mafia = state.players.find((player) => player.role === 'mafia')!;
    const clone: GameState = JSON.parse(JSON.stringify(state)) as GameState;
    const push = (kind: string, seat: number, payload: Record<string, unknown>): void => {
      clone.seq += 1;
      clone.log.push({
        seq: clone.seq,
        round: clone.round,
        phase: clone.phase,
        type: 'player_speech',
        visibility: 'all',
        payload: { seat, kind, ...payload },
      });
    };
    push('sheriff_found_mafia', sheriff.seat, { targetSeat: mafia.seat });

    const projection = projectBotKnowledge(clone);
    const sheriffView = projection.seats.find((seat) => seat.seat === sheriff.seat)!;
    const mafiaView = projection.seats.find((seat) => seat.seat === mafia.seat)!;
    expect(sheriffView.claimed).toBe('sheriff');
    expect(mafiaView.checkedAs).toBe('mafia');
    const baseline = projectBotKnowledge(state).seats.find((seat) => seat.seat === mafia.seat)!;
    expect(mafiaView.suspicion).toBeGreaterThan(baseline.suspicion);
  });

  it('матрица подозрений кэшируется на состоянии, возвращается копией и сбрасывается при правке', () => {
    const state = shortGame(8, 7);
    const first = suspicionScores(state);
    const second = suspicionScores(state);
    expect(second).toEqual(first);
    expect(second).not.toBe(first);
    second.set(1, 999);
    expect(suspicionScores(state).get(1)).not.toBe(999);

    // Правка состояния «на месте» (как в тестах ботов): seq и журнал растут — кэш сбрасывается.
    const mafia = state.players.find((player) => player.role === 'mafia')!;
    const sheriff = state.players.find((player) => player.role === 'sheriff')!;
    state.seq += 1;
    state.log.push({
      seq: state.seq,
      round: state.round,
      phase: state.phase,
      type: 'player_speech',
      visibility: 'all',
      payload: { seat: sheriff.seat, kind: 'sheriff_found_mafia', targetSeat: mafia.seat },
    } as DomainEvent);
    expect(suspicionScores(state).get(mafia.seat)!).toBeGreaterThan(first.get(mafia.seat)!);
  });
});
