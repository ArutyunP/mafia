import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { io, type Socket } from 'socket.io-client';
import { expect } from 'vitest';
import type { Composition, Settings } from '@mafia/core';
import {
  createMafiaServer,
  DEFAULT_LIMITS,
  type CreateServerOptions,
  type LimitSettings,
  type MafiaServerHandle,
} from '../src';
import type {
  AckResult,
  ActionAcceptedPayload,
  CardRequestResult,
  CardRevealResult,
  CardViewMode,
  CardViewsPayload,
  ClientToServerEvents,
  ErrorPayload,
  GameStartedPayload,
  HostVoteBallot,
  JoinedPayload,
  LeavePayload,
  NominationsPayload,
  PhaseChangedPayload,
  ResumePlayerPayload,
  RoomCreatedPayload,
  RoomStatePayload,
  ServerToClientEvents,
  VoteCastPayload,
  VoteResultPayload,
} from '../src';

export type TestClient = Socket<ServerToClientEvents, ClientToServerEvents>;

export function testLimits(overrides: Partial<LimitSettings> = {}): LimitSettings {
  return {
    ...DEFAULT_LIMITS,
    roomCreatePerMinute: 1000,
    roomsPerIp: 1000,
    joinPerIpPerMinute: 1000,
    joinPerSocketPerMinute: 1000,
    ...overrides,
  };
}

export interface TestServer {
  handle: MafiaServerHandle;
  url: string;
  port: number;
  close(options?: { keepDatabase?: boolean }): Promise<void>;
}

export interface TestServerOptions extends Omit<CreateServerOptions, 'dbPath'> {
  dbPath?: string;
}

/** Поднимает сервер на случайном порту с временной БД. */
export async function startTestServer(options: TestServerOptions = {}): Promise<TestServer> {
  const temporaryDirectory = options.dbPath ? null : mkdtempSync(join(tmpdir(), 'mafia-test-'));
  const dbPath = options.dbPath ?? join(temporaryDirectory!, 'test.db');
  const handle = await createMafiaServer({
    port: 0,
    dbPath,
    staticDir: null,
    trustProxy: true,
    roomCreateEnabled: true,
    disableBackgroundJobs: true,
    limits: testLimits(),
    // По умолчанию в тестах ссылка относительная; LAN-адрес проверяется отдельным тестом.
    lanAddress: null,
    ...options,
    gameTiming: { nightRoleMinFraction: 0, ...options.gameTiming },
  });
  const port = await handle.listen(0);
  const url = `http://127.0.0.1:${port}`;

  return {
    handle,
    url,
    port,
    async close(closeOptions = {}) {
      await handle.close();
      if (temporaryDirectory && !closeOptions.keepDatabase) {
        rmSync(temporaryDirectory, { recursive: true, force: true });
      }
    },
  };
}

export function connectClient(url: string, token?: string): Promise<TestClient> {
  const socket = createClientSocket(url, token);
  return waitForConnect(socket).then(() => socket).catch((error: unknown) => {
    socket.close();
    throw error;
  });
}

export function createClientSocket(url: string, token?: string): TestClient {
  return io(url, {
    transports: ['websocket'],
    forceNew: true,
    reconnection: false,
    auth: token ? { token } : {},
  });
}

export function waitForConnect(socket: TestClient, timeoutMs = 5000): Promise<void> {
  if (socket.connected) {
    return Promise.resolve();
  }
  const raw = socket as unknown as RawEmitter;
  return new Promise((resolve, reject) => {
    const handler = (): void => {
      clearTimeout(timer);
      raw.off('connect', handler);
      resolve();
    };
    const timer = setTimeout(() => {
      raw.off('connect', handler);
      reject(new Error('Не удалось подключиться к тестовому серверу'));
    }, timeoutMs);
    raw.on('connect', handler);
  });
}

export function waitForDisconnect(socket: TestClient, timeoutMs = 5000): Promise<void> {
  const raw = socket as unknown as RawEmitter;
  return new Promise((resolve, reject) => {
    const handler = (): void => {
      clearTimeout(timer);
      raw.off('disconnect', handler);
      resolve();
    };
    const timer = setTimeout(() => {
      raw.off('disconnect', handler);
      reject(new Error('Сокет не был отключён'));
    }, timeoutMs);
    raw.on('disconnect', handler);
  });
}

export function closeClients(clients: readonly TestClient[]): void {
  for (const client of clients) {
    client.close();
  }
}

type EventPayload<K extends keyof ServerToClientEvents> = Parameters<ServerToClientEvents[K]>[0];

interface RawEmitter {
  on(event: string, listener: (payload: unknown) => void): void;
  off(event: string, listener: (payload: unknown) => void): void;
  onAny(listener: (event: string, ...args: unknown[]) => void): void;
}

export function waitForEvent<K extends keyof ServerToClientEvents>(
  socket: TestClient,
  event: K,
  predicate?: (payload: EventPayload<K>) => boolean,
  timeoutMs = 5000,
): Promise<EventPayload<K>> {
  const raw = socket as unknown as RawEmitter;
  return new Promise((resolve, reject) => {
    const handler = (payload: unknown): void => {
      const typed = payload as EventPayload<K>;
      if (predicate && !predicate(typed)) {
        return;
      }
      clearTimeout(timer);
      raw.off(event, handler);
      resolve(typed);
    };
    const timer = setTimeout(() => {
      raw.off(event, handler);
      reject(new Error(`Не дождались события ${String(event)}`));
    }, timeoutMs);
    raw.on(event, handler);
  });
}

export interface CollectedEvent {
  event: string;
  payload: unknown;
}

/** Запоминает все события сокета — для проверок приватности (AC-02). */
export function collectEvents(socket: TestClient): CollectedEvent[] {
  const events: CollectedEvent[] = [];
  (socket as unknown as RawEmitter).onAny((event, ...args) => {
    events.push({ event, payload: args[0] });
  });
  return events;
}

export class RequestError extends Error {
  readonly code: string;
  readonly details?: string[];

  constructor(error: ErrorPayload) {
    super(error.message);
    this.name = 'RequestError';
    this.code = error.code;
    this.details = error.details;
  }
}

export async function unwrap<T>(result: AckResult<T> | Promise<AckResult<T>>): Promise<T> {
  const response = await result;
  if (!response.ok) {
    throw new RequestError(response.error);
  }
  return response.data;
}

/** Проверяет, что запрос отклонён с ожидаемым кодом, и возвращает payload ошибки. */
export async function expectError(
  result: Promise<AckResult<unknown>>,
  code: string,
): Promise<ErrorPayload> {
  const response = await result;
  if (response.ok) {
    throw new Error(`Ожидалась ошибка ${code}, запрос выполнен успешно`);
  }
  expect(response.error.code).toBe(code);
  return response.error;
}

export function createRoom(client: TestClient): Promise<AckResult<RoomCreatedPayload>> {
  return client.timeout(5000).emitWithAck('host:create');
}

export function joinRoom(
  client: TestClient,
  code: string,
  nick: string,
): Promise<AckResult<JoinedPayload>> {
  return client.timeout(5000).emitWithAck('room:join', { code, nick });
}

export function roomState(client: TestClient): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('room:state');
}

export function startGame(client: TestClient): Promise<AckResult<GameStartedPayload>> {
  return client.timeout(5000).emitWithAck('host:start');
}

/** `host:new_game`: подтвердить итоги и вернуться в лобби (шаг 9). */
export function newGame(client: TestClient): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:new_game');
}

export function kickPlayer(client: TestClient, playerId: string): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:kick', { playerId });
}

export function reorderPlayers(
  client: TestClient,
  order: readonly string[],
): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:reorder', { order: [...order] });
}

export function setComposition(
  client: TestClient,
  composition: Composition,
): Promise<AckResult<{ state: RoomStatePayload; warnings: string[] }>> {
  return client.timeout(5000).emitWithAck('host:set_composition', composition);
}

export function setSettings(
  client: TestClient,
  patch: Partial<Settings>,
): Promise<AckResult<RoomStatePayload>> {
  return client.timeout(5000).emitWithAck('host:set_settings', { patch });
}

export function leaveRoom(client: TestClient): Promise<AckResult<LeavePayload>> {
  return client.timeout(5000).emitWithAck('room:leave');
}

export function resumePlayer(client: TestClient): Promise<AckResult<ResumePlayerPayload>> {
  return client.timeout(5000).emitWithAck('player:resume');
}

export function resumeHost(
  client: TestClient,
): Promise<AckResult<{ state: RoomStatePayload; joinUrl: string }>> {
  return client.timeout(5000).emitWithAck('host:resume');
}

export function hostNext(client: TestClient): Promise<AckResult<PhaseChangedPayload>> {
  return client.timeout(5000).emitWithAck('host:next');
}

/** Итог голосования ведущего: все бюллетени тура одной командой (H-6). */
export function submitHostVote(
  client: TestClient,
  roundNo: number,
  votes: readonly HostVoteBallot[],
): Promise<AckResult<VoteResultPayload>> {
  return client.timeout(5000).emitWithAck('host:vote_result', { roundNo, votes: [...votes] });
}

export function castVote(
  client: TestClient,
  roundNo: number,
  targetSeat: number | null,
  abstain = targetSeat === null,
): Promise<AckResult<VoteCastPayload>> {
  return client.timeout(5000).emitWithAck('vote:cast', { roundNo, targetSeat, abstain });
}

export function closeVote(
  client: TestClient,
  roundNo: number,
): Promise<AckResult<VoteResultPayload>> {
  return client.timeout(5000).emitWithAck('vote:close', { roundNo });
}

/** Выставление кандидатов в дне (`day:nominate`). */
export function dayNominate(
  client: TestClient,
  targetSeats: readonly number[],
): Promise<AckResult<NominationsPayload>> {
  return client.timeout(5000).emitWithAck('day:nominate', { targetSeats: [...targetSeats] });
}

export function submitNightAction(
  client: TestClient,
  targetSeat: number | null,
  phaseId?: string,
): Promise<AckResult<ActionAcceptedPayload>> {
  return client.timeout(5000).emitWithAck('action:submit', { targetSeat, phaseId });
}

export function revealCard(
  client: TestClient,
  mode: CardViewMode,
  holdMs: number,
): Promise<AckResult<CardRevealResult>> {
  return client.timeout(5000).emitWithAck('card:reveal', { mode, holdMs });
}

export function requestRepeat(client: TestClient): Promise<AckResult<CardRequestResult>> {
  return client.timeout(5000).emitWithAck('card:request_repeat');
}

export function grantRepeat(
  client: TestClient,
  playerId: string,
): Promise<AckResult<CardViewsPayload>> {
  return client.timeout(5000).emitWithAck('host:card_grant', { playerId });
}

export function denyRepeat(
  client: TestClient,
  playerId: string,
): Promise<AckResult<CardViewsPayload>> {
  return client.timeout(5000).emitWithAck('host:card_deny', { playerId });
}

/** Создаёт комнату и N игроков; возвращает всё нужное для сценария. */
export async function setupLobby(
  server: TestServer,
  playerCount: number,
): Promise<{
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
  sockets: TestClient[];
  cleanup: () => void;
}> {
  const host = await connectClient(server.url);
  const created = await unwrap(createRoom(host));
  // Тесты шагов 2–5 написаны под голосование с пульта ведущего; app-сценарии выставляют режим явно.
  await unwrap(setSettings(host, { votingMode: 'host' }));
  const players: Array<{ client: TestClient; token: string; playerId: string; seat: number }> = [];

  for (let index = 1; index <= playerCount; index += 1) {
    const client = await connectClient(server.url);
    const joined = await unwrap(joinRoom(client, created.code, `Игрок ${index}`));
    if (!joined.state.me) {
      throw new Error('Сервер не вернул место игрока');
    }
    players.push({
      client,
      token: joined.playerToken,
      playerId: joined.state.me.id,
      seat: joined.state.me.seat ?? index,
    });
  }

  const sockets: TestClient[] = [host, ...players.map((item) => item.client)];
  return {
    host,
    hostToken: created.hostToken,
    code: created.code,
    players,
    sockets,
    cleanup: () => closeClients(sockets),
  };
}
