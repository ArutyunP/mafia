import { afterEach, describe, expect, it } from 'vitest';
import type { Phase, Settings } from '@mafia/core';
import type { DayTimerPayload, PhaseChangedPayload } from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  closeClients,
  collectEvents,
  connectClient,
  expectError,
  hostNext,
  resumeHost,
  setSettings,
  setupLobby,
  startGame,
  startTestServer,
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

let server: TestServer | null = null;
let sockets: TestClient[] = [];
let lobbyCleanup: (() => void) | null = null;

afterEach(async () => {
  lobbyCleanup?.();
  lobbyCleanup = null;
  closeClients(sockets);
  sockets = [];
  if (server) {
    await server.close();
    server = null;
  }
});

function startDayTimer(client: TestClient, playerId: string | null = null) {
  return client.timeout(5000).emitWithAck('day:timer:start', { playerId });
}

function stopDayTimer(client: TestClient) {
  return client.timeout(5000).emitWithAck('day:timer:stop');
}

async function setupDay(settings: Partial<Settings> = {}): Promise<{
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
}> {
  server = await startTestServer({ gameTiming: TIMING });
  const lobby = await setupLobby(server, 6);
  sockets = lobby.sockets;
  lobbyCleanup = lobby.cleanup;
  if (Object.keys(settings).length > 0) {
    await unwrap(setSettings(lobby.host, settings));
  }
  await unwrap(startGame(lobby.host));
  let phase: Phase = 'dealing';
  for (let step = 0; step < 20 && phase !== 'day'; step += 1) {
    const payload = await unwrap<PhaseChangedPayload>(hostNext(lobby.host));
    phase = payload.phase;
  }
  expect(phase).toBe('day');
  return {
    host: lobby.host,
    hostToken: lobby.hostToken,
    code: lobby.code,
    players: lobby.players,
  };
}

describe('Таймер речи', () => {
  it('ведущий запускает таймер, игроки видят только номер говорящего', async () => {
    // Arrange
    const { host, players } = await setupDay({ dayTimerSec: 30 });
    const playerEvents = collectEvents(players[0]!.client);

    // Act
    const timer = await unwrap<DayTimerPayload>(startDayTimer(host));
    const speaker = await waitForEvent(players[0]!.client, 'day:speaker');

    // Assert
    expect(timer.speakerSeat).toBe(1);
    expect(timer.durationSec).toBe(30);
    expect(timer.paused).toBe(false);
    expect(timer.expired).toBe(false);
    expect(speaker.speakerSeat).toBe(1);
    expect(playerEvents.some((event) => event.event === 'day:timer')).toBe(false);
  });

  it('«следующий» передаёт слово по возрастанию мест', async () => {
    // Arrange
    const { host } = await setupDay({ dayTimerSec: 45 });
    await unwrap(startDayTimer(host));

    // Act
    const second = await unwrap<DayTimerPayload>(startDayTimer(host));
    const third = await unwrap<DayTimerPayload>(startDayTimer(host));

    // Assert
    expect(second.speakerSeat).toBe(2);
    expect(third.speakerSeat).toBe(3);
  });

  it('говорящего можно выбрать вручную, «стоп» снимает таймер', async () => {
    // Arrange
    const { host, players } = await setupDay({ dayTimerSec: 20 });
    const started = waitForEvent(host, 'day:timer');

    // Act
    const timer = await unwrap<DayTimerPayload>(startDayTimer(host, players[3]!.playerId));
    const hostTimer = await started;
    const stopped = await unwrap(stopDayTimer(host));

    // Assert
    expect(timer.speakerSeat).toBe(4);
    expect(hostTimer.speakerSeat).toBe(4);
    expect(stopped).toBeNull();
  });

  it('игрок не может управлять таймером', async () => {
    // Arrange
    const { players } = await setupDay({ dayTimerSec: 30 });

    // Act
    const result = await expectError(
      players[0]!.client.timeout(5000).emitWithAck('day:timer:start', { playerId: null }),
      'E_FORBIDDEN',
    );

    // Assert
    expect(result.code).toBe('E_FORBIDDEN');
  });

  it('при dayTimerSec=0 запуск отклоняется', async () => {
    // Arrange
    const { host } = await setupDay({ dayTimerSec: 0 });

    // Act
    const result = await expectError(startDayTimer(host), 'E_SETTINGS_INVALID');

    // Assert
    expect(result.code).toBe('E_SETTINGS_INVALID');
  });

  it('по истечении сервер помечает таймер истёкшим ровно один раз', async () => {
    // Arrange
    const { host } = await setupDay({ dayTimerSec: 1 });
    const expired = waitForEvent(host, 'day:timer', (payload) => payload.expired, 5000);

    // Act
    await unwrap(startDayTimer(host));
    const payload = await expired;

    // Assert
    expect(payload.speakerSeat).toBe(1);
    expect(payload.expired).toBe(true);
  });

  it('после переподключения ведущего таймер восстанавливается', async () => {
    // Arrange
    const { host, hostToken } = await setupDay({ dayTimerSec: 40 });
    await unwrap(startDayTimer(host));
    host.close();

    // Act
    const reconnected = await connectClient(server!.url, hostToken);
    sockets.push(reconnected);
    const timerPromise = waitForEvent(
      reconnected,
      'day:timer',
      (payload) => payload.speakerSeat !== null,
      3000,
    );
    const state = await unwrap(resumeHost(reconnected));
    const timer = await timerPromise;

    // Assert
    expect(state.state.game?.phase).toBe('day');
    expect(timer.speakerSeat).toBe(1);
    expect(timer.durationSec).toBe(40);
  });
});
