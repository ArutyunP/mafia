import { io, type Socket } from 'socket.io-client';
import type {
  Ack,
  AckResult,
  ActionAcceptedPayload,
  ActionOptionsPayload,
  BotProfile,
  CardRequestResult,
  CardRevealResult,
  CardViewMode,
  CardViewsPayload,
  ClientToServerEvents,
  Composition,
  DayTimerPayload,
  ErrorPayload,
  GameStartedPayload,
  HostActionsStatePayload,
  HostResumePayload,
  HostRoomsPayload,
  HostVoteBallot,
  JoinedPayload,
  LeavePayload,
  NominationsPayload,
  PhaseChangedPayload,
  ResumePlayerPayload,
  RoomCreatedPayload,
  RoomStatePayload,
  ServerToClientEvents,
  Settings,
  SpeechPayload,
  VoteCastPayload,
  VoteResultPayload,
} from '../api/protocol';

export type ConnectionStatus = 'connecting' | 'connected' | 'disconnected';

type PayloadOf<E extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[E]>[0];

/**
 * Низкоуровневый порт над Socket.IO. Выделен, чтобы обёртку можно было
 * тестировать мок-сокетом и чтобы все приведения типов жили в одном адаптере.
 */
export interface LobbyRawSocket {
  readonly connected: boolean;
  setAuth(token: string | null): void;
  connect(): void;
  disconnect(): void;
  onConnect(handler: () => void): void;
  onDisconnect(handler: (reason: string) => void): void;
  onConnectError(handler: (message: string) => void): void;
  onServerError(handler: (payload: ErrorPayload) => void): void;
  onEvent<E extends keyof ServerToClientEvents>(
    event: E,
    handler: (payload: PayloadOf<E>) => void,
  ): void;
  offEvent<E extends keyof ServerToClientEvents>(
    event: E,
    handler: (payload: PayloadOf<E>) => void,
  ): void;
  emitHostCreate(ack: Ack<RoomCreatedPayload>): void;
  emitHostResume(ack: Ack<HostResumePayload>): void;
  emitHostRooms?(tokens: string[], ack: Ack<HostRoomsPayload>): void;
  emitHostAddBot?(
    nick: string | undefined,
    profile: BotProfile | undefined,
    ack: Ack<RoomStatePayload>,
  ): void;
  emitHostSetBotProfile?(
    playerId: string,
    profile: BotProfile,
    ack: Ack<RoomStatePayload>,
  ): void;
  emitHostAbort?(ack: Ack<RoomStatePayload>): void;
  emitHostKick(playerId: string, ack: Ack<RoomStatePayload>): void;
  emitHostStart(ack: Ack<GameStartedPayload>): void;
  emitHostNewGame(ack: Ack<RoomStatePayload>): void;
  emitHostSetSettings(patch: Partial<Settings>, ack: Ack<RoomStatePayload>): void;
  emitHostSetComposition(
    composition: Composition,
    ack: Ack<{ state: RoomStatePayload; warnings: string[] }>,
  ): void;
  emitHostReorder(order: string[], ack: Ack<RoomStatePayload>): void;
  emitHostNext(ack: Ack<PhaseChangedPayload>): void;
  emitHostGreetingNext?(ack: Ack<PhaseChangedPayload>): void;
  emitHostDayNext?(ack: Ack<PhaseChangedPayload>): void;
  emitDayPass?(ack: Ack<PhaseChangedPayload>): void;
  emitSpeechPhrase?(
    phraseId: string,
    targetSeat: number | null,
    ack: Ack<SpeechPayload>,
  ): void;
  emitActionState?(ack: Ack<ActionOptionsPayload | null>): void;
  emitHostOverrideAction?(
    phaseId: string,
    playerId: string,
    targetSeat: number | null,
    ack: Ack<HostActionsStatePayload>,
  ): void;
  emitHostVoteResult(roundNo: number, votes: HostVoteBallot[], ack: Ack<VoteResultPayload>): void;
  emitVoteCast(
    roundNo: number,
    targetSeat: number | null,
    abstain: boolean,
    ack: Ack<VoteCastPayload>,
  ): void;
  emitVoteClose(roundNo: number, ack: Ack<VoteResultPayload>): void;
  emitDayNominate?(targetSeats: number[], ack: Ack<NominationsPayload>): void;
  emitDayTimerStart(playerId: string | null, ack: Ack<DayTimerPayload | null>): void;
  emitDayTimerStop(ack: Ack<DayTimerPayload | null>): void;
  emitActionSubmit(
    targetSeat: number | null,
    phaseId: string | null,
    ack: Ack<ActionAcceptedPayload>,
  ): void;
  emitHostCardGrant(playerId: string, ack: Ack<CardViewsPayload>): void;
  emitHostCardDeny(playerId: string, ack: Ack<CardViewsPayload>): void;
  emitRoomJoin(code: string, nick: string, ack: Ack<JoinedPayload>): void;
  emitPlayerResume(ack: Ack<ResumePlayerPayload>): void;
  emitRoomLeave(ack: Ack<LeavePayload>): void;
  emitRoomState(ack: Ack<RoomStatePayload>): void;
  emitCardReveal(mode: CardViewMode, holdMs: number, ack: Ack<CardRevealResult>): void;
  emitCardRequestRepeat(ack: Ack<CardRequestResult>): void;
}

export type LobbySocketFactory = (url: string, token: string | null) => LobbyRawSocket;

function defaultUrl(): string {
  if (typeof window === 'undefined') {
    return 'http://localhost:3000';
  }
  return window.location.origin;
}

/** Адаптер над настоящим Socket.IO: единственное место с широкими типами библиотеки. */
export function createSocketIoAdapter(url: string, token: string | null): LobbyRawSocket {
  const socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(url, {
    auth: token ? { token } : {},
    autoConnect: false,
    reconnection: true,
    reconnectionDelay: 500,
    reconnectionDelayMax: 5000,
  });

  // Своя таблица подписчиков поверх onAny: сохраняет строгую типизацию
  // публичного API и не зависит от генериков Socket.IO для каждого события.
  const eventHandlers = new Map<string, Set<(payload: unknown) => void>>();
  const bindings = new Map<object, (payload: unknown) => void>();

  socket.onAny((event: string, ...args: unknown[]) => {
    const handlers = eventHandlers.get(event);
    if (!handlers) {
      return;
    }
    const payload = args[0];
    for (const handler of handlers) {
      handler(payload);
    }
  });

  return {
    get connected(): boolean {
      return socket.connected;
    },
    setAuth(next: string | null): void {
      socket.auth = next ? { token: next } : {};
    },
    connect(): void {
      socket.connect();
    },
    disconnect(): void {
      socket.disconnect();
    },
    onConnect(handler: () => void): void {
      socket.on('connect', handler);
    },
    onDisconnect(handler: (reason: string) => void): void {
      socket.on('disconnect', handler);
    },
    onConnectError(handler: (message: string) => void): void {
      socket.on('connect_error', (error: Error) => handler(error.message));
    },
    onServerError(handler: (payload: ErrorPayload) => void): void {
      socket.on('error', handler);
    },
    onEvent(event, handler): void {
      const listener = (payload: unknown): void => {
        handler(payload as PayloadOf<typeof event>);
      };
      const handlers = eventHandlers.get(event) ?? new Set<(payload: unknown) => void>();
      handlers.add(listener);
      eventHandlers.set(event, handlers);
      bindings.set(handler, listener);
    },
    offEvent(event, handler): void {
      const listener = bindings.get(handler);
      if (!listener) {
        return;
      }
      eventHandlers.get(event)?.delete(listener);
      bindings.delete(handler);
    },
    emitHostCreate(ack): void {
      socket.emit('host:create', ack);
    },
    emitHostResume(ack): void {
      socket.emit('host:resume', ack);
    },
    emitHostRooms(tokens, ack): void {
      socket.emit('host:rooms', { tokens }, ack);
    },
    emitHostAddBot(nick, profile, ack): void {
      const payload: { nick?: string; profile?: BotProfile } = {};
      if (nick !== undefined) {
        payload.nick = nick;
      }
      if (profile !== undefined) {
        payload.profile = profile;
      }
      socket.emit('host:add_bot', payload, ack);
    },
    emitHostSetBotProfile(playerId, profile, ack): void {
      socket.emit('host:set_bot_profile', { playerId, profile }, ack);
    },
    emitHostAbort(ack): void {
      socket.emit('host:abort', ack);
    },
    emitHostKick(playerId, ack): void {
      socket.emit('host:kick', { playerId }, ack);
    },
    emitHostStart(ack): void {
      socket.emit('host:start', ack);
    },
    emitHostNewGame(ack): void {
      socket.emit('host:new_game', ack);
    },
    emitHostSetSettings(patch, ack): void {
      socket.emit('host:set_settings', { patch }, ack);
    },
    emitHostSetComposition(composition, ack): void {
      socket.emit('host:set_composition', composition, ack);
    },
    emitHostReorder(order, ack): void {
      socket.emit('host:reorder', { order }, ack);
    },
    emitHostNext(ack): void {
      socket.emit('host:next', ack);
    },
    emitHostGreetingNext(ack): void {
      socket.emit('host:greeting_next', ack);
    },
    emitHostDayNext(ack): void {
      socket.emit('host:day_next', ack);
    },
    emitDayPass(ack): void {
      socket.emit('day:pass', ack);
    },
    emitSpeechPhrase(phraseId, targetSeat, ack): void {
      socket.emit('speech:phrase', { phraseId, targetSeat }, ack);
    },
    emitActionState(ack): void {
      socket.emit('action:state', ack);
    },
    emitHostOverrideAction(phaseId, playerId, targetSeat, ack): void {
      socket.emit('host:override_action', { phaseId, playerId, targetSeat }, ack);
    },
    emitHostVoteResult(roundNo, votes, ack): void {
      socket.emit('host:vote_result', { roundNo, votes }, ack);
    },
    emitVoteCast(roundNo, targetSeat, abstain, ack): void {
      socket.emit('vote:cast', { roundNo, targetSeat, abstain }, ack);
    },
    emitVoteClose(roundNo, ack): void {
      socket.emit('vote:close', { roundNo }, ack);
    },
    emitDayNominate(targetSeats, ack): void {
      socket.emit('day:nominate', { targetSeats }, ack);
    },
    emitDayTimerStart(playerId, ack): void {
      socket.emit('day:timer:start', { playerId }, ack);
    },
    emitDayTimerStop(ack): void {
      socket.emit('day:timer:stop', ack);
    },
    emitActionSubmit(targetSeat, phaseId, ack): void {
      const payload: { phaseId?: string; targetSeat: number | null } = { targetSeat };
      if (phaseId !== null) {
        payload.phaseId = phaseId;
      }
      socket.emit('action:submit', payload, ack);
    },
    emitHostCardGrant(playerId, ack): void {
      socket.emit('host:card_grant', { playerId }, ack);
    },
    emitHostCardDeny(playerId, ack): void {
      socket.emit('host:card_deny', { playerId }, ack);
    },
    emitRoomJoin(code, nick, ack): void {
      socket.emit('room:join', { code, nick }, ack);
    },
    emitPlayerResume(ack): void {
      socket.emit('player:resume', ack);
    },
    emitRoomLeave(ack): void {
      socket.emit('room:leave', ack);
    },
    emitRoomState(ack): void {
      socket.emit('room:state', ack);
    },
    emitCardReveal(mode, holdMs, ack): void {
      socket.emit('card:reveal', { mode, holdMs }, ack);
    },
    emitCardRequestRepeat(ack): void {
      socket.emit('card:request_repeat', ack);
    },
  };
}

const REQUEST_TIMEOUT_MS = 12_000;

function offlineError(message = 'Нет соединения с сервером'): ErrorPayload {
  return { code: 'E_SERVER', message };
}

function timeoutError(): ErrorPayload {
  return { code: 'E_SERVER', message: 'Сервер не ответил. Проверьте связь и попробуйте ещё раз.' };
}

export interface LobbySocketOptions {
  token?: string | null;
  url?: string;
  factory?: LobbySocketFactory;
  /** По умолчанию обёртка сразу подключается. */
  autoConnect?: boolean;
}

/**
 * Единый клиент сокета для страниц лобби: типизированные команды с таймаутом,
 * подписки на события/статус/ошибки и хранение токена для реконнекта.
 */
export class LobbySocket {
  private readonly raw: LobbyRawSocket;
  private token: string | null;
  private status: ConnectionStatus = 'disconnected';
  private readonly statusHandlers = new Set<(status: ConnectionStatus) => void>();
  private readonly errorHandlers = new Set<(error: ErrorPayload) => void>();
  private disposed = false;

  constructor(options: LobbySocketOptions = {}) {
    this.token = options.token ?? null;
    const factory = options.factory ?? createSocketIoAdapter;
    this.raw = factory(options.url ?? defaultUrl(), this.token);

    this.raw.onConnect(() => this.setStatus('connected'));
    this.raw.onDisconnect(() => this.setStatus('disconnected'));
    this.raw.onConnectError(() => this.setStatus('disconnected'));
    this.raw.onServerError((payload) => {
      for (const handler of this.errorHandlers) {
        handler(payload);
      }
    });

    if (options.autoConnect !== false) {
      this.connect();
    }
  }

  get connected(): boolean {
    return this.raw.connected;
  }

  get currentStatus(): ConnectionStatus {
    return this.status;
  }

  connect(): void {
    if (this.disposed || this.raw.connected) {
      return;
    }
    this.setStatus('connecting');
    this.raw.connect();
  }

  disconnect(): void {
    this.raw.disconnect();
    this.setStatus('disconnected');
  }

  /** Обновляет токен в handshake: следующий реконнект восстановит сессию. */
  setToken(token: string | null): void {
    this.token = token;
    this.raw.setAuth(token);
  }

  getToken(): string | null {
    return this.token;
  }

  on<E extends keyof ServerToClientEvents>(event: E, handler: (payload: PayloadOf<E>) => void): () => void {
    this.raw.onEvent(event, handler);
    return () => {
      this.raw.offEvent(event, handler);
    };
  }

  onStatus(handler: (status: ConnectionStatus) => void): () => void {
    this.statusHandlers.add(handler);
    handler(this.status);
    return () => {
      this.statusHandlers.delete(handler);
    };
  }

  onError(handler: (error: ErrorPayload) => void): () => void {
    this.errorHandlers.add(handler);
    return () => {
      this.errorHandlers.delete(handler);
    };
  }

  /** Ждёт подключения; при необходимости инициирует его. */
  async ensureConnected(timeoutMs = 10_000): Promise<boolean> {
    if (this.raw.connected) {
      return true;
    }
    this.connect();
    return this.waitForConnection(timeoutMs);
  }

  async waitForConnection(timeoutMs = 10_000): Promise<boolean> {
    if (this.raw.connected) {
      return true;
    }
    return new Promise<boolean>((resolve) => {
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      let unsubscribe = (): void => {};
      const finish = (value: boolean): void => {
        if (settled) {
          return;
        }
        settled = true;
        if (timer !== null) {
          clearTimeout(timer);
        }
        unsubscribe();
        resolve(value);
      };
      unsubscribe = this.onStatus((status) => {
        if (status === 'connected') {
          finish(true);
        }
      });
      timer = setTimeout(() => finish(false), timeoutMs);
    });
  }

  hostCreate(): Promise<AckResult<RoomCreatedPayload>> {
    return this.request((ack) => this.raw.emitHostCreate(ack));
  }

  hostResume(): Promise<AckResult<HostResumePayload>> {
    return this.request((ack) => this.raw.emitHostResume(ack));
  }

  hostRooms(tokens: string[]): Promise<AckResult<HostRoomsPayload>> {
    const raw = this.raw;
    if (!raw.emitHostRooms) {
      return Promise.resolve({ ok: true, data: { rooms: [] } });
    }
    return this.request((ack) => raw.emitHostRooms!(tokens, ack));
  }

  hostAddBot(
    nick?: string,
    profile?: BotProfile,
  ): Promise<AckResult<RoomStatePayload>> {
    const raw = this.raw;
    if (!raw.emitHostAddBot) {
      return Promise.resolve({ ok: false, error: offlineError('Добавление ботов недоступно') });
    }
    return this.request((ack) => raw.emitHostAddBot!(nick, profile, ack));
  }

  /** Смена профиля бота в лобби (v0.16, Б-45). */
  hostSetBotProfile(
    playerId: string,
    profile: BotProfile,
  ): Promise<AckResult<RoomStatePayload>> {
    const raw = this.raw;
    if (!raw.emitHostSetBotProfile) {
      return Promise.resolve({ ok: false, error: offlineError('Профиль бота недоступен') });
    }
    return this.request((ack) => raw.emitHostSetBotProfile!(playerId, profile, ack));
  }

  hostAbort(): Promise<AckResult<RoomStatePayload>> {
    const raw = this.raw;
    if (!raw.emitHostAbort) {
      return Promise.resolve({ ok: false, error: offlineError('Завершение игры недоступно') });
    }
    return this.request((ack) => raw.emitHostAbort!(ack));
  }

  hostKick(playerId: string): Promise<AckResult<RoomStatePayload>> {
    return this.request((ack) => this.raw.emitHostKick(playerId, ack));
  }

  hostStart(): Promise<AckResult<GameStartedPayload>> {
    return this.request((ack) => this.raw.emitHostStart(ack));
  }

  hostNewGame(): Promise<AckResult<RoomStatePayload>> {
    return this.request((ack) => this.raw.emitHostNewGame(ack));
  }

  hostSetSettings(patch: Partial<Settings>): Promise<AckResult<RoomStatePayload>> {
    return this.request((ack) => this.raw.emitHostSetSettings(patch, ack));
  }

  hostSetComposition(
    composition: Composition,
  ): Promise<AckResult<{ state: RoomStatePayload; warnings: string[] }>> {
    return this.request((ack) => this.raw.emitHostSetComposition(composition, ack));
  }

  hostReorder(order: string[]): Promise<AckResult<RoomStatePayload>> {
    return this.request((ack) => this.raw.emitHostReorder(order, ack));
  }

  hostNext(): Promise<AckResult<PhaseChangedPayload>> {
    return this.request((ack) => this.raw.emitHostNext(ack));
  }

  /** Этап 1.3 (Д-2): «Передать ход» / «Общее обсуждение» в знакомстве. */
  hostGreetingNext(): Promise<AckResult<PhaseChangedPayload>> {
    const raw = this.raw;
    if (!raw.emitHostGreetingNext) {
      return Promise.resolve({ ok: false, error: offlineError('Передача хода недоступна') });
    }
    return this.request((ack) => raw.emitHostGreetingNext!(ack));
  }

  /** Этап 1.3 (Д-6, Д-7): «Следующий» в дне. */
  hostDayNext(): Promise<AckResult<PhaseChangedPayload>> {
    const raw = this.raw;
    if (!raw.emitHostDayNext) {
      return Promise.resolve({ ok: false, error: offlineError('Передача хода недоступна') });
    }
    return this.request((ack) => raw.emitHostDayNext!(ack));
  }

  /** Этап 1.3.1: текущий говорящий сам завершает свой ход в дне. */
  dayPass(): Promise<AckResult<PhaseChangedPayload>> {
    const raw = this.raw;
    if (!raw.emitDayPass) {
      return Promise.resolve({ ok: false, error: offlineError('Передача хода недоступна') });
    }
    return this.request((ack) => raw.emitDayPass!(ack));
  }

  /** Этап 1.3 (Д-8, Д-9): фраза чата комнаты в свою речь. */
  speechPhrase(
    phraseId: string,
    targetSeat: number | null,
  ): Promise<AckResult<SpeechPayload>> {
    const raw = this.raw;
    if (!raw.emitSpeechPhrase) {
      return Promise.resolve({ ok: false, error: offlineError('Фразы чата недоступны') });
    }
    return this.request((ack) => raw.emitSpeechPhrase!(phraseId, targetSeat, ack));
  }

  /** Этап 1.3 (Д-10): запросить свои опции ночного действия без перезагрузки. */
  actionState(): Promise<AckResult<ActionOptionsPayload | null>> {
    const raw = this.raw;
    if (!raw.emitActionState) {
      return Promise.resolve({ ok: true, data: null });
    }
    return this.request((ack) => raw.emitActionState!(ack));
  }

  hostOverrideAction(
    phaseId: string,
    playerId: string,
    targetSeat: number | null,
  ): Promise<AckResult<HostActionsStatePayload>> {
    const raw = this.raw;
    if (!raw.emitHostOverrideAction) {
      return Promise.resolve({
        ok: false,
        error: offlineError('Действие за игрока недоступно'),
      });
    }
    return this.request((ack) => raw.emitHostOverrideAction!(phaseId, playerId, targetSeat, ack));
  }

  hostVoteResult(
    roundNo: number,
    votes: HostVoteBallot[],
  ): Promise<AckResult<VoteResultPayload>> {
    return this.request((ack) => this.raw.emitHostVoteResult(roundNo, votes, ack));
  }

  castVote(
    roundNo: number,
    targetSeat: number | null,
    abstain = targetSeat === null,
  ): Promise<AckResult<VoteCastPayload>> {
    return this.request((ack) => this.raw.emitVoteCast(roundNo, targetSeat, abstain, ack));
  }

  closeVote(roundNo: number): Promise<AckResult<VoteResultPayload>> {
    return this.request((ack) => this.raw.emitVoteClose(roundNo, ack));
  }

  dayNominate(targetSeats: number[]): Promise<AckResult<NominationsPayload>> {
    const raw = this.raw;
    if (!raw.emitDayNominate) {
      return Promise.resolve({ ok: false, error: offlineError('Выставление кандидатов недоступно') });
    }
    return this.request((ack) => raw.emitDayNominate!(targetSeats, ack));
  }

  dayTimerStart(playerId: string | null = null): Promise<AckResult<DayTimerPayload | null>> {
    return this.request((ack) => this.raw.emitDayTimerStart(playerId, ack));
  }

  dayTimerStop(): Promise<AckResult<DayTimerPayload | null>> {
    return this.request((ack) => this.raw.emitDayTimerStop(ack));
  }

  actionSubmit(
    targetSeat: number | null,
    phaseId: string | null = null,
  ): Promise<AckResult<ActionAcceptedPayload>> {
    return this.request((ack) => this.raw.emitActionSubmit(targetSeat, phaseId, ack));
  }

  hostCardGrant(playerId: string): Promise<AckResult<CardViewsPayload>> {
    return this.request((ack) => this.raw.emitHostCardGrant(playerId, ack));
  }

  hostCardDeny(playerId: string): Promise<AckResult<CardViewsPayload>> {
    return this.request((ack) => this.raw.emitHostCardDeny(playerId, ack));
  }

  joinRoom(code: string, nick: string): Promise<AckResult<JoinedPayload>> {
    return this.request((ack) => this.raw.emitRoomJoin(code, nick, ack));
  }

  playerResume(): Promise<AckResult<ResumePlayerPayload>> {
    return this.request((ack) => this.raw.emitPlayerResume(ack));
  }

  leaveRoom(): Promise<AckResult<LeavePayload>> {
    return this.request((ack) => this.raw.emitRoomLeave(ack));
  }

  requestState(): Promise<AckResult<RoomStatePayload>> {
    return this.request((ack) => this.raw.emitRoomState(ack));
  }

  cardReveal(mode: CardViewMode, holdMs: number): Promise<AckResult<CardRevealResult>> {
    return this.request((ack) => this.raw.emitCardReveal(mode, holdMs, ack));
  }

  cardRequestRepeat(): Promise<AckResult<CardRequestResult>> {
    return this.request((ack) => this.raw.emitCardRequestRepeat(ack));
  }

  /** Освобождает соединение при уходе со страницы. */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.statusHandlers.clear();
    this.errorHandlers.clear();
    this.raw.disconnect();
  }

  private setStatus(status: ConnectionStatus): void {
    if (this.status === status) {
      return;
    }
    this.status = status;
    for (const handler of this.statusHandlers) {
      handler(status);
    }
  }

  private request<T>(send: (ack: Ack<T>) => void): Promise<AckResult<T>> {
    if (!this.raw.connected) {
      return Promise.resolve({ ok: false, error: offlineError() });
    }
    return new Promise<AckResult<T>>((resolve) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) {
          return;
        }
        settled = true;
        resolve({ ok: false, error: timeoutError() });
      }, REQUEST_TIMEOUT_MS);

      send((result) => {
        if (settled) {
          return;
        }
        settled = true;
        clearTimeout(timer);
        resolve(result);
      });
    });
  }
}
