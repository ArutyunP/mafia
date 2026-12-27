import { afterEach, describe, expect, it } from 'vitest';
import type { Phase, Settings } from '@mafia/core';
import type {
  DefensePayload,
  NominationsPayload,
  RoleAssignedPayload,
  VoteResultPayload,
  VoteStatePayload,
} from '../src';
import type { TestClient, TestServer } from './helpers';
import {
  castVote,
  closeVote,
  closeClients,
  collectEvents,
  connectClient,
  dayNominate,
  expectError,
  hostNext,
  resumePlayer,
  setSettings,
  setupLobby,
  startGame,
  startTestServer,
  unwrap,
  waitForEvent,
} from './helpers';

const TIMING = {
  nightIntroMs: 60_000,
  mafiaMeetMs: 60_000,
  mafiaShotMs: 60_000,
  donCheckMs: 60_000,
  sheriffCheckMs: 60_000,
  doctorHealMs: 60_000,
  nightResolveMs: 60_000,
  voteMs: 60_000,
  defenseMs: 60_000,
  voteSpeechMs: 60_000,
};

interface Setup {
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
  roles: RoleAssignedPayload[];
}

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

async function startDay(options: {
  players?: number;
  settings?: Partial<Settings>;
  defenseMs?: number;
} = {}): Promise<Setup> {
  server = await startTestServer({
    gameTiming: { ...TIMING, ...(options.defenseMs === undefined ? {} : { defenseMs: options.defenseMs }) },
  });
  const lobby = await setupLobby(server, options.players ?? 5);
  sockets = [...lobby.sockets];
  await unwrap(setSettings(lobby.host, { votingMode: 'app', ...options.settings }));
  const assignments = lobby.players.map((player) => waitForEvent(player.client, 'role:assigned'));
  await unwrap(startGame(lobby.host));
  const roles = await Promise.all(assignments);
  // Ночь промахом → утро → день
  await advanceTo(lobby.host, 'morning');
  const day = await unwrap(hostNext(lobby.host));
  expect(day.phase).toBe('day');
  return {
    host: lobby.host,
    hostToken: lobby.hostToken,
    code: lobby.code,
    players: lobby.players,
    roles,
  };
}

async function advanceTo(host: TestClient, phase: Phase): Promise<void> {
  for (let guard = 0; guard < 16; guard += 1) {
    const payload = await unwrap(hostNext(host));
    if (payload.phase === phase) {
      return;
    }
    if (payload.phase === 'finished') {
      break;
    }
  }
  throw new Error(`Не дошли до фазы ${phase}`);
}

function seatByRole(setup: Setup, role: RoleAssignedPayload['role']): number {
  const index = setup.roles.findIndex((assigned) => assigned.role === role);
  if (index < 0) {
    throw new Error(`В составе нет роли ${role}`);
  }
  return setup.players[index]!.seat;
}

function clientBySeat(setup: Setup, seat: number): TestClient {
  const player = setup.players.find((item) => item.seat === seat);
  if (!player) {
    throw new Error(`Нет игрока на месте ${seat}`);
  }
  return player.client;
}

describe('выставление кандидатов и оправдания', () => {
  it('день: игрок выставляет кандидатов, ведущий видит список, голосование идёт только по выставленным', async () => {
    const setup = await startDay();
    const civilianSeat = seatByRole(setup, 'civilian');
    const otherSeats = setup.players
      .map((player) => player.seat)
      .filter((seat) => seat !== civilianSeat)
      .sort((left, right) => left - right);
    const voterSeat = otherSeats[0]!;
    const voter = clientBySeat(setup, voterSeat);
    const publicEvents = collectEvents(setup.host);

    // Выставление: до 2 кандидатов, список ведущего обновляется
    const hostNominationsPromise = waitForEvent(
      setup.host,
      'day:nominations',
      (payload) => payload.candidates.includes(civilianSeat),
    );
    const ownPromise = waitForEvent(
      voter,
      'day:nominations',
      (payload) => payload.candidates.includes(civilianSeat),
    );
    const ack = await unwrap(dayNominate(voter, [civilianSeat]));
    expect(ack.candidates).toEqual([civilianSeat]);
    expect(ack.you).toEqual([civilianSeat]);
    expect(ack.aliveSeats).toBeDefined();

    const hostNominations = await hostNominationsPromise;
    expect(hostNominations.nominations).toEqual([
      { voterSeat, targetSeats: [civilianSeat] },
    ]);
    expect(hostNominations.you).toBeUndefined();

    // Игроку приходит его личный выбор
    const own = await ownPromise;
    expect(own.you).toEqual([civilianSeat]);

    // Себя выставлять нельзя
    await expectError(dayNominate(voter, [voterSeat]), 'E_TARGET_INVALID');

    // День → оправдания выставленного
    const defenseEvent = waitForEvent(setup.host, 'day:defense');
    const defensePhase = await unwrap(hostNext(setup.host));
    expect(defensePhase.phase).toBe('defense');
    const defense: DefensePayload = await defenseEvent;
    expect(defense).toMatchObject({
      candidates: [civilianSeat],
      speakerSeat: civilianSeat,
      speakerIndex: 0,
      total: 1,
    });
    expect(defense.durationSec).toBe(60);

    // Оправдание → голосование только по выставленному
    const voteStatePromise = waitForEvent(
      setup.host,
      'vote:state',
      (payload) => payload.roundNo === 1,
    );
    const votePhase = await unwrap(hostNext(setup.host));
    expect(votePhase.phase).toBe('vote');
    const voteState: VoteStatePayload = await voteStatePromise;
    expect(voteState.candidates).toEqual([civilianSeat]);
    expect(voteState.revote).toBe(false);

    // Голосовать можно только по выставленному
    await expectError(castVote(clientBySeat(setup, otherSeats[1]!), 1, voterSeat), 'E_TARGET_INVALID');

    // Все живые, кроме кандидата, голосуют против него → изгнание, затем последнее слово
    const resultPromise = waitForEvent(voter, 'vote:result');
    for (const seat of setup.players.map((player) => player.seat)) {
      if (seat === civilianSeat) {
        await unwrap(castVote(clientBySeat(setup, seat), 1, null, true));
      } else {
        await unwrap(castVote(clientBySeat(setup, seat), 1, civilianSeat));
      }
    }
    const result: VoteResultPayload = await unwrap(closeVote(setup.host, 1));
    expect(result.eliminatedSeat).toBe(civilianSeat);
    expect(result.lastWord).toBe(true);
    const broadcast = await resultPromise;
    expect(broadcast.lastWord).toBe(true);
    expect(publicEvents.some((item) => item.event === 'day:defense')).toBe(true);
  });

  it('реконнект в дне возвращает выставления и личный выбор игрока', async () => {
    const setup = await startDay();
    const [voterSeat, targetSeat] = setup.players
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    const voter = clientBySeat(setup, voterSeat!);
    await unwrap(dayNominate(voter, [targetSeat!]));

    // Разрыв и восстановление сессии игрока
    voter.close();
    const reconnected = await connectClient(server!.url, setup.players.find((p) => p.seat === voterSeat)!.token);
    sockets.push(reconnected);
    const restored = waitForEvent(
      reconnected,
      'day:nominations',
      (payload: NominationsPayload) => payload.candidates.includes(targetSeat!),
    );
    await unwrap(resumePlayer(reconnected));
    const payload = await restored;
    expect(payload.candidates).toEqual([targetSeat]);
    expect(payload.you).toEqual([targetSeat]);
  });

  it('реконнект ведущего в оправданиях возвращает день:defense', async () => {
    const setup = await startDay();
    const [voterSeat, targetSeat] = setup.players
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    await unwrap(dayNominate(clientBySeat(setup, voterSeat!), [targetSeat!]));
    await unwrap(hostNext(setup.host)); // defense

    setup.host.close();
    const host = await connectClient(server!.url, setup.hostToken);
    sockets.push(host);
    const restored = waitForEvent(host, 'day:defense');
    await unwrap(host.timeout(5000).emitWithAck('host:resume'));
    const defense = await restored;
    expect(defense).toMatchObject({
      candidates: [targetSeat],
      speakerSeat: targetSeat,
      speakerIndex: 0,
      total: 1,
    });
  });

  it('таймер оправдания автоматически передаёт слово и закрывает оправдания', async () => {
    const setup = await startDay({ defenseMs: 80 });
    const [voterSeat, targetSeat] = setup.players
      .map((player) => player.seat)
      .sort((left, right) => left - right);
    await unwrap(dayNominate(clientBySeat(setup, voterSeat!), [targetSeat!]));

    const voteState = waitForEvent(setup.host, 'vote:state', (payload) => payload.roundNo === 1);
    const votePhase = waitForEvent(setup.host, 'phase:changed', (payload) => payload.phase === 'vote');
    const defensePhase = await unwrap(hostNext(setup.host)); // day → defense
    expect(defensePhase.phase).toBe('defense');

    // Таймер оправдания сам открывает голосование по выставленному.
    const phase = await votePhase;
    expect(phase.phase).toBe('vote');
    const state = await voteState;
    expect(state.candidates).toEqual([targetSeat]);
  });

  it('без выставленных день сразу переходит в голосование по всем живым', async () => {
    const setup = await startDay();
    const voteState = waitForEvent(setup.host, 'vote:state', (payload) => payload.roundNo === 1);
    const phase = await unwrap(hostNext(setup.host));
    expect(phase.phase).toBe('vote');
    const state = await voteState;
    expect(state.candidates).toBeNull();
    expect(state.revote).toBe(false);
  });
});
