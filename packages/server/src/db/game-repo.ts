import type {
  BotProfile,
  Composition,
  DayTimer,
  Defense,
  DomainEvent,
  DomainEventType,
  GamePlayer,
  GameState,
  Nomination,
  Phase,
  Role,
  Settings,
  VoteResult,
  VoteSpeech,
  VoteState,
} from '@mafia/core';
import { ulid } from '../ids.js';
import type { SqliteDatabase } from './connection.js';

export interface GameRow {
  id: string;
  room_id: string;
  number: number;
  status: 'running' | 'finished' | 'aborted';
  composition: string;
  settings: string;
  doctor_last_target_id: string | null;
  doctor_last_round: number | null;
  winner: string | null;
  started_at: number;
  finished_at: number | null;
  duration_sec: number | null;
  /** Время подтверждения итогов ведущим (`host:new_game`); null — финал не закрыт. */
  final_ack_at: number | null;
}

export interface GamePlayerRow {
  id: string;
  game_id: string;
  player_id: string | null;
  nick_snapshot: string;
  seat: number;
  role: Role;
  is_bot: number;
  bot_profile: BotProfile;
  alive: number;
  eliminated_at_round: number | null;
  eliminated_cause: 'night' | 'vote' | null;
  win: number;
}

const PHASES: ReadonlySet<string> = new Set<Phase>([
  'lobby',
  'dealing',
  'greeting',
  'night',
  'morning',
  'day',
  'vote',
  'vote_speech',
  'last_word',
  'finished',
  'night_intro',
  'mafia_meet',
  'mafia_shot',
  'don_check',
  'sheriff_check',
  'doctor_heal',
  'night_resolve',
]);

export interface CurrentPhase {
  phase: Phase;
  roundNo: number;
  phaseId: string | null;
  deadlineAt: number | null;
}

interface EventRow {
  seq: number;
  type: string;
  payload: string;
  for_host_only: number;
  created_at: number;
}

function isPhase(value: unknown): value is Phase {
  return typeof value === 'string' && PHASES.has(value);
}

export class GameRepository {
  constructor(private readonly db: SqliteDatabase) {}

  nextNumber(roomId: string): number {
    const row = this.db
      .prepare('SELECT COALESCE(MAX(number), 0) + 1 AS number FROM game WHERE room_id = ?')
      .get(roomId) as { number: number };
    return row.number;
  }

  /** Сохраняет старт партии: строка `game`, места и роли, журнал событий. */
  createFromState(roomId: string, state: GameState, now: number): GameRow {
    const number = this.nextNumber(roomId);
    const insertGame = this.db.prepare(
      `INSERT INTO game (id, room_id, number, status, composition, settings,
         doctor_last_target_id, doctor_last_round, winner, started_at, finished_at, duration_sec)
       VALUES (?, ?, ?, 'running', ?, ?, NULL, NULL, NULL, ?, NULL, NULL)`,
    );
    const insertPlayer = this.db.prepare(
      `INSERT INTO game_player (id, game_id, player_id, nick_snapshot, seat, role,
         is_bot, bot_profile, alive, eliminated_at_round, eliminated_cause, win)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`,
    );
    const insertEvent = this.db.prepare(
      `INSERT INTO event (id, game_id, seq, type, payload, for_host_only, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );

    const transaction = this.db.transaction(() => {
      insertGame.run(
        state.gameId,
        roomId,
        number,
        JSON.stringify(state.composition),
        JSON.stringify(state.settings),
        state.startedAt,
      );
      for (const player of state.players) {
        insertPlayer.run(
          ulid(),
          state.gameId,
          player.id,
          player.nick,
          player.seat,
          player.role,
          player.isBot ? 1 : 0,
          player.botProfile ?? 'analyst',
          player.alive ? 1 : 0,
          player.eliminatedAtRound,
          player.eliminatedCause,
        );
      }
      for (const event of state.log) {
        insertEvent.run(
          ulid(),
          state.gameId,
          event.seq,
          event.type,
          JSON.stringify(event.payload),
          event.visibility === 'host' ? 1 : 0,
          now,
        );
      }
    });
    transaction();

    return {
      id: state.gameId,
      room_id: roomId,
      number,
      status: 'running',
      composition: JSON.stringify(state.composition),
      settings: JSON.stringify(state.settings),
      doctor_last_target_id: null,
      doctor_last_round: null,
      winner: null,
      started_at: state.startedAt,
      finished_at: null,
      duration_sec: null,
      final_ack_at: null,
    };
  }

  findRunning(roomId: string): GameRow | undefined {
    return this.db
      .prepare("SELECT * FROM game WHERE room_id = ? AND status = 'running' ORDER BY number DESC LIMIT 1")
      .get(roomId) as GameRow | undefined;
  }

  /**
   * Закрывает партию: статус, победитель, длительность (H-8, шаг 5), метки
   * победы в `game_player` и агрегат `nick_stat` (М-3, шаг 8). Всё одной
   * транзакцией: при сбое не остаётся партии без статистики.
   */
  finish(gameId: string, winner: 'city' | 'mafia' | 'aborted', now: number): void {
    const updateGame = this.db.prepare(
      `UPDATE game
          SET status = 'finished',
              winner = ?,
              finished_at = ?,
              duration_sec = MAX(0, CAST((? - started_at) / 1000 AS INTEGER))
        WHERE id = ? AND status = 'running'`,
    );
    const markWins = this.db.prepare(
      `UPDATE game_player
          SET win = CASE
            WHEN ? = 'mafia' AND role IN ('mafia', 'don') THEN 1
            WHEN ? = 'city' AND role NOT IN ('mafia', 'don') THEN 1
            ELSE 0
          END
        WHERE game_id = ?`,
    );
    const players = this.db.prepare(
      'SELECT nick_snapshot, role, win FROM game_player WHERE game_id = ? ORDER BY seat',
    );
    const upsertNick = this.db.prepare(
      `INSERT INTO nick_stat (nick_norm, games, wins, as_mafia, as_city, last_seen_at)
       VALUES (?, 1, ?, ?, ?, ?)
       ON CONFLICT (nick_norm) DO UPDATE SET
         games = games + 1,
         wins = wins + excluded.wins,
         as_mafia = as_mafia + excluded.as_mafia,
         as_city = as_city + excluded.as_city,
         last_seen_at = excluded.last_seen_at`,
    );

    const transaction = this.db.transaction(() => {
      const changed = updateGame.run(winner, now, now, gameId).changes;
      if (changed === 0) {
        // Партия уже закрыта: повторный вызов не должен удваивать статистику.
        return;
      }
      markWins.run(winner, winner, gameId);
      if (winner === 'aborted') {
        return;
      }
      const rows = players.all(gameId) as Array<{
        nick_snapshot: string;
        role: string;
        win: number;
      }>;
      for (const row of rows) {
        const nickNorm = row.nick_snapshot.trim().toLowerCase();
        if (nickNorm.length === 0) {
          continue;
        }
        const isMafia = row.role === 'mafia' || row.role === 'don';
        upsertNick.run(nickNorm, row.win, isMafia ? 1 : 0, isMafia ? 0 : 1, now);
      }
    });
    transaction();
  }

  /**
   * Последняя завершённая и ещё не подтверждённая партия комнаты — финальный
   * экран (H-8) показывается один раз, до `host:new_game` (шаг 9).
   */
  latestFinished(roomId: string): GameRow | undefined {
    return this.db
      .prepare(
        `SELECT * FROM game
          WHERE room_id = ? AND status = 'finished' AND final_ack_at IS NULL
          ORDER BY number DESC LIMIT 1`,
      )
      .get(roomId) as GameRow | undefined;
  }

  /**
   * Помечает итоги завершённой партии подтверждёнными: ведущий вернулся в
   * лобби, реконнект больше не открывает финальный экран. Возвращает партию
   * или undefined, если подтверждать нечего.
   */
  acknowledgeLatestFinished(roomId: string, now: number): GameRow | undefined {
    const row = this.latestFinished(roomId);
    if (!row) {
      return undefined;
    }
    this.db.prepare('UPDATE game SET final_ack_at = ? WHERE id = ?').run(now, row.id);
    return { ...row, final_ack_at: now };
  }

  /** Все идущие партии — для восстановления таймеров после рестарта процесса. */
  runningGames(): GameRow[] {
    return this.db
      .prepare("SELECT * FROM game WHERE status = 'running' ORDER BY started_at")
      .all() as GameRow[];
  }

  /** Последняя цель лечения доктора (§4.1.4, Р-8): переживает рестарт сервера. */
  updateDoctorLast(gameId: string, targetId: string | null, roundNo: number | null): void {
    this.db
      .prepare('UPDATE game SET doctor_last_target_id = ?, doctor_last_round = ? WHERE id = ?')
      .run(targetId, roundNo, gameId);
  }

  findById(gameId: string): GameRow | undefined {
    return this.db.prepare('SELECT * FROM game WHERE id = ?').get(gameId) as GameRow | undefined;
  }

  playersOf(gameId: string): GamePlayerRow[] {
    return this.db
      .prepare('SELECT * FROM game_player WHERE game_id = ? ORDER BY seat')
      .all(gameId) as GamePlayerRow[];
  }

  findGamePlayer(gameId: string, playerId: string): GamePlayerRow | undefined {
    return this.db
      .prepare('SELECT * FROM game_player WHERE game_id = ? AND player_id = ?')
      .get(gameId, playerId) as GamePlayerRow | undefined;
  }

  mafiaTeam(gameId: string): GamePlayerRow[] {
    return this.db
      .prepare("SELECT * FROM game_player WHERE game_id = ? AND role IN ('mafia', 'don') ORDER BY seat")
      .all(gameId) as GamePlayerRow[];
  }

  /** Текущая фаза партии — последнее сохранённое `phase_changed` (§4.3 М-6). */
  currentPhase(gameId: string): CurrentPhase {
    const row = this.db
      .prepare("SELECT payload FROM event WHERE game_id = ? AND type = 'phase_changed' ORDER BY seq DESC LIMIT 1")
      .get(gameId) as { payload: string } | undefined;
    if (!row) {
      return { phase: 'dealing', roundNo: 0, phaseId: null, deadlineAt: null };
    }
    try {
      const payload = JSON.parse(row.payload) as Record<string, unknown>;
      const phase = isPhase(payload.phase) ? payload.phase : 'dealing';
      const roundNo = typeof payload.roundNo === 'number' ? payload.roundNo : 0;
      const phaseId = typeof payload.phaseId === 'string' ? payload.phaseId : null;
      const deadlineAt = typeof payload.deadlineAt === 'number' ? payload.deadlineAt : null;
      return { phase, roundNo, phaseId, deadlineAt };
    } catch {
      return { phase: 'dealing', roundNo: 0, phaseId: null, deadlineAt: null };
    }
  }

  /** Все события партии по возрастанию `seq` — для восстановления и sync. */
  eventsOf(gameId: string): DomainEvent[] {
    const rows = this.db
      .prepare('SELECT seq, type, payload, for_host_only, created_at FROM event WHERE game_id = ? ORDER BY seq')
      .all(gameId) as EventRow[];
    const events = rows.map((row) => this.toDomainEvent(row));
    const seats = new Map(this.playersOf(gameId).map((player) => [player.seat, player.player_id ?? player.id]));
    for (let index = 0; index < events.length; index++) {
      const event = events[index]!;
      if (event.type === 'check_result') {
        const check = events[index + 1];
        const seat = check?.payload.actorSeat;
        const id = typeof seat === 'number' ? seats.get(seat) : undefined;
        event.visibility = id && (check?.type === 'sheriff_check' || check?.type === 'don_check')
          ? `player:${id}` : 'host';
      } else if (event.type === 'role_assigned' || event.type === 'teammates' || event.type === 'vote_accepted') {
        event.visibility = 'host';
      }
    }
    return events;
  }

  /** Дописывает события ядра в журнал; события игроков сохраняются без адресата. */
  appendEvents(gameId: string, events: readonly DomainEvent[], now: number): void {
    if (events.length === 0) {
      return;
    }
    const insert = this.db.prepare(
      `INSERT INTO event (id, game_id, seq, type, payload, for_host_only, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
    );
    const eliminate = this.db.prepare(
      `UPDATE game_player SET alive = 0, eliminated_at_round = ?, eliminated_cause = ?
       WHERE game_id = ? AND seat = ?`,
    );
    const transaction = this.db.transaction(() => {
      for (const event of events) {
        insert.run(
          ulid(),
          gameId,
          event.seq,
          event.type,
          JSON.stringify(event.payload),
          event.visibility === 'host' ? 1 : 0,
          now,
        );
        if (event.type === 'player_eliminated') {
          const seat = event.payload.seat;
          const cause = event.payload.cause;
          const roundNo = event.payload.roundNo;
          if (
            typeof seat === 'number' &&
            typeof roundNo === 'number' &&
            (cause === 'night' || cause === 'vote')
          ) {
            eliminate.run(roundNo, cause, gameId, seat);
          }
        }
      }
    });
    transaction();
  }

  /**
   * Восстанавливает состояние партии из БД для продолжения после рестарта.
   * Ночные действия поднимаются сервисом из `action`, голосование — из `vote`
   * и журнала `vote_result` (§4.3, М-6).
   */
  restoreState(row: GameRow): GameState {
    const current = this.currentPhase(row.id);
    const events = this.eventsOf(row.id);
    const players: GamePlayer[] = this.playersOf(row.id).map((item) => ({
      id: item.player_id ?? item.id,
      nick: item.nick_snapshot,
      seat: item.seat,
      role: item.role,
      isBot: item.is_bot === 1,
      ...(item.is_bot === 1
        ? { botProfile: item.bot_profile ?? 'analyst' }
        : {}),
      alive: item.alive === 1,
      eliminatedAtRound: item.eliminated_at_round,
      eliminatedCause: item.eliminated_cause,
    }));
    const winner =
      row.winner === 'city' || row.winner === 'mafia' || row.winner === 'aborted'
        ? row.winner
        : null;
    const dayState = this.restoreDayTimer(current.phase, events, players);
    return {
      gameId: row.id,
      phase: current.phase,
      phaseId: current.phaseId ?? `${row.id}:${current.roundNo}:${current.phase}`,
      round: current.roundNo,
      players,
      settings: this.settingsOf(row),
      composition: this.compositionOf(row),
      compositionWarnings: [],
      seq: events.at(-1)?.seq ?? 0,
      winner,
      paused: false,
      deadlineAt: current.deadlineAt,
      startedAt: row.started_at,
      night: {
        mafiaVotes: [],
        donCheck: null,
        sheriffCheck: null,
        doctorHealTargetId: null,
        doctorActed: false,
        resolved: null,
      },
      vote: this.restoreVote(row.id, current.phase, current.roundNo, events),
      nominations: this.restoreNominations(current.phase, current.roundNo, events, players),
      defense: this.restoreDefense(current.phase, current.roundNo, events, players),
      voteSpeech: this.restoreVoteSpeech(current.phase, current.roundNo, events, players),
      lastWord: this.restoreLastWord(current.phase, events, players),
      doubleExilePending: events.reduce((pending, event) => {
        if (event.type === 'double_exile_queued') return true;
        if (event.type === 'phase_changed' && event.payload.phase === 'vote' && event.payload.doubleExile === true) return false;
        return pending;
      }, false),
      dayTimer: dayState.timer,
      greeting: this.restoreGreeting(current.phase, current.roundNo, events, players),
      dayTurn: this.restoreDayTurn(current.phase, current.roundNo, events, players),
      dayLastSpeakerId: dayState.lastSpeakerId,
      doctorLastTargetId: row.doctor_last_target_id,
      doctorLastRound: row.doctor_last_round,
      log: events,
    };
  }

  /** Очередь знакомства после рестарта: последнее событие `greeting_turn` фазы (Д-1). */
  private restoreGreeting(
    phase: Phase,
    roundNo: number,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): GameState['greeting'] {
    if (phase !== 'greeting') {
      return null;
    }
    const event = [...events]
      .reverse()
      .find(
        (item) =>
          item.type === 'greeting_turn' &&
          item.phase === 'greeting' &&
          item.round === roundNo &&
          Array.isArray(item.payload.speakers),
      );
    if (!event) {
      return null;
    }
    const seatToId = new Map(players.map((player) => [player.seat, player.id]));
    const speakers = (event.payload.speakers as unknown[])
      .map((seat) => (typeof seat === 'number' ? seatToId.get(seat) : undefined))
      .filter((id): id is string => id !== undefined);
    if (speakers.length === 0) {
      return null;
    }
    const mode = event.payload.mode;
    const index = typeof event.payload.index === 'number' ? event.payload.index : 0;
    return {
      mode: mode === 'ready' || mode === 'discussion' ? mode : 'intro',
      speakers,
      speakerIndex: Math.min(Math.max(0, index), speakers.length - 1),
      deadlineAt:
        typeof event.payload.deadlineAt === 'number' ? event.payload.deadlineAt : null,
    };
  }

  /** Очередь дневных ходов после рестарта: последнее событие `day_turn` фазы (Д-6). */
  private restoreDayTurn(
    phase: Phase,
    roundNo: number,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): GameState['dayTurn'] {
    if (phase !== 'day') {
      return null;
    }
    const event = [...events]
      .reverse()
      .find(
        (item) =>
          item.type === 'day_turn' &&
          item.phase === 'day' &&
          item.round === roundNo &&
          Array.isArray(item.payload.speakers),
      );
    if (!event) {
      return null;
    }
    const seatToId = new Map(players.map((player) => [player.seat, player.id]));
    const speakers = (event.payload.speakers as unknown[])
      .map((seat) => (typeof seat === 'number' ? seatToId.get(seat) : undefined))
      .filter((id): id is string => id !== undefined);
    if (speakers.length === 0) {
      return null;
    }
    const index = typeof event.payload.index === 'number' ? event.payload.index : 0;
    return {
      speakers,
      speakerIndex: Math.min(Math.max(0, index), speakers.length - 1),
    };
  }

  /** Последнее слово после рестарта: кто изгнан и нужно ли второе голосование. */
  private restoreLastWord(
    phase: Phase,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): GameState['lastWord'] {
    if (phase !== 'last_word') {
      return null;
    }
    const event = [...events].reverse().find((item) => item.type === 'last_word');
    if (!event || typeof event.payload.seat !== 'number') {
      return null;
    }
    const player = players.find((item) => item.seat === event.payload.seat);
    if (!player) {
      return null;
    }
    return {
      playerId: player.id,
      ballotNo: event.payload.ballotNo === 2 ? 2 : 1,
      doubleExile: event.payload.doubleExile === true,
    };
  }

  /**
   * Таймер речи после рестарта: последний запуск/остановка/истечение из журнала.
   * Пауза партии фиксируется событием `host_pause` с фазой `day`.
   */
  private restoreDayTimer(
    phase: Phase,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): { timer: DayTimer | null; lastSpeakerId: string | null } {
    if (phase !== 'day') {
      return { timer: null, lastSpeakerId: null };
    }
    const seatToId = new Map(players.map((player) => [player.seat, player.id]));
    let timer: DayTimer | null = null;
    let lastSpeakerId: string | null = null;
    for (const event of events) {
      if (event.phase !== 'day') {
        continue;
      }
      switch (event.type) {
        case 'day_timer_started': {
          const seat = event.payload.speakerSeat;
          const endsAt = event.payload.endsAt;
          if (typeof seat === 'number' && typeof endsAt === 'number') {
            const speakerId = seatToId.get(seat);
            if (speakerId) {
              timer = { speakerId, endsAt, paused: false, expired: false };
              lastSpeakerId = speakerId;
            }
          }
          break;
        }
        case 'day_timer_expired':
          if (timer) {
            timer.expired = true;
          }
          break;
        case 'day_timer_stopped':
          timer = null;
          break;
        case 'host_pause':
          if (timer && !timer.expired) {
            timer.paused = true;
          }
          break;
        default:
          break;
      }
    }
    return { timer, lastSpeakerId };
  }

  /** Выставления кандидатов дня после рестарта: последнее событие каждого игрока. */
  private restoreNominations(
    phase: Phase,
    gameRound: number,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): Nomination[] {
    if (phase !== 'day' && phase !== 'defense') {
      return [];
    }
    const seatToPlayer = new Map(players.map((player) => [player.seat, player.id]));
    let startSeq = -1;
    for (const event of events) {
      if (
        event.type === 'phase_changed' &&
        event.payload.phase === 'day' &&
        typeof event.payload.roundNo === 'number' &&
        event.payload.roundNo === gameRound
      ) {
        startSeq = event.seq;
      }
    }
    const byActor = new Map<number, string[]>();
    for (const event of events) {
      if (event.seq <= startSeq || event.type !== 'nomination_cast') {
        continue;
      }
      const actorSeat = event.payload.actorSeat;
      const targetSeats = event.payload.targetSeats;
      if (typeof actorSeat !== 'number' || !Array.isArray(targetSeats)) {
        continue;
      }
      const targetIds = targetSeats.flatMap((seat) => {
        if (typeof seat !== 'number') {
          return [];
        }
        const playerId = seatToPlayer.get(seat);
        return playerId ? [playerId] : [];
      });
      byActor.set(actorSeat, targetIds);
    }
    return [...byActor.entries()]
      .sort((left, right) => left[0] - right[0])
      .flatMap(([seat, targetIds]) => {
        const voterId = seatToPlayer.get(seat);
        return voterId ? [{ voterId, targetIds }] : [];
      });
  }

  /** Оправдательные речи выставленных после рестарта: последнее событие `defense`. */
  private restoreDefense(
    phase: Phase,
    _gameRound: number,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): Defense | null {
    if (phase !== 'defense') {
      return null;
    }
    const event = [...events].reverse().find((item) => item.type === 'defense');
    if (!event || !Array.isArray(event.payload.candidates)) {
      return null;
    }
    const seatToPlayer = new Map(players.map((player) => [player.seat, player.id]));
    const candidates = event.payload.candidates.flatMap((seat) => {
      if (typeof seat !== 'number') {
        return [];
      }
      const playerId = seatToPlayer.get(seat);
      return playerId ? [playerId] : [];
    });
    if (candidates.length === 0) {
      return null;
    }
    const rawIndex = event.payload.index;
    const speakerIndex =
      typeof rawIndex === 'number' ? Math.min(Math.max(0, rawIndex), candidates.length - 1) : 0;
    return { candidates, speakerIndex };
  }

  /**
   * Оправдательные речи после рестарта: кандидаты берутся из последнего
   * `vote_result` с равенством, текущий говорящий — из последнего `vote_speech`.
   */
  private restoreVoteSpeech(
    phase: Phase,
    gameRound: number,
    events: readonly DomainEvent[],
    players: readonly GamePlayer[],
  ): VoteSpeech | null {
    if (phase !== 'vote_speech') {
      return null;
    }
    const seatToPlayer = new Map(players.map((player) => [player.seat, player.id]));
    const ballotEntry = [...events].reverse().find((event) =>
      event.type === 'phase_changed' && event.payload.phase === 'vote' && event.round === gameRound);
    const tieResult = [...events].reverse().find((event) =>
      event.type === 'vote_result' && event.round === gameRound && event.payload.revote === true);
    if (!tieResult) {
      return null;
    }
    const tallies: Array<Record<string, unknown>> = Array.isArray(tieResult.payload.tallies)
      ? (tieResult.payload.tallies as Array<Record<string, unknown>>)
      : [];
    const max = tallies.reduce(
      (value, row) => Math.max(value, typeof row.count === 'number' ? row.count : 0),
      0,
    );
    const candidates = tallies
      .filter((row) => row.count === max && typeof row.seat === 'number')
      .map((row) => row.seat as number)
      .sort((left, right) => left - right)
      .flatMap((seat) => {
        const playerId = seatToPlayer.get(seat);
        return playerId ? [playerId] : [];
      });
    const lastSpeech = events
      .filter(
        (event) =>
          event.type === 'vote_speech' && event.round === gameRound && event.seq > tieResult.seq,
      )
      .at(-1);
    const speakerIndex =
      typeof lastSpeech?.payload.index === 'number'
        ? Math.min(Math.max(0, lastSpeech.payload.index), Math.max(0, candidates.length - 1))
        : 0;
    const roundNo =
      typeof tieResult.payload.roundNo === 'number' ? tieResult.payload.roundNo + 1 : 2;
    return {
      candidates,
      speakerIndex,
      roundNo,
      ballotNo: ballotEntry?.payload.ballotNo === 2 ? 2 : 1,
      doubleExile: ballotEntry?.payload.doubleExile === true,
    };
  }

  /**
   * Голосование после рестарта: тур и итог восстанавливаются из журнала
   * `vote_result`, поданные голоса — из таблицы `vote` (§4.3, М-6).
   */
  private restoreVote(
    gameId: string,
    phase: Phase,
    gameRound: number,
    events: readonly DomainEvent[],
  ): VoteState | null {
    if (phase !== 'vote' && phase !== 'last_word') {
      return null;
    }
    const rows = this.playersOf(gameId);
    const gpToPlayer = new Map(rows.map((row) => [row.id, row.player_id ?? row.id]));
    const seatToPlayer = new Map(rows.map((row) => [row.seat, row.player_id ?? row.id]));

    const entry = [...events].reverse().find((event) =>
      event.type === 'phase_changed' && event.payload.phase === 'vote' && event.round === gameRound);
    const ballotNo = entry?.payload.ballotNo === 2 ? 2 : 1;
    const doubleExile = entry?.payload.doubleExile === true;
    const isRevote = entry?.payload.revote === true;
    let roundNo = typeof entry?.payload.voteRoundNo === 'number' ? entry.payload.voteRoundNo : 1;
    // Лидеры переголосования приходят в phase_changed при входе в тур.
    let candidates: string[] | null = Array.isArray(entry?.payload.candidates)
      ? entry.payload.candidates.flatMap((seat) => {
          if (typeof seat !== 'number') {
            return [];
          }
          const playerId = seatToPlayer.get(seat);
          return playerId ? [playerId] : [];
        })
      : null;
    let result: VoteResult | null = null;
    let revote = false;
    let closed = false;

    const lastResult = [...events].reverse().find((event) =>
      event.type === 'vote_result' && event.seq > (entry?.seq ?? 0));
    if (lastResult) {
      const payload = lastResult.payload;
      const tallies: Array<{ seat: number; count: number }> = [];
      if (Array.isArray(payload.tallies)) {
        for (const item of payload.tallies) {
          if (typeof item !== 'object' || item === null) {
            continue;
          }
          const record = item as Record<string, unknown>;
          if (typeof record.seat === 'number' && typeof record.count === 'number') {
            tallies.push({ seat: record.seat, count: record.count });
          }
        }
      }
      const eventRound = typeof payload.roundNo === 'number' ? payload.roundNo : 1;
      const eliminatedSeat = typeof payload.eliminatedSeat === 'number' ? payload.eliminatedSeat : null;
      const isRevote = payload.revote === true;
      result = {
        eliminatedId: eliminatedSeat === null ? null : seatToPlayer.get(eliminatedSeat) ?? null,
        tallies,
        tie: payload.tie === true,
        roundNo: eventRound,
        revote: isRevote,
      };
      roundNo = isRevote ? eventRound + 1 : eventRound;
      revote = isRevote;
      closed = !isRevote;
      if (isRevote) {
        const max = tallies.reduce((value, row) => Math.max(value, row.count), 0);
        candidates = tallies
          .filter((row) => row.count === max)
          .flatMap((row) => {
            const playerId = seatToPlayer.get(row.seat);
            return playerId ? [playerId] : [];
          });
      }
    }

    const voteRows = this.db
      .prepare(
        `SELECT voter_id, target_id, abstain FROM vote
          WHERE game_id = ? AND game_round = ? AND round_no = ? ORDER BY created_at, rowid`,
      )
      .all(gameId, gameRound, roundNo) as Array<{
      voter_id: string | null;
      target_id: string | null;
      abstain: number;
    }>;
    const votes = voteRows.flatMap((row) => {
      const voterId = row.voter_id ? gpToPlayer.get(row.voter_id) : undefined;
      if (!voterId) {
        return [];
      }
      const targetId = row.target_id ? gpToPlayer.get(row.target_id) ?? null : null;
      return [{ voterId, targetId, abstain: row.abstain === 1 }];
    });

    return { roundNo, ballotNo, doubleExile, candidates, isRevote, votes, result, revote, closed };
  }

  private toDomainEvent(row: EventRow): DomainEvent {    const payload = JSON.parse(row.payload) as Record<string, unknown>;
    const phase = isPhase(payload.phase) ? payload.phase : 'dealing';
    const round = typeof payload.roundNo === 'number' ? payload.roundNo : 0;
    return {
      seq: row.seq,
      round,
      phase,
      type: row.type as DomainEventType,
      // Адресность в схеме §4.3 не хранится; для восстановления журнала
      // достаточно публичной видимости — события повторно не рассылаются.
      visibility: row.for_host_only === 1 ? 'host' : 'all',
      payload,
    };
  }

  compositionOf(row: GameRow): Composition {
    return JSON.parse(row.composition) as Composition;
  }

  settingsOf(row: GameRow): Settings {
    return JSON.parse(row.settings) as Settings;
  }
}
