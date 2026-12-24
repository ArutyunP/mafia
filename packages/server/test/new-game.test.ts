import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Composition, Phase, Role } from '@mafia/core';
import type { GameFinishedPayload, RoomSummaryPayload } from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  expectError,
  hostNext,
  newGame,
  resumeHost,
  resumePlayer,
  setComposition,
  setupLobby,
  startGame,
  startTestServer,
  submitHostVote,
  unwrap,
  waitForEvent,
} from './helpers';

const TIMING = {
  nightIntroMs: 120_000,
  mafiaMeetMs: 120_000,
  mafiaShotMs: 120_000,
  donCheckMs: 120_000,
  sheriffCheckMs: 120_000,
  doctorHealMs: 120_000,
  nightResolveMs: 120_000,
  voteMs: 120_000,
};

const COMPOSITION: Composition = { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 };

let server: TestServer | null = null;
let sockets: TestClient[] = [];

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  if (server) {
    await server.close();
    server = null;
  }
});

interface Lobby {
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
  sockets: TestClient[];
}

/** Партия до победы города: мафию изгоняют первым голосованием. */
async function playCityWin(
  lobby: Lobby,
): Promise<{ finished: GameFinishedPayload; roles: Array<{ seat: number; role: Role }> }> {
  const assignments = lobby.players.map((player) => waitForEvent(player.client, 'role:assigned'));
  await unwrap(startGame(lobby.host));
  const assigned = await Promise.all(assignments);
  const roles = assigned.map((payload, index) => ({
    seat: lobby.players[index]!.seat,
    role: payload.role,
  }));
  const mafiaSeat = roles.find((entry) => entry.role === 'mafia')!.seat;

  let phase: Phase = 'dealing';
  for (let step = 0; step < 24 && phase !== 'morning'; step += 1) {
    phase = (await unwrap(hostNext(lobby.host))).phase;
  }
  expect(phase).toBe('morning');
  await unwrap(hostNext(lobby.host)); // день
  const voteState = waitForEvent(lobby.host, 'vote:state', (payload) => payload.roundNo === 1);
  await unwrap(hostNext(lobby.host)); // голосование
  await voteState;

  const finishedEvent = waitForEvent(lobby.host, 'game:finished');
  await unwrap(
    submitHostVote(
      lobby.host,
      1,
      lobby.players.map((player) => ({
        voterSeat: player.seat,
        targetSeat: player.seat === mafiaSeat ? null : mafiaSeat,
      })),
    ),
  );
  return { finished: await finishedEvent, roles };
}

async function preparedLobby(): Promise<Lobby> {
  server = await startTestServer({ gameTiming: TIMING });
  const lobby = await setupLobby(server, 5);
  sockets = [...lobby.sockets];
  await unwrap(setComposition(lobby.host, COMPOSITION));
  return lobby;
}

async function summaryOf(baseUrl: string, code: string): Promise<RoomSummaryPayload> {
  const response = await fetch(`${baseUrl}/api/games/${code}/summary`);
  expect(response.status).toBe(200);
  return (await response.json()) as RoomSummaryPayload;
}

describe('новая партия в комнате (шаг 9)', () => {
  it('возвращает в лобби, сохраняет места и сбрасывает роль игрока', async () => {
    // Arrange
    const lobby = await preparedLobby();
    const seatsBefore = lobby.players.map((player) => player.seat);
    const { finished } = await playCityWin(lobby);
    const playerNew = waitForEvent(lobby.players[0]!.client, 'game:new');
    const playerState = waitForEvent(
      lobby.players[0]!.client,
      'room:state',
      (payload) => payload.game === null,
    );

    // Act
    const state = await unwrap(newGame(lobby.host));
    await playerNew;
    const stateForPlayer = await playerState;

    // Assert
    expect(finished.winner).toBe('city');
    expect(state.game).toBeNull();
    expect(state.status).toBe('open');
    expect(state.players.map((player) => player.seat)).toEqual(seatsBefore);
    expect(stateForPlayer.players.map((player) => player.seat)).toEqual(seatsBefore);

    const resumedClient = await connectClient(server!.url, lobby.players[0]!.token);
    sockets.push(resumedClient);
    const resumed = await unwrap(resumePlayer(resumedClient));
    expect(resumed.state.game).toBeNull();
    expect(resumed.role).toBeNull();
    expect(resumed.card).toBeNull();
    expect(resumed.eliminated).toBeNull();
  });

  it('следующий старт сохраняет места и выдаёт новые роли', async () => {
    // Arrange
    const lobby = await preparedLobby();
    const seatsBefore = lobby.players.map((player) => player.seat);
    const { finished } = await playCityWin(lobby);
    await unwrap(newGame(lobby.host));
    const assignments = lobby.players.map((player) => waitForEvent(player.client, 'role:assigned'));

    // Act
    const started = await unwrap(startGame(lobby.host));
    const assigned = await Promise.all(assignments);

    // Assert
    expect(started.gameId).not.toBe(finished.gameId);
    expect(started.players.map((player) => player.seat)).toEqual(seatsBefore);
    expect(assigned.map((payload) => payload.role).sort()).toEqual(
      ['civilian', 'civilian', 'doctor', 'mafia', 'sheriff'].sort(),
    );
  });

  it('повторный вызов и игрок получают отказ', async () => {
    // Arrange
    const lobby = await preparedLobby();
    await playCityWin(lobby);
    await unwrap(newGame(lobby.host));

    // Act + Assert
    await expectError(newGame(lobby.host), 'E_STATE_INVALID');
    await expectError(newGame(lobby.players[0]!.client), 'E_FORBIDDEN');
  });

  it('до завершения партии новой игры нет', async () => {
    // Arrange
    const lobby = await preparedLobby();
    await unwrap(startGame(lobby.host));

    // Act + Assert
    await expectError(newGame(lobby.host), 'E_GAME_STARTED');
  });

  it('история и агрегат комнаты после новой партии не теряются', async () => {
    // Arrange
    const lobby = await preparedLobby();
    await playCityWin(lobby);

    // Act
    await unwrap(newGame(lobby.host));
    const summary = await summaryOf(server!.url, lobby.code);

    // Assert
    expect(summary.games).toHaveLength(1);
    expect(summary.games[0]!.winner).toBe('city');
    expect(summary.nicks).toHaveLength(5);
  });

  it('после рестарта сервера финал не всплывает (AC-16)', async () => {
    // Arrange
    const directory = mkdtempSync(join(tmpdir(), 'mafia-new-game-'));
    const dbPath = join(directory, 'mafia.db');
    server = await startTestServer({ gameTiming: TIMING, dbPath });
    const lobby = await setupLobby(server, 5);
    sockets = [...lobby.sockets];
    await unwrap(setComposition(lobby.host, COMPOSITION));
    await playCityWin(lobby);
    const before = await summaryOf(server.url, lobby.code);
    await unwrap(newGame(lobby.host));
    await server.close({ keepDatabase: true });
    server = null;

    // Act
    server = await startTestServer({ gameTiming: TIMING, dbPath });
    const host = await connectClient(server.url, lobby.hostToken);
    sockets.push(host);
    const events = collectEvents(host);
    const resumed = await unwrap(resumeHost(host));

    // Assert
    expect(resumed.state.game).toBeNull();
    expect(events.some((event) => event.event === 'game:finished')).toBe(false);
    expect(events.some((event) => event.event === 'room:state')).toBe(true);
    const after = await summaryOf(server.url, lobby.code);
    expect(after).toEqual(before);
    await server.close();
    server = null;
    rmSync(directory, { recursive: true, force: true });
  });
});
