import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Composition, Phase, Role } from '@mafia/core';
import type {
  NickStatsPayload,
  RoomSummaryPayload,
  VoteResultPayload,
} from '../src';
import { runTtl } from '../src/db/ttl.js';
import type { TestClient, TestServer } from './helpers';
import type { CollectedEvent } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  hostNext,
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

interface FinishedGame {
  host: TestClient;
  code: string;
  roles: Array<{ seat: number; nick: string; role: Role }>;
  mafiaSeat: number;
  events: CollectedEvent[];
}

/** Быстрая партия до победы города: мафию изгоняют первым же голосованием. */
async function playCityWin(dbPath?: string): Promise<FinishedGame> {
  server = await startTestServer({ gameTiming: TIMING, ...(dbPath ? { dbPath } : {}) });
  const lobby = await setupLobby(server, 5);
  sockets = [...lobby.sockets];
  const events = collectEvents(lobby.host);
  await unwrap(setComposition(lobby.host, COMPOSITION));
  const assignments = lobby.players.map((player) => waitForEvent(player.client, 'role:assigned'));
  await unwrap(startGame(lobby.host));
  const assigned = await Promise.all(assignments);
  const roles = assigned.map((payload, index) => ({
    seat: lobby.players[index]!.seat,
    nick: `Игрок ${index + 1}`,
    role: payload.role,
  }));
  const mafiaSeat = roles.find((entry) => entry.role === 'mafia')!.seat;
  const seats = roles.map((entry) => entry.seat);

  let phase: Phase = 'dealing';
  for (let step = 0; step < 24 && phase !== 'morning'; step += 1) {
    phase = (await unwrap(hostNext(lobby.host))).phase;
  }
  expect(phase).toBe('morning');
  await unwrap(hostNext(lobby.host)); // день
  const voteState = waitForEvent(lobby.host, 'vote:state', (payload) => payload.roundNo === 1);
  await unwrap(hostNext(lobby.host)); // голосование
  await voteState;
  await unwrap<VoteResultPayload>(
    submitHostVote(
      lobby.host,
      1,
      seats.map((seat) => ({
        voterSeat: seat,
        targetSeat: seat === mafiaSeat ? null : mafiaSeat,
      })),
    ),
  );
  return { host: lobby.host, code: lobby.code, roles, mafiaSeat, events };
}

async function summaryOf(baseUrl: string, code: string): Promise<RoomSummaryPayload> {
  const response = await fetch(`${baseUrl}/api/games/${code}/summary`);
  expect(response.status).toBe(200);
  return (await response.json()) as RoomSummaryPayload;
}

describe('статистика партии (шаг 8)', () => {
  it('сохраняет итоги, роли и победы игроков в истории комнаты', async () => {
    // Arrange
    const game = await playCityWin();

    // Act
    const summary = await summaryOf(server!.url, game.code);

    // Assert
    expect(summary.code).toBe(game.code);
    expect(summary.games).toHaveLength(1);
    const saved = summary.games[0]!;
    expect(saved.number).toBe(1);
    expect(saved.winner).toBe('city');
    expect(saved.durationSec).toBeGreaterThanOrEqual(0);
    expect(saved.roles).toHaveLength(5);
    const mafia = saved.roles.find((player) => player.role === 'mafia');
    expect(mafia?.seat).toBe(game.mafiaSeat);
    expect(mafia?.alive).toBe(false);
    expect(mafia?.win).toBe(false);
    expect(saved.roles.filter((player) => player.win)).toHaveLength(4);
  });

  it('агрегат по нику считает игры, победы и сторону; ник нормализуется', async () => {
    // Arrange
    const game = await playCityWin();

    // Act
    const summary = await summaryOf(server!.url, game.code);
    const mafiaNick = summary.games[0]!.roles.find((player) => player.role === 'mafia')!.nick;
    const response = await fetch(
      `${server!.url}/api/nick/${encodeURIComponent(mafiaNick.toUpperCase())}/stats`,
    );
    const stats = (await response.json()) as NickStatsPayload;

    // Assert
    expect(response.status).toBe(200);
    expect(stats.nick).toBe(mafiaNick.toLowerCase());
    expect(stats.games).toBe(1);
    expect(stats.wins).toBe(0);
    expect(stats.asMafia).toBe(1);
    expect(stats.asCity).toBe(0);
    expect(summary.nicks.some((item) => item.nick === mafiaNick)).toBe(true);
  });

  it('возвращает нули для незнакомого ника и 404 для неизвестной комнаты', async () => {
    // Arrange
    server = await startTestServer({ gameTiming: TIMING });

    // Act
    const nickResponse = await fetch(`${server.url}/api/nick/Новый/stats`);
    const nick = (await nickResponse.json()) as NickStatsPayload;
    const roomResponse = await fetch(`${server.url}/api/games/ZZZZZZ/summary`);

    // Assert
    expect(nickResponse.status).toBe(200);
    expect(nick).toMatchObject({ games: 0, wins: 0, asMafia: 0, asCity: 0 });
    expect(roomResponse.status).toBe(404);
  });

  it('после рестарта сервера итоги доступны по коду комнаты (AC-16)', async () => {
    // Arrange
    const directory = mkdtempSync(join(tmpdir(), 'mafia-stats-'));
    const dbPath = join(directory, 'mafia.db');
    const game = await playCityWin(dbPath);
    const before = await summaryOf(server!.url, game.code);
    closeClients(sockets);
    sockets = [];
    await server!.close();
    server = null;

    // Act
    server = await startTestServer({ gameTiming: TIMING, dbPath });
    const after = await summaryOf(server.url, game.code);

    // Assert
    expect(after).toEqual(before);
    await server.close();
    server = null;
    rmSync(directory, { recursive: true, force: true });
  });

  it('TTL удаляет старые партии и ники, не трогая свежие', async () => {
    // Arrange
    const game = await playCityWin();
    const cleanup = runTtl(
      server!.handle.db,
      { roomTtlHours: 24, gameTtlDays: 30, nickStatTtlDays: 180 },
      Date.now() + 31 * 24 * 60 * 60 * 1000,
    );

    // Act
    const summary = await summaryOf(server!.url, game.code);
    const nickResponse = await fetch(`${server!.url}/api/nick/Игрок%201/stats`);
    const nick = (await nickResponse.json()) as NickStatsPayload;

    // Assert
    expect(cleanup.games).toBe(1);
    expect(cleanup.nickStats).toBe(0);
    expect(summary.games).toEqual([]);
    expect(summary.nicks).toEqual([]);
    expect(nick.games).toBe(1);
  });

  it('статистика по сокету не требует сессии и отдаёт тот же итог', async () => {
    // Arrange
    const game = await playCityWin();
    const stranger = await connectClient(server!.url);
    sockets.push(stranger);

    // Act
    const summary = await unwrap<RoomSummaryPayload>(
      stranger.timeout(5000).emitWithAck('stats:game', { code: game.code }),
    );
    const nick = await unwrap<NickStatsPayload>(
      stranger.timeout(5000).emitWithAck('stats:nick', { nick: 'игрок 1' }),
    );

    // Assert
    expect(summary.games).toHaveLength(1);
    expect(nick.nick).toBe('игрок 1');
    expect(nick.games).toBe(1);
  });

  it('не рассылает события статистики в комнату', async () => {
    // Arrange
    const game = await playCityWin();

    // Act
    await summaryOf(server!.url, game.code);

    // Assert
    expect(game.events.some((event) => event.event === 'vote:result')).toBe(true);
    expect(game.events.some((event) => event.event.startsWith('stats:'))).toBe(false);
  });
});
