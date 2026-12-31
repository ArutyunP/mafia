import { randomInt } from 'node:crypto';
import {
  createGame,
  defaultComposition,
  DomainError,
  isBotProfile,
  isMafiaRole,
  roleLabel,
  validateComposition,
  type BotProfile,
  type Composition,
  type GameState,
  type Phase,
  type Settings,
} from '@mafia/core';
import type { LimitSettings } from '../config.js';
import type { GameRepository, GameRow } from '../db/game-repo.js';
import type { PlayerRepository, PlayerRow } from '../db/player-repo.js';
import type { RoomRepository, RoomRow } from '../db/room-repo.js';
import { ServerError } from '../errors.js';
import { ulid } from '../ids.js';
import { FailureBlocker, SlidingWindowLimiter } from '../rate-limit.js';
import {
  createToken,
  generateRoomCode,
  hashToken,
  isRoomCodeFormat,
  normalizeCode,
} from '../tokens.js';
import type {
  GameInfo,
  GameStartedPayload,
  MeView,
  HostRoomSummary,
  PlayerEliminatedPayload,
  RoleAssignedPayload,
  RoomStatePayload,
  TeammateView,
} from '../protocol.js';
import {
  DEFAULT_ROOM_SETTINGS,
  parseRoomSettings,
  settingsPart,
  type RoomSettingsData,
} from './room-settings.js';
import type { Session } from './session.js';

export interface LobbyServiceOptions {
  roomRepo: RoomRepository;
  playerRepo: PlayerRepository;
  gameRepo: GameRepository;
  limits: LimitSettings;
  roomCreateEnabled: boolean;
  baseUrl: string | null;
  /**
   * Абсолютный origin для ссылки/QR, когда `baseUrl` не задан: обычно
   * `http://<LAN-IP>:<port>`, чтобы телефоны в той же сети видели сервер.
   * `null` — ссылка остаётся относительной.
   */
  joinOrigin?: () => string | null;
  now?: () => number;
}

export interface CreatedRoom {
  room: RoomRow;
  hostToken: string;
  state: RoomStatePayload;
}

export interface JoinResult {
  room: RoomRow;
  player: PlayerRow;
  playerToken: string;
  state: RoomStatePayload;
}

export interface ResumePlayerResult {
  room: RoomRow;
  player: PlayerRow;
  state: RoomStatePayload;
  role: RoleAssignedPayload | null;
  game: GameInfo | null;
  /** Выбывание восстанавливает экран P-10 после перезагрузки (§4.5.2). */
  eliminated: PlayerEliminatedPayload | null;
}

export interface StartResult {
  game: GameRow;
  state: GameState;
  started: GameStartedPayload;
  assignments: Map<string, RoleAssignedPayload>;
}

const MAX_PLAYERS = 20;
const MIN_PLAYERS = 5;
const NICK_MAX = 16;

function emptyComposition(): Composition {
  return { mafia: 0, don: 0, sheriff: 0, doctor: 0, civilian: 0 };
}

/**
 * Комнаты и лобби: коды, токены, лимиты, настройки, старт партии.
 * Игровых правил здесь нет — старт уходит в `createGame` из `@mafia/core`.
 */
export class LobbyService {
  private readonly now: () => number;
  private readonly createLimiter: SlidingWindowLimiter;
  private readonly joinLimiter: SlidingWindowLimiter;
  private readonly joinFailures: FailureBlocker;
  private readonly activeRoomsByIp = new Map<string, Set<string>>();
  private readonly connections = new Map<string, Set<string>>();

  constructor(private readonly options: LobbyServiceOptions) {
    this.now = options.now ?? Date.now;
    this.createLimiter = new SlidingWindowLimiter(this.now);
    this.joinLimiter = new SlidingWindowLimiter(this.now);
    this.joinFailures = new FailureBlocker(
      this.now,
      options.limits.joinErrorsBeforeBlock,
      options.limits.joinBlockMs,
    );
  }

  createRoom(ip: string): CreatedRoom {
    if (!this.options.roomCreateEnabled) {
      throw new ServerError('E_FORBIDDEN', 'Создание комнат отключено на этом сервере');
    }
    if (!this.createLimiter.consume(`create:${ip}`, this.options.limits.roomCreatePerMinute, 60_000)) {
      throw new ServerError('E_RATE_LIMIT', 'Слишком много создания комнат, повторите через минуту');
    }
    const active = this.activeRoomsByIp.get(ip) ?? new Set<string>();
    if (active.size >= this.options.limits.roomsPerIp) {
      throw new ServerError('E_RATE_LIMIT', 'Достигнут лимит активных комнат для этого IP');
    }

    const createdAt = this.now();
    const roomId = ulid(createdAt);
    const hostToken = createToken();
    const settings: RoomSettingsData = { ...DEFAULT_ROOM_SETTINGS };
    const code = this.generateUniqueCode();

    const room = this.options.roomRepo.create({
      id: roomId,
      code,
      hostTokenHash: hashToken(hostToken),
      settings,
      createdAt,
    });
    active.add(room.id);
    this.activeRoomsByIp.set(ip, active);

    return {
      room,
      hostToken,
      state: this.buildState(room, { kind: 'host', roomId: room.id, code: room.code }),
    };
  }

  join(input: { code: string; nick: string; ip: string; socketId: string }): JoinResult {
    if (this.joinFailures.isBlocked(input.ip)) {
      throw new ServerError('E_RATE_LIMIT', 'Вход заблокирован после серии ошибок, попробуйте позже');
    }
    if (
      !this.joinLimiter.consume(
        `join:socket:${input.socketId}`,
        this.options.limits.joinPerSocketPerMinute,
        60_000,
      )
    ) {
      throw new ServerError('E_RATE_LIMIT', 'Слишком много попыток входа с этого устройства');
    }
    if (
      !this.joinLimiter.consume(
        `join:ip:${input.ip}`,
        this.options.limits.joinPerIpPerMinute,
        60_000,
      )
    ) {
      throw new ServerError('E_RATE_LIMIT', 'Слишком много попыток входа с этого IP');
    }

    try {
      const nick = this.validateNick(input.nick);
      const code = normalizeCode(input.code);
      if (!isRoomCodeFormat(code)) {
        throw new ServerError('E_BAD_CODE', 'Код комнаты состоит из 5–6 символов');
      }
      const room = this.options.roomRepo.findByCode(code);
      if (!room || room.status !== 'open') {
        throw new ServerError('E_BAD_CODE', 'Комната с таким кодом не найдена');
      }
      if (this.options.gameRepo.findRunning(room.id)) {
        throw new ServerError('E_GAME_STARTED', 'Партия уже началась, вход закрыт');
      }
      const players = this.options.playerRepo.listActive(room.id);
      if (players.length >= MAX_PLAYERS) {
        throw new ServerError('E_ROOM_FULL', 'В комнате уже 20 игроков');
      }

      const playerToken = createToken();
      const player = this.options.playerRepo.create({
        id: ulid(this.now()),
        roomId: room.id,
        nick,
        seat: players.length + 1,
        tokenHash: hashToken(playerToken),
        joinedAt: this.now(),
      });
      this.joinFailures.reset(input.ip);

      return {
        room,
        player,
        playerToken,
        state: this.buildState(room, {
          kind: 'player',
          roomId: room.id,
          code: room.code,
          playerId: player.id,
        }),
      };
    } catch (error) {
      this.joinFailures.recordFailure(input.ip);
      throw error;
    }
  }

  resumeHost(hostToken: string): { room: RoomRow; state: RoomStatePayload } {
    const room = this.options.roomRepo.findByHostTokenHash(hashToken(hostToken));
    if (!room || room.status !== 'open') {
      throw new ServerError('E_FORBIDDEN', 'Токен ведущего недействителен');
    }
    return { room, state: this.buildState(room, { kind: 'host', roomId: room.id, code: room.code }) };
  }

  resumePlayer(playerToken: string): ResumePlayerResult {
    const player = this.options.playerRepo.findByTokenHash(hashToken(playerToken));
    if (!player || player.left_at !== null) {
      throw new ServerError('E_FORBIDDEN', 'Токен игрока недействителен');
    }
    const room = this.options.roomRepo.findById(player.room_id);
    if (!room || room.status !== 'open') {
      throw new ServerError('E_NOT_FOUND', 'Комната закрыта');
    }
    const session: Session = {
      kind: 'player',
      roomId: room.id,
      code: room.code,
      playerId: player.id,
    };
    const game = this.options.gameRepo.findRunning(room.id);
    let role: RoleAssignedPayload | null = null;
    let gameInfo: GameInfo | null = null;
    let eliminated: PlayerEliminatedPayload | null = null;
    if (game) {
      const current = this.options.gameRepo.currentPhase(game.id);
      gameInfo = {
        gameId: game.id,
        phase: current.phase,
        roundNo: current.roundNo,
        deadlineAt: current.deadlineAt,
      };
      const gamePlayer = this.options.gameRepo.findGamePlayer(game.id, player.id);
      if (gamePlayer) {
        role = this.roleAssignment(game.id, gamePlayer.role, current.phase);
        if (gamePlayer.alive === 0 && gamePlayer.eliminated_cause !== null) {
          const settings = this.options.gameRepo.settingsOf(game);
          eliminated = {
            seat: gamePlayer.seat,
            cause: gamePlayer.eliminated_cause,
            roundNo: gamePlayer.eliminated_at_round ?? current.roundNo,
          };
          if (settings.revealEliminatedRole) {
            eliminated.role = gamePlayer.role;
          }
        }
      }
    }
    return { room, player, state: this.buildState(room, session), role, game: gameInfo, eliminated };
  }

  /**
   * `host:add_bot` (§4.11.1): бот занимает свободное место в лобби.
   * Токен генерируется случайным и недоступен игрокам; сокета у бота нет.
   */
  addBot(roomId: string, rawNick?: string, rawProfile?: BotProfile | string): PlayerRow {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const players = this.options.playerRepo.listActive(room.id);
    if (players.length >= MAX_PLAYERS) {
      throw new ServerError('E_ROOM_FULL', 'В комнате уже 20 игроков');
    }
    const botProfile = rawProfile === undefined ? 'analyst' : this.validateBotProfile(rawProfile);
    const existing = new Set(players.map((player) => player.nick.toLowerCase()));
    let nick: string;
    if (rawNick !== undefined) {
      const candidate = this.validateNick(rawNick);
      if (existing.has(candidate.toLowerCase())) {
        throw new ServerError('E_NICK_INVALID', 'Игрок с таким ником уже есть в комнате');
      }
      nick = candidate;
    } else {
      let index = 1;
      while (existing.has(`Бот ${index}`.toLowerCase())) {
        index += 1;
      }
      nick = `Бот ${index}`;
    }
    return this.options.playerRepo.create({
      id: ulid(this.now()),
      roomId: room.id,
      nick,
      seat: players.length + 1,
      tokenHash: hashToken(createToken()),
      joinedAt: this.now(),
      isBot: true,
      botProfile,
    });
  }

  /**
   * `host:set_bot_profile` (v0.16, Б-45): ведущий меняет профиль бота в лобби.
   * Профиль человека изменить нельзя; после старта партии — `E_GAME_STARTED`.
   */
  setBotProfile(roomId: string, playerId: string, rawProfile: unknown): PlayerRow {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const player = this.options.playerRepo.findActiveById(room.id, playerId);
    if (!player) {
      throw new ServerError('E_NOT_FOUND', 'Игрок не найден в комнате');
    }
    if (player.is_bot !== 1) {
      throw new ServerError('E_FORBIDDEN', 'Профиль задаётся только для бота');
    }
    const botProfile = this.validateBotProfile(rawProfile);
    this.options.playerRepo.updateBotProfile(player.id, botProfile);
    return { ...player, bot_profile: botProfile };
  }

  private validateBotProfile(rawProfile: unknown): BotProfile {
    if (!isBotProfile(rawProfile)) {
      throw new ServerError(
        'E_SETTINGS_INVALID',
        'Профиль бота: novice, analyst или aggressor',
      );
    }
    return rawProfile;
  }

  /** `host:rooms` (§4.11.5): сводка по комнатам из локального списка браузера. */
  roomsByTokens(tokens: readonly string[]): HostRoomSummary[] {
    const rooms: HostRoomSummary[] = [];
    for (const token of tokens.slice(0, 10)) {
      if (typeof token !== 'string' || token.length === 0) {
        continue;
      }
      const room = this.options.roomRepo.findByHostTokenHash(hashToken(token));
      if (!room) {
        continue;
      }
      const running = this.options.gameRepo.findRunning(room.id);
      const current = running ? this.options.gameRepo.currentPhase(running.id) : null;
      rooms.push({
        token,
        code: room.code,
        status: room.status,
        phase: current?.phase ?? null,
        roundNo: current?.roundNo ?? null,
        players: this.options.playerRepo.listActive(room.id).length,
        running: running !== undefined,
        finished: !running && this.options.gameRepo.latestFinished(room.id) !== undefined,
      });
    }
    return rooms;
  }

  kick(roomId: string, playerId: string): PlayerRow {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const player = this.options.playerRepo.findActiveById(room.id, playerId);
    if (!player) {
      throw new ServerError('E_NOT_FOUND', 'Игрок не найден в комнате');
    }
    this.options.playerRepo.markLeft(player.id, this.now());
    this.renumber(room.id);
    return player;
  }

  leave(roomId: string, playerId: string): PlayerRow {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const player = this.options.playerRepo.findActiveById(room.id, playerId);
    if (!player) {
      throw new ServerError('E_NOT_FOUND', 'Игрок не найден в комнате');
    }
    this.options.playerRepo.markLeft(player.id, this.now());
    this.renumber(room.id);
    return player;
  }

  reorder(roomId: string, order: readonly string[]): void {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const players = this.options.playerRepo.listActive(room.id);
    const currentIds = new Set(players.map((player) => player.id));
    if (order.length !== players.length || new Set(order).size !== order.length) {
      throw new ServerError('E_STATE_INVALID', 'Порядок должен содержать всех игроков комнаты');
    }
    for (const id of order) {
      if (!currentIds.has(id)) {
        throw new ServerError('E_STATE_INVALID', 'В порядке указан игрок другой комнаты');
      }
    }
    this.options.playerRepo.applyOrder(room.id, order);
  }

  setSettings(roomId: string, patch: Partial<Settings>): RoomSettingsData {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const current = parseRoomSettings(room.settings);
    const next: RoomSettingsData = { ...current };

    for (const [key, value] of Object.entries(patch)) {
      switch (key) {
        case 'playMode':
          if (value !== 'local' && value !== 'remote') {
            throw new ServerError('E_SETTINGS_INVALID', 'Режим игры: local или remote');
          }
          next.playMode = value;
          break;
        case 'votingMode':
          if (value !== 'host' && value !== 'app') {
            throw new ServerError('E_SETTINGS_INVALID', 'Режим голосования: host или app');
          }
          next.votingMode = value;
          break;
        case 'dayTimerSec':
          if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > 300) {
            throw new ServerError('E_SETTINGS_INVALID', 'Таймер речи: целое число от 0 до 300 секунд');
          }
          next.dayTimerSec = value;
          break;
        case 'revealEliminatedRole':
        case 'highlightAction':
        case 'vibration':
        case 'turnMode':
          if (typeof value !== 'boolean') {
            throw new ServerError('E_SETTINGS_INVALID', `Поле ${key} должно быть boolean`);
          }
          next[key] = value;
          break;
        default:
          throw new ServerError('E_SETTINGS_INVALID', `Неизвестная настройка: ${key}`);
      }
    }

    if (next.playMode === 'remote' && next.votingMode !== 'app') {
      throw new ServerError('E_MODE_INVALID', 'В удалённой игре голосование только с телефонов');
    }

    this.options.roomRepo.updateSettings(room.id, next);
    return next;
  }

  setComposition(roomId: string, composition: Composition): string[] {
    const room = this.requireOpenRoom(roomId);
    this.requireLobby(room.id);
    const players = this.options.playerRepo.listActive(room.id);
    const validation = validateComposition(composition, players.length);
    if (!validation.valid) {
      throw new ServerError('E_COMPOSITION_INVALID', 'Состав не проходит проверку', validation.errors);
    }
    const settings = parseRoomSettings(room.settings);
    this.options.roomRepo.updateSettings(room.id, { ...settings, composition });
    return validation.warnings;
  }

  /**
   * `host:new_game`: подтверждает итоги завершённой партии и возвращает комнату
   * в лобби. Игроки, места и состав остаются; роли выдаст следующий `host:start`.
   */
  newGame(roomId: string): void {
    const room = this.requireOpenRoom(roomId);
    if (this.options.gameRepo.findRunning(room.id)) {
      throw new ServerError('E_GAME_STARTED', 'Партия уже идёт');
    }
    const finished = this.options.gameRepo.acknowledgeLatestFinished(room.id, this.now());
    if (!finished) {
      throw new ServerError('E_STATE_INVALID', 'Нет завершённой партии для новой игры');
    }
  }

  start(roomId: string): StartResult {
    const room = this.requireOpenRoom(roomId);
    const running = this.options.gameRepo.findRunning(room.id);
    if (running) {
      throw new ServerError('E_GAME_STARTED', 'Партия уже идёт');
    }
    const players = this.options.playerRepo.listActive(room.id);
    if (players.length < MIN_PLAYERS || players.length > MAX_PLAYERS) {
      throw new ServerError(
        'E_PLAYER_COUNT',
        `Для старта нужно от ${MIN_PLAYERS} до ${MAX_PLAYERS} игроков, сейчас ${players.length}`,
      );
    }

    const settings = parseRoomSettings(room.settings);
    const composition = settings.composition ?? defaultComposition(players.length);
    const validation = validateComposition(composition, players.length);
    if (!validation.valid) {
      throw new ServerError('E_COMPOSITION_INVALID', 'Состав не проходит проверку', validation.errors);
    }

    const now = this.now();
    let state: GameState;
    try {
      state = createGame({
        players: players.map((player) => ({
          id: player.id,
          nick: player.nick,
          isBot: player.is_bot === 1,
          ...(player.is_bot === 1 ? { botProfile: player.bot_profile ?? 'analyst' } : {}),
        })),
        settings: settingsPart(settings),
        composition,
        seed: randomInt(1, 2 ** 31),
        gameId: ulid(now),
        now,
      });
    } catch (error) {
      if (error instanceof DomainError) {
        throw new ServerError(error.code, error.message);
      }
      throw error;
    }

    const game = this.options.gameRepo.createFromState(room.id, state, now);
    const current = this.options.gameRepo.currentPhase(game.id);
    const started: GameStartedPayload = {
      gameId: state.gameId,
      phase: current.phase,
      roundNo: current.roundNo,
      deadlineAt: state.deadlineAt,
      composition: state.composition,
      players: state.players.map((player) => ({
        id: player.id,
        nick: player.nick,
        seat: player.seat,
        isBot: player.isBot,
        ...(player.isBot ? { botProfile: player.botProfile ?? 'analyst' } : {}),
      })),
    };

    const assignments = new Map<string, RoleAssignedPayload>();
    for (const player of state.players) {
      assignments.set(player.id, this.roleAssignment(state.gameId, player.role, current.phase));
    }

    return { game, state, started, assignments };
  }

  /** Состояние комнаты для конкретной сессии (payload `room:state`). */
  stateFor(session: Session): RoomStatePayload {
    const room = this.options.roomRepo.findById(session.roomId);
    if (!room) {
      throw new ServerError('E_NOT_FOUND', 'Комната не найдена');
    }
    return this.buildState(room, session);
  }

  findActivePlayer(roomId: string, playerId: string): PlayerRow | undefined {
    return this.options.playerRepo.findActiveById(roomId, playerId);
  }

  buildState(room: RoomRow, session: Session): RoomStatePayload {
    const settings = parseRoomSettings(room.settings);
    const players = this.options.playerRepo.listActive(room.id);
    const running = this.options.gameRepo.findRunning(room.id);
    let gameInfo: GameInfo | null = null;
    if (running) {
      const current = this.options.gameRepo.currentPhase(running.id);
      gameInfo = {
        gameId: running.id,
        phase: current.phase,
        roundNo: current.roundNo,
        deadlineAt: current.deadlineAt,
      };
    }

    const composition =
      players.length === 0
        ? emptyComposition()
        : settings.composition ?? defaultComposition(players.length);
    const warnings =
      players.length === 0 ? [] : validateComposition(composition, players.length).warnings;

    let me: MeView | null = null;
    if (session.kind === 'host') {
      me = { id: room.id, seat: null, isHost: true };
    } else {
      const player = players.find((item) => item.id === session.playerId);
      if (player) {
        me = { id: player.id, seat: player.seat, isHost: false };
      }
    }

    return {
      code: room.code,
      status: room.status,
      settings: settingsPart(settings),
      compositionPreview: composition,
      compositionWarnings: warnings,
      players: players.map((player) => ({
        id: player.id,
        nick: player.nick,
        seat: player.seat,
        connected: player.is_bot === 1 ? true : this.isConnected(player.id),
        isBot: player.is_bot === 1,
        ...(player.is_bot === 1 ? { botProfile: player.bot_profile ?? 'analyst' } : {}),
      })),
      me,
      game: gameInfo,
    };
  }

  /** Регистрирует сокет игрока; возвращает true при первом подключении. */
  registerSocket(playerId: string, socketId: string): boolean {
    const sockets = this.connections.get(playerId) ?? new Set<string>();
    const wasEmpty = sockets.size === 0;
    sockets.add(socketId);
    this.connections.set(playerId, sockets);
    return wasEmpty;
  }

  unregisterSocket(playerId: string, socketId: string): boolean {
    const sockets = this.connections.get(playerId);
    if (!sockets) {
      return false;
    }
    sockets.delete(socketId);
    if (sockets.size === 0) {
      this.connections.delete(playerId);
      return true;
    }
    return false;
  }

  socketsOf(playerId: string): string[] {
    return [...(this.connections.get(playerId) ?? [])];
  }

  isConnected(playerId: string): boolean {
    return (this.connections.get(playerId)?.size ?? 0) > 0;
  }

  /** Чистика скользящих окон и комнат, удалённых TTL-джобом. */
  pruneRateLimits(): void {
    this.createLimiter.prune(10 * 60 * 1000);
    this.joinLimiter.prune(10 * 60 * 1000);
    for (const [ip, rooms] of this.activeRoomsByIp) {
      for (const roomId of rooms) {
        if (!this.options.roomRepo.findById(roomId)) {
          rooms.delete(roomId);
        }
      }
      if (rooms.size === 0) {
        this.activeRoomsByIp.delete(ip);
      }
    }
  }

  private roleAssignment(
    gameId: string,
    role: RoleAssignedPayload['role'],
    phase: Phase,
  ): RoleAssignedPayload {
    const assignment: RoleAssignedPayload = { role, roleName: roleLabel(role) };
    if (isMafiaRole(role) && (phase === 'dealing' || phase === 'mafia_meet')) {
      const team: TeammateView[] = this.options.gameRepo.mafiaTeam(gameId).map((member) => ({
        seat: member.seat,
        nick: member.nick_snapshot,
        isDon: member.role === 'don',
      }));
      assignment.teammates = team;
    }
    return assignment;
  }

  private validateNick(raw: string): string {
    const nick = typeof raw === 'string' ? raw.trim() : '';
    if (nick.length < 1 || nick.length > NICK_MAX) {
      throw new ServerError('E_NICK_INVALID', `Ник должен быть от 1 до ${NICK_MAX} символов`);
    }
    return nick;
  }

  private requireOpenRoom(roomId: string): RoomRow {
    const room = this.options.roomRepo.findById(roomId);
    if (!room || room.status !== 'open') {
      throw new ServerError('E_NOT_FOUND', 'Комната не найдена или закрыта');
    }
    return room;
  }

  private requireLobby(roomId: string): void {
    if (this.options.gameRepo.findRunning(roomId)) {
      throw new ServerError('E_GAME_STARTED', 'Действие доступно только в лобби');
    }
  }

  private renumber(roomId: string): void {
    const players = this.options.playerRepo.listActive(roomId);
    this.options.playerRepo.applyOrder(
      roomId,
      players.map((player) => player.id),
    );
  }

  private generateUniqueCode(): string {
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const code = generateRoomCode(6);
      if (!this.options.roomRepo.findByCode(code)) {
        return code;
      }
    }
    throw new ServerError('E_SERVER', 'Не удалось сгенерировать уникальный код комнаты');
  }

  /** Адрес комнаты для QR и ссылки: BASE_URL, иначе LAN-origin сервера, иначе относительный. */
  joinUrl(code: string): string {
    const origin = this.options.baseUrl || this.options.joinOrigin?.() || null;
    return origin ? `${origin}/r/${code}` : `/r/${code}`;
  }
}
