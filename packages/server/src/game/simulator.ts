import {
  BOT_PROFILES,
  DEFAULT_SETTINGS,
  createGame,
  defaultComposition,
  type BotProfile,
  type Composition,
  type GameState,
  type Phase,
  type Winner,
} from '@mafia/core';
import { DEFAULT_GAME_TIMING, type GameTimingSettings } from '../config.js';
import { ActionRepository } from '../db/action-repo.js';
import { closeDatabase, openDatabase, type SqliteDatabase } from '../db/connection.js';
import { GameRepository } from '../db/game-repo.js';
import { PhaseRepository } from '../db/phase-repo.js';
import { VoteRepository } from '../db/vote-repo.js';
import type { BotKnowledgeProjection, BotServiceOptions } from './bot-service.js';
import { BotService, projectBotKnowledge } from './bot-service.js';
import { emptyMetrics, measureGame, type SimulationMetrics } from './simulation-metrics.js';
import { GameService } from './game-service.js';

type Timer = ReturnType<typeof setTimeout>;

/** Виртуальный таймер: тот же минимум, что нужен `setTimeout`/`clearTimeout` (Б-53). */
interface VirtualTimerHandle {
  unref(): void;
}

interface ScheduledTimer {
  at: number;
  order: number;
  cancelled: boolean;
  handle: VirtualTimerHandle;
  callback: () => void;
}

/**
 * Виртуальные часы симулятора (v0.18, Б-53): время идёт только при вызове
 * `runNext`, таймеры срабатывают строго по (at, order). Позволяет прогнать
 * партию за миллисекунды реального времени и получить детерминированный
 * результат при одинаковых параметрах.
 */
export class VirtualClock {
  private current: number;
  private order = 0;
  private readonly queue: ScheduledTimer[] = [];

  constructor(start = 1_700_000_000_000) {
    this.current = start;
  }

  readonly now = (): number => this.current;

  readonly setTimer = (callback: () => void, ms: number): Timer => {
    const handle: VirtualTimerHandle = { unref: () => {} };
    this.queue.push({
      at: this.current + Math.max(0, Math.floor(ms)),
      order: this.order,
      cancelled: false,
      handle,
      callback,
    });
    this.order += 1;
    return handle as unknown as Timer;
  };

  readonly clearTimer = (timer: Timer): void => {
    const entry = this.queue.find((item) => item.handle === (timer as unknown));
    if (entry) {
      entry.cancelled = true;
    }
  };

  /** Сколько активных (не отменённых) таймеров ждёт в очереди. */
  pendingCount(): number {
    let count = 0;
    for (const entry of this.queue) {
      if (!entry.cancelled) {
        count += 1;
      }
    }
    return count;
  }

  /** Сбрасывает очередь таймеров (после зависшей партии), время не откатывает. */
  dropPending(): void {
    this.queue.length = 0;
  }

  /** Выполняет ближайший активный таймер. `false` — очередь пуста. */
  runNext(): boolean {
    // Отменённые записи убираем до выбора ближайшего таймера.
    for (let index = this.queue.length - 1; index >= 0; index -= 1) {
      if (this.queue[index]!.cancelled) {
        this.queue.splice(index, 1);
      }
    }
    let bestIndex = -1;
    for (let index = 0; index < this.queue.length; index += 1) {
      const entry = this.queue[index]!;
      if (bestIndex < 0) {
        bestIndex = index;
        continue;
      }
      const best = this.queue[bestIndex]!;
      if (entry.at < best.at || (entry.at === best.at && entry.order < best.order)) {
        bestIndex = index;
      }
    }
    if (bestIndex < 0) {
      return false;
    }
    const [entry] = this.queue.splice(bestIndex, 1);
    this.current = Math.max(this.current, entry!.at);
    entry!.callback();
    return true;
  }
}

/** Что можно переопределить в движке симулятора (Б-50). */
export interface SimulatorEngineOptions {
  /** Стартовое виртуальное время, мс. */
  startTime?: number;
  /** Тайминги фаз; по умолчанию `DEFAULT_GAME_TIMING`. */
  timing?: Partial<GameTimingSettings>;
  /** Опции `BotService`; задержки реплик по умолчанию 2–5 с, как в бою. */
  botOptions?: BotServiceOptions;
}

export interface SimulateGameOptions {
  players: number;
  composition?: Composition;
  /** Профили ботов: один на всех, массив (по кругу) или `mixed` (новичок/аналитик/агрессор по кругу). */
  profiles?: BotProfile | readonly BotProfile[] | 'mixed';
  /** Зерно партии; при одинаковом зерне и параметрах партия детерминирована (Б-52). */
  seed?: number;
  /** Индекс партии в серии — входит в `gameId` (соль `hash` ботов). */
  gameIndex?: number;
  /** Реакция ведущего на событие фазы, мс (по умолчанию 16 000). */
  hostDelayMs?: number;
  /** Предел числа сработавших таймеров на партию (защита от зависания). */
  maxTicks?: number;
  /** Предел виртуальной длительности партии, мс (защита от зависания). */
  maxVirtualMs?: number;
}

export interface SimulationGameResult {
  metrics?: SimulationMetrics;
  gameId: string;
  players: number;
  composition: Composition;
  winner: Winner | null;
  rounds: number;
  durationMs: number;
  ticks: number;
  hung: boolean;
  endPhase: Phase | 'unknown';
  error: string | null;
  /** Компактная проекция знаний ботов на конец партии (Б-54). */
  knowledge: BotKnowledgeProjection | null;
}

export interface SimulationOptions
  extends Omit<SimulateGameOptions, 'players' | 'gameIndex'>,
    SimulatorEngineOptions {
  games: number;
  /** Число игроков: одно значение или список (по кругу между партиями). */
  players?: number | readonly number[];
  /** Прогресс серии: сколько партий уже готово. */
  onProgress?: (done: number, total: number) => void;
}

export interface SimulationByPlayers {
  players: number;
  games: number;
  mafiaWins: number;
  cityWins: number;
  mafiaWinRate: number;
  averageRounds: number;
}

export interface SimulationSummary {
  metrics: SimulationMetrics;
  games: number;
  wins: { mafia: number; city: number; aborted: number };
  /** Доля побед мафии среди завершённых партий (0..1). */
  mafiaWinRate: number;
  cityWinRate: number;
  averageDurationMs: number;
  averageRounds: number;
  /** Средняя длина журнала завершённых партий (событий). */
  averageLogEvents: number;
  /** Максимальная длина журнала среди всех партий (событий). */
  maxLogEvents: number;
  /** Размер компактной проекции знаний: максимум полей на партию (Б-54). */
  maxKnowledgeSize: number;
  /** Партии, не завершившиеся за `maxTicks`/`maxVirtualMs`. */
  hangs: number;
  totalTicks: number;
  byPlayers: SimulationByPlayers[];
  results: SimulationGameResult[];
}

/** Реакция ведущего по умолчанию: чуть больше половины самой короткой ночной подфазы (25 с). */
export const DEFAULT_HOST_DELAY_MS = 16_000;
export const DEFAULT_MAX_TICKS = 5_000;
export const DEFAULT_MAX_VIRTUAL_MS = 6 * 60 * 60 * 1000;

function resolveProfiles(
  count: number,
  profiles: SimulateGameOptions['profiles'],
): BotProfile[] {
  const list: BotProfile[] = [];
  if (profiles === undefined || profiles === 'mixed') {
    for (let index = 0; index < count; index += 1) {
      list.push(BOT_PROFILES[index % BOT_PROFILES.length]!);
    }
    return list;
  }
  if (typeof profiles === 'string') {
    for (let index = 0; index < count; index += 1) {
      list.push(profiles);
    }
    return list;
  }
  for (let index = 0; index < count; index += 1) {
    list.push(profiles[index % profiles.length] ?? 'analyst');
  }
  return list;
}

/**
 * Симулятор партий «бот против бота» (v0.18, Б-50…Б-52): реальные
 * `GameService` и `BotService` на in-memory SQLite, но с виртуальными часами
 * и авто-ведущим. Один экземпляр переиспользует БД между партиями серии.
 */
export class GameSimulator {
  private readonly db: SqliteDatabase;
  private readonly clock: VirtualClock;
  private readonly gameRepo: GameRepository;
  private readonly gameService: GameService;
  private readonly botService: BotService;
  private readonly timing: GameTimingSettings;
  private closed = false;

  constructor(options: SimulatorEngineOptions = {}) {
    this.clock = new VirtualClock(options.startTime);
    this.timing = {
      ...DEFAULT_GAME_TIMING,
      ...options.timing,
      // Ведущий в симуляторе — авто-хост: ограничение «до середины подфазы» не нужно.
      nightRoleMinFraction: 0,
    };
    this.db = openDatabase(':memory:');
    const gameRepo = new GameRepository(this.db);
    const phaseRepo = new PhaseRepository(this.db);
    const actionRepo = new ActionRepository(this.db);
    const voteRepo = new VoteRepository(this.db);
    this.gameRepo = gameRepo;
    this.gameService = new GameService({
      gameRepo,
      phaseRepo,
      actionRepo,
      voteRepo,
      timing: this.timing,
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
    this.botService = new BotService(this.gameService, {
      ...options.botOptions,
      now: this.clock.now,
      setTimer: this.clock.setTimer,
      clearTimer: this.clock.clearTimer,
    });
    this.botService.attach();
  }

  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.botService.dispose();
    this.gameService.dispose();
    this.clock.dropPending();
    closeDatabase(this.db);
  }

  /** Прогоняет одну партию целиком и возвращает её итог. */
  simulateGame(options: SimulateGameOptions): SimulationGameResult {
    const playersCount = options.players;
    const composition = options.composition ?? defaultComposition(playersCount);
    const profiles = resolveProfiles(playersCount, options.profiles);
    const gameIndex = options.gameIndex ?? 0;
    const baseSeed = options.seed ?? 1;
    const seed = ((baseSeed + gameIndex * 7919) % 2_147_483_646) + 1;
    const gameId = `sim-${baseSeed}-${gameIndex}`;
    const hostDelayMs = options.hostDelayMs ?? DEFAULT_HOST_DELAY_MS;
    const maxTicks = options.maxTicks ?? DEFAULT_MAX_TICKS;
    const maxVirtualMs = options.maxVirtualMs ?? DEFAULT_MAX_VIRTUAL_MS;

    const roomId = `sim-room-${baseSeed}-${gameIndex}`;
    const code = `S${String(gameIndex % 100000).padStart(5, '0')}`;
    const now = this.clock.now();
    const settings = { ...DEFAULT_SETTINGS, votingMode: 'app' as const };
    const insertRoom = this.db.prepare(
      `INSERT INTO room (id, code, host_token_hash, status, settings, created_at, closed_at)
       VALUES (?, ?, ?, 'open', ?, ?, NULL)`,
    );
    insertRoom.run(roomId, code, `sim-${roomId}`, JSON.stringify(settings), now);
    const insertPlayer = this.db.prepare(
      `INSERT INTO player (id, room_id, nick, seat, token_hash, is_host, is_bot, bot_profile, joined_at, left_at)
       VALUES (?, ?, ?, ?, ?, 0, 1, ?, ?, NULL)`,
    );
    const players = Array.from({ length: playersCount }, (_, index) => {
      const seat = index + 1;
      const id = `sim-${gameIndex}-p${seat}`;
      const nick = `Бот ${seat}`;
      const botProfile = profiles[index] ?? 'analyst';
      insertPlayer.run(id, roomId, nick, seat, `sim-token-${gameIndex}-${seat}`, botProfile, now);
      return { id, nick, isBot: true, botProfile };
    });

    const state: GameState = createGame({
      players,
      settings,
      composition,
      seed,
      gameId,
      now,
    });
    this.gameRepo.createFromState(roomId, state, now);
    this.gameService.start(roomId, code, state);

    const startNow = this.clock.now();
    let finished = false;
    let lastPhase: Phase | 'unknown' = state.phase;
    let lastRound = 0;
    let hostTimer: Timer | null = null;
    let hostError: string | null = null;
    let hostRetries = 0;
    let ticks = 0;

    const clearHostTimer = (): void => {
      if (hostTimer !== null) {
        this.clock.clearTimer(hostTimer);
        hostTimer = null;
      }
    };

    const hostStep = (): void => {
      hostTimer = null;
      if (finished || hostError !== null) {
        return;
      }
      const info = this.gameService.currentPhase(roomId);
      if (!info || info.phase === 'finished') {
        return;
      }
      try {
        if (info.phase === 'vote') {
          const vote = this.gameService.voteStateFor(roomId, true);
          if (vote && !vote.closed) {
            this.gameService.closeVote(roomId, code, vote.roundNo);
          } else {
            this.gameService.next(roomId, code);
          }
        } else {
          this.gameService.next(roomId, code);
        }
        hostRetries = 0;
        // Голосование могло закрыться без смены фазы (итог ждёт «Дальше»).
        const after = this.gameService.currentPhase(roomId);
        if (after && after.phase !== 'finished' && hostTimer === null) {
          scheduleHost();
        }
      } catch (error) {
        hostRetries += 1;
        if (hostRetries <= 5) {
          hostTimer = this.clock.setTimer(hostStep, 1_000);
        } else {
          hostError = error instanceof Error ? error.message : String(error);
        }
      }
    };

    const scheduleHost = (): void => {
      clearHostTimer();
      hostTimer = this.clock.setTimer(hostStep, hostDelayMs);
    };

    const off = this.gameService.onPhase((event) => {
      if (event.roomId !== roomId) {
        return;
      }
      lastPhase = event.payload.phase;
      lastRound = event.payload.roundNo;
      if (event.payload.phase === 'finished') {
        finished = true;
        clearHostTimer();
        return;
      }
      scheduleHost();
    });

    // Первая фаза (dealing) уже наступила до подписки — планируем ход ведущего.
    scheduleHost();

    let final: ReturnType<GameService['finalPayloadFor']> = null;
    let knowledge: BotKnowledgeProjection | null = null;
    let metrics: SimulationMetrics | undefined;
    try {
      try {
        while (
          !finished &&
          hostError === null &&
          ticks < maxTicks &&
          this.clock.now() - startNow <= maxVirtualMs
        ) {
          if (!this.clock.runNext()) {
            break;
          }
          ticks += 1;
        }
      } catch (error) {
        hostError = hostError ?? (error instanceof Error ? error.message : String(error));
      }
      final = finished ? this.gameService.finalPayloadFor(roomId) : null;
      const row = this.gameRepo.findById(gameId);
      if (row) {
        const finalState = this.gameRepo.restoreState(row);
        knowledge = projectBotKnowledge(finalState);
        const seats = new Map(this.gameRepo.playersOf(gameId).map((player) => [player.id, player.seat]));
        const ballots = new VoteRepository(this.db).listByGame(gameId).flatMap((vote) => {
          const voterSeat = vote.voter_id === null ? undefined : seats.get(vote.voter_id);
          if (voterSeat === undefined || vote.abstain) return [];
          return [{ voterSeat, targetSeat: vote.target_id === null ? null : seats.get(vote.target_id) ?? null }];
        });
        metrics = measureGame(finalState, ballots);
      }
    } finally {
      off();
      clearHostTimer();
      // Недоигранная партия: снимаем её таймеры, чтобы не мешали следующим.
      this.clock.dropPending();
      this.botService.resetRoom(roomId);
      this.gameService.release(roomId, gameId);
      // БД в памяти переиспользуется: комната партии удаляется каскадом
      // (игра, журнал, фазы, голоса, действия), чтобы серия не копила данные.
      this.db.prepare('DELETE FROM room WHERE id = ?').run(roomId);
    }
    const winner = final?.winner ?? null;
    return {
      gameId,
      players: playersCount,
      composition,
      winner,
      rounds: lastRound,
      durationMs: this.clock.now() - startNow,
      ticks,
      hung: !finished,
      endPhase: lastPhase,
      error: hostError,
      knowledge,
      metrics,
    };
  }
}

/** Прогоняет серию партий и считает сводные метрики (Б-51). */
export function runSimulation(options: SimulationOptions): SimulationSummary {
  const simulator = new GameSimulator({
    startTime: options.startTime,
    timing: options.timing,
    botOptions: options.botOptions,
  });
  try {
    const results: SimulationGameResult[] = [];
    const playerCounts =
      options.players === undefined
        ? [8]
        : typeof options.players === 'number'
          ? [options.players]
          : [...options.players];
    for (let index = 0; index < options.games; index += 1) {
      const count = playerCounts[index % playerCounts.length]!;
      results.push(
        simulator.simulateGame({
          players: count,
          composition: options.composition,
          profiles: options.profiles,
          seed: options.seed,
          gameIndex: index,
          hostDelayMs: options.hostDelayMs,
          maxTicks: options.maxTicks,
          maxVirtualMs: options.maxVirtualMs,
        }),
      );
      options.onProgress?.(index + 1, options.games);
    }
    return summarize(results);
  } finally {
    simulator.close();
  }
}

/** Сводит итоги партий в метрики (Б-51). */
export function summarize(results: readonly SimulationGameResult[]): SimulationSummary {
  const metrics = emptyMetrics();
  const wins = { mafia: 0, city: 0, aborted: 0 };
  let completed = 0;
  let totalDuration = 0;
  let totalRounds = 0;
  let hangs = 0;
  let totalTicks = 0;
  let totalLogEvents = 0;
  let maxLogEvents = 0;
  let maxKnowledgeSize = 0;
  const byPlayers = new Map<
    number,
    { games: number; mafiaWins: number; cityWins: number; rounds: number }
  >();
  for (const result of results) {
    if (result.metrics) {
      for (const key of Object.keys(metrics) as (keyof SimulationMetrics)[]) {
        metrics[key] += result.metrics[key];
      }
    }
    totalTicks += result.ticks;
    const sourceEvents = result.knowledge?.sourceEvents ?? 0;
    totalLogEvents += sourceEvents;
    if (sourceEvents > maxLogEvents) {
      maxLogEvents = sourceEvents;
    }
    if (result.knowledge && result.knowledge.size > maxKnowledgeSize) {
      maxKnowledgeSize = result.knowledge.size;
    }
    if (result.winner === 'mafia') {
      wins.mafia += 1;
    } else if (result.winner === 'city') {
      wins.city += 1;
    } else if (result.winner === 'aborted') {
      wins.aborted += 1;
    }
    if (result.hung) {
      hangs += 1;
    }
    if (result.winner === 'mafia' || result.winner === 'city') {
      completed += 1;
      totalDuration += result.durationMs;
      totalRounds += result.rounds;
      const bucket = byPlayers.get(result.players) ?? {
        games: 0,
        mafiaWins: 0,
        cityWins: 0,
        rounds: 0,
      };
      bucket.games += 1;
      bucket.rounds += result.rounds;
      if (result.winner === 'mafia') {
        bucket.mafiaWins += 1;
      } else {
        bucket.cityWins += 1;
      }
      byPlayers.set(result.players, bucket);
    }
  }
  const totalGames = results.length;
  return {
    metrics,
    games: totalGames,
    wins,
    mafiaWinRate: completed > 0 ? wins.mafia / completed : 0,
    cityWinRate: completed > 0 ? wins.city / completed : 0,
    averageDurationMs: completed > 0 ? totalDuration / completed : 0,
    averageRounds: completed > 0 ? totalRounds / completed : 0,
    averageLogEvents: totalGames > 0 ? totalLogEvents / totalGames : 0,
    maxLogEvents,
    maxKnowledgeSize,
    hangs,
    totalTicks,
    byPlayers: [...byPlayers.entries()]
      .sort((left, right) => left[0] - right[0])
      .map(([players, bucket]) => ({
        players,
        games: bucket.games,
        mafiaWins: bucket.mafiaWins,
        cityWins: bucket.cityWins,
        mafiaWinRate: bucket.games > 0 ? bucket.mafiaWins / bucket.games : 0,
        averageRounds: bucket.games > 0 ? bucket.rounds / bucket.games : 0,
      })),
    results: [...results],
  };
}
