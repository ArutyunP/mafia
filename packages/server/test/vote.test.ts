import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Composition, Phase, Settings } from '@mafia/core';
import type {
  GameFinishedPayload,
  HostVoteBallot,
  PhaseChangedPayload,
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
  expectError,
  hostNext,
  resumeHost,
  resumePlayer,
  setComposition,
  setSettings,
  setupLobby,
  startGame,
  startTestServer,
  submitHostVote,
  unwrap,
  waitForEvent,
} from './helpers';

interface Lobby {
  host: TestClient;
  hostToken: string;
  code: string;
  players: Array<{ client: TestClient; token: string; playerId: string; seat: number }>;
  sockets: TestClient[];
  cleanup: () => void;
}

interface VoteSetup {
  lobby: Lobby;
  roles: RoleAssignedPayload[];
}

const TIMING = {
  nightIntroMs: 60_000,
  mafiaMeetMs: 60_000,
  mafiaShotMs: 60_000,
  donCheckMs: 60_000,
  sheriffCheckMs: 60_000,
  doctorHealMs: 60_000,
  nightResolveMs: 60_000,
  voteMs: 60_000,
};

let server: TestServer | null = null;
let sockets: TestClient[] = [];
let temporaryDirectory: string | null = null;

afterEach(async () => {
  closeClients(sockets);
  sockets = [];
  if (server) {
    await server.close({ keepDatabase: temporaryDirectory !== null });
    server = null;
  }
  if (temporaryDirectory) {
    rmSync(temporaryDirectory, { recursive: true, force: true });
    temporaryDirectory = null;
  }
});

function databasePath(): string {
  temporaryDirectory = mkdtempSync(join(tmpdir(), 'mafia-vote-'));
  return join(temporaryDirectory, 'mafia.db');
}

async function startGameWithRoles(options: {
  players: number;
  composition?: Composition;
  settings?: Partial<Settings>;
  dbPath?: string;
  timing?: Partial<typeof TIMING> & { voteSpeechMs?: number };
}): Promise<VoteSetup> {
  server = await startTestServer({
    gameTiming: { ...TIMING, ...options.timing },
    ...(options.dbPath ? { dbPath: options.dbPath } : {}),
  });
  const lobby = await setupLobby(server, options.players);
  sockets = [...lobby.sockets];
  if (options.composition) {
    await unwrap(setComposition(lobby.host, options.composition));
  }
  if (options.settings) {
    await unwrap(setSettings(lobby.host, options.settings));
  }
  const assignments = lobby.players.map((player) =>
    waitForEvent(player.client, 'role:assigned'),
  );
  await unwrap(startGame(lobby.host));
  const roles = await Promise.all(assignments);
  return { lobby, roles };
}

/** Проводит партию по ночам до нужной фазы кнопкой ведущего «Дальше». */
async function advanceTo(host: TestClient, phase: Phase): Promise<PhaseChangedPayload> {
  for (let guard = 0; guard < 16; guard += 1) {
    const payload = await unwrap(hostNext(host));
    if (payload.phase === phase) {
      return payload;
    }
    if (payload.phase === 'finished') {
      break;
    }
  }
  throw new Error(`Не дошли до фазы ${phase}`);
}

/** Утро → день → голосование; состояние тура ждём сразу после входа. */
async function enterVote(host: TestClient): Promise<VoteStatePayload> {
  await advanceTo(host, 'morning');
  const voteState = waitForEvent(host, 'vote:state', (payload) => payload.roundNo === 1);
  await unwrap(hostNext(host)); // день
  await unwrap(hostNext(host)); // голосование
  return voteState;
}

function seatByRole(setup: VoteSetup, role: RoleAssignedPayload['role']): number {
  const index = setup.roles.findIndex((assigned) => assigned.role === role);
  if (index < 0) {
    throw new Error(`В составе нет роли ${role}`);
  }
  return setup.lobby.players[index]!.seat;
}

function livingSeats(setup: VoteSetup, excluded: number[] = []): number[] {
  return setup.lobby.players
    .map((player) => player.seat)
    .filter((seat) => !excluded.includes(seat))
    .sort((left, right) => left - right);
}

function clientBySeat(setup: VoteSetup, seat: number): TestClient {
  const player = setup.lobby.players.find((item) => item.seat === seat);
  if (!player) {
    throw new Error(`Нет игрока на месте ${seat}`);
  }
  return player.client;
}

/** Все живые голосуют против цели; сама цель воздерживается. */
function unanimousBallots(voterSeats: readonly number[], target: number): HostVoteBallot[] {
  return voterSeats.map((seat) => ({
    voterSeat: seat,
    targetSeat: seat === target ? null : target,
  }));
}

describe('голосование ведущим (шаг 5)', () => {
  it('утро → день → голосование: изгнание и победа города по П-3', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
    });
    const mafiaSeat = seatByRole(setup, 'mafia');
    const voter = clientBySeat(setup, livingSeats(setup).find((seat) => seat !== mafiaSeat)!);
    const events = collectEvents(voter);

    const state = await enterVote(setup.lobby.host);
    expect(state.candidates).toBeNull();
    expect(state.total).toBe(5);
    expect(state.votedCount).toBe(0);
    expect(state.notVotedSeats).toEqual([1, 2, 3, 4, 5]);
    expect(state.closed).toBe(false);

    // Игрокам в режиме ведущего прогресс не рассылается (П-7, Г-8).
    expect(events.some((item) => item.event === 'vote:state')).toBe(false);

    const resultPromise = waitForEvent(voter, 'vote:result');
    const eliminatedPromise = waitForEvent(voter, 'player:eliminated');
    const finishedPromise = waitForEvent(voter, 'game:finished');

    const result = await unwrap(
      submitHostVote(setup.lobby.host, 1, unanimousBallots(livingSeats(setup), mafiaSeat)),
    );
    expect(result).toMatchObject({
      roundNo: 1,
      eliminatedSeat: mafiaSeat,
      tie: false,
      revote: false,
    });

    const broadcast = await resultPromise;
    expect(broadcast.eliminatedSeat).toBe(mafiaSeat);
    expect(broadcast.tallies).toEqual([{ seat: mafiaSeat, count: 4 }]);

    const eliminated = await eliminatedPromise;
    expect(eliminated.seat).toBe(mafiaSeat);
    expect(eliminated.cause).toBe('vote');

    const finished: GameFinishedPayload = await finishedPromise;
    expect(finished.winner).toBe('city');
    expect(finished.roles).toHaveLength(5);
    expect(finished.durationSec).toBeGreaterThanOrEqual(0);
  });

  it('равенство → переголосование только среди лидеров, повторное равенство → никто не изгнан', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 0, civilian: 4 },
    });
    const seats = livingSeats(setup);
    const [leaderA, leaderB] = seats as [number, number, number, number, number];
    const others = seats.filter((seat) => seat !== leaderA && seat !== leaderB);
    const [third, fourth, last] = others as [number, number, number];
    const leaders = [leaderA, leaderB].sort((left, right) => left - right);

    const voter = setup.lobby.players[0]!.client;
    const events = collectEvents(voter);

    await enterVote(setup.lobby.host);

    const round2Promise = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.roundNo === 2,
    );
    const tieResultPromise = waitForEvent(voter, 'vote:result');

    const round1: HostVoteBallot[] = [
      { voterSeat: leaderA, targetSeat: leaderB },
      { voterSeat: leaderB, targetSeat: leaderA },
      { voterSeat: third, targetSeat: leaderA },
      { voterSeat: fourth, targetSeat: leaderB },
      { voterSeat: last, targetSeat: null },
    ];
    const first = await unwrap(submitHostVote(setup.lobby.host, 1, round1));
    expect(first).toMatchObject({
      roundNo: 1,
      eliminatedSeat: null,
      tie: true,
      revote: true,
      doubleExileQueued: false,
    });
    expect(await tieResultPromise).toMatchObject({ tie: true, revote: true });

    // Первое равенство: кандидаты получают оправдательные речи, затем переголосование.
    const speech = await unwrap(hostNext(setup.lobby.host));
    expect(speech.phase).toBe('vote_speech');
    const revotePhase = await unwrap(hostNext(setup.lobby.host));
    expect(revotePhase).toMatchObject({ phase: 'vote', roundNo: 1 });

    const round2 = await round2Promise;
    expect(round2.candidates).toEqual(leaders);
    expect(round2.voterSeats).toEqual(round2.seats);
    expect(round2.closed).toBe(false);

    const finalPromise = waitForEvent(
      voter,
      'vote:result',
      (payload) => payload.roundNo === 2,
    );
    const second = await unwrap(
      submitHostVote(setup.lobby.host, 2, [
        { voterSeat: third, targetSeat: null },
        { voterSeat: leaderA, targetSeat: leaderB },
        { voterSeat: leaderB, targetSeat: leaderA },
      ]),
    );
    expect(second).toMatchObject({
      roundNo: 2,
      eliminatedSeat: null,
      tie: true,
      revote: false,
      doubleExileQueued: true,
    });

    const final: VoteResultPayload = await finalPromise;
    expect(final.eliminatedSeat).toBeNull();
    expect(final.revote).toBe(false);
    expect(final.doubleExileQueued).toBe(true);

    // После изгнания никого партия уходит в ночь №2.
    const next = await unwrap(hostNext(setup.lobby.host));
    expect(next.phase).toBe('night_intro');
    expect(next.roundNo).toBe(2);

    expect(
      events.some(
        (item) => item.event === 'player:eliminated' || item.event === 'game:finished',
      ),
    ).toBe(false);
  });

  it('бюллетени прошлого тура после переголосования отклоняются', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 0, civilian: 4 },
    });
    const [leaderA, leaderB] = livingSeats(setup) as [number, number, number, number, number];
    const rest = livingSeats(setup).filter((seat) => seat !== leaderA && seat !== leaderB);
    await enterVote(setup.lobby.host);

    const ballots: HostVoteBallot[] = [
      { voterSeat: leaderA, targetSeat: leaderB },
      { voterSeat: leaderB, targetSeat: leaderA },
      { voterSeat: rest[0]!, targetSeat: leaderA },
      { voterSeat: rest[1]!, targetSeat: leaderB },
      { voterSeat: rest[2]!, targetSeat: null },
    ];
    const first = await unwrap(submitHostVote(setup.lobby.host, 1, ballots));
    expect(first.revote).toBe(true);

    // После равенства идут речи кандидатов, затем переголосование.
    await unwrap(hostNext(setup.lobby.host));
    await unwrap(hostNext(setup.lobby.host));
    await expectError(submitHostVote(setup.lobby.host, 1, ballots), 'E_VOTE_CLOSED');
  });
});

describe('голосование с телефонов: серверная часть шага 6', () => {
  it('игрок видит только счётчик, ведущий — кто ещё не голосовал (П-7)', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { votingMode: 'app' },
    });
    const mafiaSeat = seatByRole(setup, 'mafia');
    const voter = setup.lobby.players.find((player) => player.seat !== mafiaSeat)!;

    const playerVoteState = waitForEvent(
      voter.client,
      'vote:state',
      (payload) => payload.roundNo === 1,
    );
    const hostVoteState = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.notVotedSeats !== undefined,
    );
    await advanceTo(setup.lobby.host, 'morning');
    await unwrap(hostNext(setup.lobby.host)); // день
    await unwrap(hostNext(setup.lobby.host)); // голосование

    const playerState = await playerVoteState;
    expect(playerState.total).toBe(5);
    expect(playerState.votedCount).toBe(0);
    expect(playerState.youVoted).toBe(false);
    expect('votedSeats' in playerState).toBe(false);
    expect('notVotedSeats' in playerState).toBe(false);

    const hostState = await hostVoteState;
    expect(hostState.notVotedSeats).toHaveLength(5);

    const updated = waitForEvent(
      voter.client,
      'vote:state',
      (payload) => payload.votedCount === 1,
    );
    // Ведущему после каждого голоса приходит полный прогресс, а не счётчик игрока (П-7).
    const hostUpdated = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.votedCount === 1 && payload.notVotedSeats !== undefined,
    );
    const accepted = await unwrap(castVote(voter.client, 1, mafiaSeat));
    expect(accepted).toEqual({ roundNo: 1, targetSeat: mafiaSeat, abstain: false });

    const afterVote = await updated;
    expect(afterVote.votedCount).toBe(1);
    expect(afterVote.youVoted).toBe(true);

    const hostAfterVote = await hostUpdated;
    expect(hostAfterVote.votedSeats).toEqual([voter.seat]);
    expect(hostAfterVote.notVotedSeats).toHaveLength(4);

    await expectError(castVote(voter.client, 1, mafiaSeat), 'E_ALREADY_VOTED');
  });

  it('досрочное закрытие без голосов: никто не изгнан, партия идёт в ночь', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { votingMode: 'app' },
    });
    await enterVote(setup.lobby.host);

    const player = setup.lobby.players[0]!.client;
    const resultPromise = waitForEvent(player, 'vote:result');
    const result = await unwrap(closeVote(setup.lobby.host, 1));
    expect(result).toMatchObject({ eliminatedSeat: null, tie: false, revote: false });
    expect(result.tallies).toEqual([]);
    expect(await resultPromise).toMatchObject({ eliminatedSeat: null, revote: false });

    const next = await unwrap(hostNext(setup.lobby.host));
    expect(next.phase).toBe('night_intro');
    expect(next.roundNo).toBe(2);
  });

  it('второй день голосования не конфликтует с первым (AC-25)', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { votingMode: 'app' },
    });
    const civilianSeat = seatByRole(setup, 'civilian');

    await enterVote(setup.lobby.host);
    const voter = setup.lobby.players.find((player) => player.seat !== civilianSeat)!;
    await unwrap(castVote(voter.client, 1, civilianSeat));
    const first = await unwrap(closeVote(setup.lobby.host, 1));
    expect(first).toMatchObject({ roundNo: 1, eliminatedSeat: civilianSeat, revote: false });

    await advanceTo(setup.lobby.host, 'morning');
    await unwrap(hostNext(setup.lobby.host)); // день
    const secondStatePromise = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.notVotedSeats !== undefined,
    );
    await unwrap(hostNext(setup.lobby.host)); // голосование
    const secondState = await secondStatePromise;
    expect(secondState.roundNo).toBe(1);

    const nextVoter = setup.lobby.players.find((player) =>
      secondState.voterSeats.includes(player.seat),
    )!;
    const target = secondState.seats.find((seat) => seat !== nextVoter.seat)!;
    await expect(unwrap(castVote(nextVoter.client, secondState.roundNo, target))).resolves.toEqual({
      roundNo: 1,
      targetSeat: target,
      abstain: false,
    });
  });

  it('в удалённой игре тур подписывает места никами (UI-5)', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { playMode: 'remote', votingMode: 'app' },
    });
    const voter = setup.lobby.players[0]!;
    const playerStatePromise = waitForEvent(
      voter.client,
      'vote:state',
      (payload) => payload.roundNo === 1,
    );
    await enterVote(setup.lobby.host);
    const playerState = await playerStatePromise;

    expect(playerState.nickBySeat).toEqual({
      '1': 'Игрок 1',
      '2': 'Игрок 2',
      '3': 'Игрок 3',
      '4': 'Игрок 4',
      '5': 'Игрок 5',
    });
  });

  it('в локальной игре ников в туре нет (номеров на столе достаточно)', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { votingMode: 'app' },
    });
    const voter = setup.lobby.players[0]!;
    const playerStatePromise = waitForEvent(
      voter.client,
      'vote:state',
      (payload) => payload.roundNo === 1,
    );
    await enterVote(setup.lobby.host);
    const playerState = await playerStatePromise;

    expect(playerState.nickBySeat).toBeNull();
  });

  it('в переголосовании голос не-лидера отклоняется (Г-5)', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 0, civilian: 4 },
      settings: { votingMode: 'app' },
    });
    const seats = livingSeats(setup);
    const [leaderA, leaderB] = seats as [number, number, number, number, number];
    const third = seats.find((seat) => seat !== leaderA && seat !== leaderB)!;
    const fourth = seats.filter((seat) => seat !== leaderA && seat !== leaderB && seat !== third)[0]!;

    await enterVote(setup.lobby.host);

    await unwrap(castVote(clientBySeat(setup, leaderA), 1, leaderB));
    await unwrap(castVote(clientBySeat(setup, leaderB), 1, leaderA));
    await unwrap(castVote(clientBySeat(setup, third), 1, leaderA));

    const round2State = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.roundNo === 2,
    );
    // Четвёртый голос создаёт равенство 2:2, пятый не успевает проголосовать.
    await unwrap(castVote(clientBySeat(setup, fourth), 1, leaderB));
    const closed = await unwrap(closeVote(setup.lobby.host, 1));
    expect(closed).toMatchObject({ tie: true, revote: true });

    // Речи кандидатов: по одному переходу ведущего на каждого, затем переголосование.
    const speech = await unwrap(hostNext(setup.lobby.host));
    expect(speech.phase).toBe('vote_speech');
    const revotePhase = await unwrap(hostNext(setup.lobby.host));
    expect(revotePhase.phase).toBe('vote');

    const revote = await round2State;
    expect(revote.candidates).toEqual([leaderA, leaderB].sort((left, right) => left - right));
    expect(revote.voterSeats).toEqual(revote.seats);
    expect(revote.total).toBe(5);

    await unwrap(castVote(clientBySeat(setup, third), 2, null));
    await unwrap(castVote(clientBySeat(setup, leaderA), 2, leaderB));
    await unwrap(castVote(clientBySeat(setup, leaderB), 2, leaderA));
    const finalResult = await unwrap(closeVote(setup.lobby.host, 2));
    expect(finalResult).toMatchObject({ eliminatedSeat: null, tie: true, revote: false });
  });

  it('равенство: речи кандидатов по таймеру, затем переголосование только среди них', async () => {
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 0, doctor: 0, civilian: 4 },
      settings: { votingMode: 'app' },
      timing: { voteSpeechMs: 500 },
    });
    const seats = livingSeats(setup);
    const [leaderA, leaderB] = seats as [number, number, number, number, number];
    const leaders = [leaderA, leaderB].sort((left, right) => left - right);
    const [third, fourth] = seats.filter(
      (seat) => seat !== leaderA && seat !== leaderB,
    ) as [number, number, number];

    await enterVote(setup.lobby.host);

    const speechPrompt = waitForEvent(setup.lobby.host, 'vote:speech');
    const revotePhase = waitForEvent(
      setup.lobby.host,
      'phase:changed',
      (payload) => payload.phase === 'vote',
    );
    const revoteState = waitForEvent(
      setup.lobby.host,
      'vote:state',
      (payload) => payload.roundNo === 2,
    );

    await unwrap(castVote(clientBySeat(setup, leaderA), 1, leaderB));
    await unwrap(castVote(clientBySeat(setup, leaderB), 1, leaderA));
    await unwrap(castVote(clientBySeat(setup, third), 1, leaderA));
    await unwrap(castVote(clientBySeat(setup, fourth), 1, leaderB));
    const closed = await unwrap(closeVote(setup.lobby.host, 1));
    expect(closed).toMatchObject({ tie: true, revote: true, doubleExileQueued: false });

    // Первый кандидат получил слово; дальше таймер сам передаёт слово и запускает переголосование.
    const speech = await speechPrompt;
    expect(speech).toMatchObject({
      roundNo: 2,
      candidates: leaders,
      speakerSeat: leaders[0],
      speakerIndex: 0,
      total: 2,
    });

    const phase = await revotePhase;
    expect(phase.phase).toBe('vote');
    const state = await revoteState;
    expect(state.candidates).toEqual(leaders);
    expect(state.voterSeats).toEqual(state.seats);
    expect(state.closed).toBe(false);

    // В переголосовании голосовать можно только за кандидатов из равенства.
    await expectError(castVote(clientBySeat(setup, third), 2, fourth), 'E_TARGET_INVALID');
    await unwrap(castVote(clientBySeat(setup, third), 2, null));
    await unwrap(castVote(clientBySeat(setup, leaderA), 2, leaderB));
    await unwrap(castVote(clientBySeat(setup, leaderB), 2, leaderA));
    const finalResult = await unwrap(closeVote(setup.lobby.host, 2));
    expect(finalResult).toMatchObject({
      eliminatedSeat: null,
      tie: true,
      revote: false,
      doubleExileQueued: true,
    });
  });
});

describe('восстановление голосования после рестарта', () => {
  it('поднимает тур и поданные голоса из БД (М-6)', async () => {
    const dbPath = databasePath();
    const setup = await startGameWithRoles({
      players: 5,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 2 },
      settings: { votingMode: 'app' },
      dbPath,
    });
    const mafiaSeat = seatByRole(setup, 'mafia');
    await enterVote(setup.lobby.host);
    const voter = setup.lobby.players.find((player) => player.seat !== mafiaSeat)!;
    await unwrap(castVote(voter.client, 1, mafiaSeat));

    const voterToken = voter.token;
    const hostToken = setup.lobby.hostToken;
    closeClients(sockets);
    sockets = [];
    await server!.close({ keepDatabase: true });
    server = null;

    server = await startTestServer({ dbPath, gameTiming: TIMING });
    const host = await connectClient(server.url, hostToken);
    const player = await connectClient(server.url, voterToken);
    sockets = [host, player];

    const statePromise = waitForEvent(host, 'vote:state', (payload) => payload.roundNo === 1);
    const resumedHost = await unwrap(resumeHost(host));
    expect(resumedHost.state.game?.phase).toBe('vote');

    const state = await statePromise;
    expect(state.votedCount).toBe(1);
    expect(state.closed).toBe(false);

    const resumedPlayerStatePromise = waitForEvent(player, 'vote:state');
    const resumedPlayer = await unwrap(resumePlayer(player));
    expect(resumedPlayer.game?.phase).toBe('vote');
    expect(resumedPlayer.eliminated).toBeNull();

    // После реконнекта игрок видит, что его голос уже учтён (P-9, шаг 6).
    const resumedPlayerState = await resumedPlayerStatePromise;
    expect(resumedPlayerState.roundNo).toBe(1);
    expect(resumedPlayerState.youVoted).toBe(true);
  });

  it('выбывший восстанавливает экран P-10 после реконнекта', async () => {
    const dbPath = databasePath();
    const setup = await startGameWithRoles({
      players: 7,
      composition: { mafia: 1, don: 0, sheriff: 1, doctor: 1, civilian: 4 },
      dbPath,
    });
    const mafiaSeat = seatByRole(setup, 'mafia');
    const target = livingSeats(setup).find(
      (seat) => seat !== mafiaSeat && seat !== seatByRole(setup, 'sheriff'),
    )!;
    await enterVote(setup.lobby.host);

    const ballots: HostVoteBallot[] = unanimousBallots(livingSeats(setup), target);
    const result = await unwrap(submitHostVote(setup.lobby.host, 1, ballots));
    expect(result.eliminatedSeat).toBe(target);

    const victim = setup.lobby.players.find((player) => player.seat === target)!;
    const victimToken = victim.token;
    closeClients(sockets);
    sockets = [];
    await server!.close({ keepDatabase: true });
    server = null;

    server = await startTestServer({ dbPath, gameTiming: TIMING });
    const resumedClient = await connectClient(server.url, victimToken);
    sockets = [resumedClient];

    // Итог закрытого тура восстанавливается после перезагрузки (М-6).
    const replayed = waitForEvent(resumedClient, 'vote:result');
    const resumed = await unwrap(resumePlayer(resumedClient));
    // v0.6: после изгнания голосованием идёт последнее слово (last_word, §4.11.4).
    expect(resumed.game?.phase).toBe('last_word');
    expect(await replayed).toMatchObject({ roundNo: 1, eliminatedSeat: target, tie: false });
    expect(resumed.eliminated).toMatchObject({
      seat: target,
      cause: 'vote',
      roundNo: 1,
    });
    // Роль по умолчанию не раскрывается даже самому выбывшему в payload.
    expect(resumed.eliminated?.role).toBeUndefined();
  });
});
